-- Cursor de lectura por participante. No expone ni habilita escrituras directas.
BEGIN;

ALTER TABLE public.conversaciones
  ADD COLUMN comprador_leido_hasta bigint NOT NULL DEFAULT 0,
  ADD COLUMN vendedor_leido_hasta bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT conversaciones_comprador_lectura_no_negativa CHECK (comprador_leido_hasta >= 0),
  ADD CONSTRAINT conversaciones_vendedor_lectura_no_negativa CHECK (vendedor_leido_hasta >= 0);

-- El cursor empieza en el final del historial existente. Antes de esta función
-- no había recibos de lectura; mostrar todo el historial como no leído sería
-- una notificación falsa al activar el contador.
UPDATE public.conversaciones c
SET comprador_leido_hasta = historial.ultima_posicion,
    vendedor_leido_hasta = historial.ultima_posicion
FROM (
  SELECT c2.id, coalesce(max(m.posicion), 0) AS ultima_posicion
  FROM public.conversaciones c2
  LEFT JOIN public.mensajes m ON m.conversacion_id = c2.id
  GROUP BY c2.id
) historial
WHERE historial.id = c.id;

CREATE ROLE tb4_lectores_mensajes NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public, tb4_perfiles_privado TO tb4_lectores_mensajes;
GRANT EXECUTE ON FUNCTION tb4_perfiles_privado.actor_confirmado() TO tb4_lectores_mensajes;
GRANT SELECT (id, comprador_id, vendedor_id, comprador_leido_hasta, vendedor_leido_hasta),
  UPDATE (comprador_leido_hasta, vendedor_leido_hasta)
  ON public.conversaciones TO tb4_lectores_mensajes;
GRANT SELECT (conversacion_id, remitente_id, posicion)
  ON public.mensajes TO tb4_lectores_mensajes;

CREATE POLICY conversaciones_lectura_cursor ON public.conversaciones
  FOR SELECT TO tb4_lectores_mensajes
  USING ((SELECT tb4_perfiles_privado.actor_confirmado()) IN (comprador_id, vendedor_id));
CREATE POLICY conversaciones_actualizacion_cursor ON public.conversaciones
  FOR UPDATE TO tb4_lectores_mensajes
  USING ((SELECT tb4_perfiles_privado.actor_confirmado()) IN (comprador_id, vendedor_id))
  WITH CHECK ((SELECT tb4_perfiles_privado.actor_confirmado()) IN (comprador_id, vendedor_id));
CREATE POLICY mensajes_lectura_cursor ON public.mensajes
  FOR SELECT TO tb4_lectores_mensajes
  USING (EXISTS (
    SELECT FROM public.conversaciones c
    WHERE c.id = conversacion_id
      AND (SELECT tb4_perfiles_privado.actor_confirmado()) IN (c.comprador_id, c.vendedor_id)
  ));

CREATE FUNCTION public.consultar_mis_mensajes_no_leidos(p_actor_esperado uuid)
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $funcion$
DECLARE
  actor uuid := tb4_perfiles_privado.actor_confirmado();
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM p_actor_esperado THEN
    RAISE insufficient_privilege;
  END IF;
  RETURN QUERY
    SELECT pg_catalog.jsonb_build_object(
      'conversacionId', c.id,
      'cantidad', pg_catalog.count(*)::integer,
      'ultimaPosicion', pg_catalog.max(m.posicion)
    )
    FROM public.conversaciones c
    JOIN public.mensajes m ON m.conversacion_id = c.id
    WHERE actor IN (c.comprador_id, c.vendedor_id)
      AND m.remitente_id <> actor
      AND m.posicion > CASE WHEN c.comprador_id = actor
        THEN c.comprador_leido_hasta ELSE c.vendedor_leido_hasta END
    GROUP BY c.id
    ORDER BY pg_catalog.max(m.posicion) DESC, c.id
    LIMIT 100;
END;
$funcion$;

CREATE FUNCTION public.marcar_mis_mensajes_leidos(p_conversacion_id uuid, p_actor_esperado uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $funcion$
DECLARE
  actor uuid := tb4_perfiles_privado.actor_confirmado();
  conversacion record;
  ultima bigint;
  cursor_actual bigint;
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM p_actor_esperado THEN
    RAISE insufficient_privilege;
  END IF;
  IF p_conversacion_id IS NULL THEN RAISE invalid_parameter_value; END IF;

  SELECT id, comprador_id, vendedor_id, comprador_leido_hasta, vendedor_leido_hasta
    INTO conversacion FROM public.conversaciones
    WHERE id = p_conversacion_id FOR UPDATE;
  IF NOT FOUND OR actor NOT IN (conversacion.comprador_id, conversacion.vendedor_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'NO_ENCONTRADO';
  END IF;
  SELECT coalesce(pg_catalog.max(posicion), 0) INTO ultima
    FROM public.mensajes WHERE conversacion_id = p_conversacion_id;

  IF conversacion.comprador_id = actor THEN
    cursor_actual := greatest(conversacion.comprador_leido_hasta, ultima);
    UPDATE public.conversaciones SET comprador_leido_hasta = cursor_actual WHERE id = p_conversacion_id;
  ELSE
    cursor_actual := greatest(conversacion.vendedor_leido_hasta, ultima);
    UPDATE public.conversaciones SET vendedor_leido_hasta = cursor_actual WHERE id = p_conversacion_id;
  END IF;
  RETURN pg_catalog.jsonb_build_object('conversacionId', p_conversacion_id, 'leidoHasta', cursor_actual);
END;
$funcion$;

GRANT tb4_lectores_mensajes TO CURRENT_USER WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO tb4_lectores_mensajes;
DO $propiedad$
DECLARE firma regprocedure;
BEGIN
  FOREACH firma IN ARRAY ARRAY[
    'public.consultar_mis_mensajes_no_leidos(uuid)'::regprocedure,
    'public.marcar_mis_mensajes_leidos(uuid,uuid)'::regprocedure
  ] LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', firma);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO authenticated', firma);
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO tb4_lectores_mensajes', firma);
  END LOOP;
END;
$propiedad$;
REVOKE CREATE ON SCHEMA public FROM tb4_lectores_mensajes;
REVOKE tb4_lectores_mensajes FROM CURRENT_USER;

COMMIT;
