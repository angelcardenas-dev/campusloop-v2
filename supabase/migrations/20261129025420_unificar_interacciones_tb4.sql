-- Una conversación por artículo y pareja; las reservas conservan su historial.
BEGIN;

GRANT SELECT (id, articulo_id, comprador_id, vendedor_id),
  INSERT (articulo_id, comprador_id, vendedor_id) ON public.conversaciones TO tb4_creador_reservas;
GRANT INSERT (conversacion_id), SELECT (conversacion_id) ON public.reservas TO tb4_creador_reservas;
CREATE POLICY conversaciones_creador_reservas_lectura ON public.conversaciones
  FOR SELECT TO tb4_creador_reservas
  USING (comprador_id = (SELECT tb4_perfiles_privado.actor_confirmado()));
CREATE POLICY conversaciones_creador_reservas_alta ON public.conversaciones
  FOR INSERT TO tb4_creador_reservas WITH CHECK (
    comprador_id = (SELECT tb4_perfiles_privado.actor_confirmado()) AND comprador_id <> vendedor_id
  );
ALTER POLICY reservas_creador_alta ON public.reservas WITH CHECK (
  comprador_id = (SELECT tb4_perfiles_privado.actor_confirmado())
  AND comprador_id <> vendedor_id AND estado = 'pendiente'
  AND conversacion_id IS NOT NULL AND estado_punto = 'sin_proponer' AND version = 1
);

GRANT tb4_creador_reservas TO CURRENT_USER WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO tb4_creador_reservas;
SET ROLE tb4_creador_reservas;
CREATE OR REPLACE FUNCTION public.crear_mi_reserva(
  p_articulo_id uuid, p_version_articulo integer, p_actor_esperado uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE
  comprador uuid := tb4_perfiles_privado.actor_confirmado();
  articulo record;
  conversacion uuid;
  reserva record;
BEGIN
  IF comprador IS NULL OR comprador IS DISTINCT FROM p_actor_esperado THEN RAISE insufficient_privilege; END IF;
  IF p_articulo_id IS NULL OR p_version_articulo IS NULL OR p_version_articulo < 1 THEN RAISE invalid_parameter_value; END IF;

  -- Misma fila y orden de bloqueo que edición, retiro y ciclo de reservas.
  SELECT a.vendedor_id, a.estado, a.version INTO articulo FROM public.articulos a
    WHERE a.id = p_articulo_id AND a.eliminado_en IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'NO_ENCONTRADO'; END IF;
  IF articulo.estado <> 'disponible' OR articulo.version <> p_version_articulo THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFLICTO';
  END IF;

  INSERT INTO public.conversaciones(articulo_id, comprador_id, vendedor_id)
    VALUES (p_articulo_id, comprador, articulo.vendedor_id)
    ON CONFLICT (articulo_id, comprador_id, vendedor_id) DO NOTHING
    RETURNING id INTO conversacion;
  IF conversacion IS NULL THEN
    SELECT id INTO conversacion FROM public.conversaciones
      WHERE articulo_id = p_articulo_id AND comprador_id = comprador
        AND vendedor_id = articulo.vendedor_id;
  END IF;
  IF conversacion IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFLICTO'; END IF;

  UPDATE public.articulos SET estado = 'reservado', version = version + 1,
    actualizado_en = GREATEST(actualizado_en, pg_catalog.clock_timestamp())
    WHERE id = p_articulo_id AND estado = 'disponible' AND version = p_version_articulo;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFLICTO'; END IF;
  INSERT INTO public.reservas(articulo_id, comprador_id, vendedor_id, conversacion_id)
    VALUES (p_articulo_id, comprador, articulo.vendedor_id, conversacion)
    RETURNING id, articulo_id, comprador_id, vendedor_id, conversacion_id,
      estado, creado_en, actualizado_en, version INTO reserva;
  RETURN pg_catalog.jsonb_build_object('id', reserva.id, 'articuloId', reserva.articulo_id,
    'compradorId', reserva.comprador_id, 'vendedorId', reserva.vendedor_id,
    'conversacionId', reserva.conversacion_id, 'estado', reserva.estado,
    'creadoEn', reserva.creado_en, 'actualizadoEn', reserva.actualizado_en, 'version', reserva.version);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFLICTO';
END;
$f$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM tb4_creador_reservas;
REVOKE tb4_creador_reservas FROM CURRENT_USER;

-- Reconciliación exacta por claves, sin eliminar mensajes ni reservas cerradas.
INSERT INTO public.conversaciones(articulo_id, comprador_id, vendedor_id)
  SELECT DISTINCT articulo_id, comprador_id, vendedor_id FROM public.reservas
  WHERE conversacion_id IS NULL
  ON CONFLICT (articulo_id, comprador_id, vendedor_id) DO NOTHING;
UPDATE public.reservas AS r SET conversacion_id = c.id
  FROM public.conversaciones AS c
  WHERE r.conversacion_id IS NULL AND c.articulo_id = r.articulo_id
    AND c.comprador_id = r.comprador_id AND c.vendedor_id = r.vendedor_id;

-- Solo los participantes pueden leer el nombre y campus de su contraparte.
CREATE ROLE tb4_lector_interlocutor NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public, tb4_perfiles_privado TO tb4_lector_interlocutor;
GRANT EXECUTE ON FUNCTION tb4_perfiles_privado.actor_confirmado() TO tb4_lector_interlocutor;
GRANT SELECT (id, comprador_id, vendedor_id) ON public.conversaciones TO tb4_lector_interlocutor;
GRANT SELECT (id, nombre_visible, campus_id) ON public.perfiles TO tb4_lector_interlocutor;
CREATE POLICY conversaciones_lector_interlocutor ON public.conversaciones
  FOR SELECT TO tb4_lector_interlocutor USING (
    (SELECT tb4_perfiles_privado.actor_confirmado()) IN (comprador_id, vendedor_id)
  );
CREATE POLICY perfiles_interlocutor_lectura ON public.perfiles
  FOR SELECT TO tb4_lector_interlocutor USING (
    EXISTS (SELECT 1 FROM public.conversaciones c WHERE
      (SELECT tb4_perfiles_privado.actor_confirmado()) IN (c.comprador_id, c.vendedor_id)
      AND perfiles.id IN (c.comprador_id, c.vendedor_id))
  );
CREATE FUNCTION public.consultar_interlocutor_tb4(p_conversacion_id uuid, p_actor_esperado uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE
  actor uuid := tb4_perfiles_privado.actor_confirmado();
  persona record;
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM p_actor_esperado THEN RAISE insufficient_privilege; END IF;
  IF p_conversacion_id IS NULL THEN RAISE invalid_parameter_value; END IF;
  SELECT p.id, p.nombre_visible, p.campus_id INTO persona
    FROM public.conversaciones c JOIN public.perfiles p
      ON p.id = CASE WHEN actor = c.comprador_id THEN c.vendedor_id ELSE c.comprador_id END
    WHERE c.id = p_conversacion_id AND actor IN (c.comprador_id, c.vendedor_id);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'NO_ENCONTRADO'; END IF;
  RETURN pg_catalog.jsonb_build_object('id', persona.id,
    'nombreVisible', persona.nombre_visible, 'campusId', persona.campus_id);
END;
$f$;
REVOKE ALL ON FUNCTION public.consultar_interlocutor_tb4(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consultar_interlocutor_tb4(uuid, uuid) TO authenticated;
GRANT tb4_lector_interlocutor TO CURRENT_USER WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO tb4_lector_interlocutor;
ALTER FUNCTION public.consultar_interlocutor_tb4(uuid, uuid) OWNER TO tb4_lector_interlocutor;
REVOKE CREATE ON SCHEMA public FROM tb4_lector_interlocutor;
REVOKE tb4_lector_interlocutor FROM CURRENT_USER;
COMMIT;
