-- Fecha, hora y lugar acordados por los dos participantes de la reserva.
BEGIN;
ALTER TABLE public.reservas
  ADD COLUMN entrega_programada_en timestamptz,
  ADD COLUMN entrega_aceptada_en timestamptz;
ALTER TABLE public.reservas ADD CONSTRAINT reservas_entrega_aceptada_coherente CHECK (
  entrega_aceptada_en IS NULL OR
  (entrega_programada_en IS NOT NULL AND estado_punto = 'aceptado')
) NOT VALID;
GRANT SELECT (entrega_programada_en, entrega_aceptada_en) ON public.reservas TO authenticated;
GRANT SELECT (entrega_programada_en, entrega_aceptada_en, lugar_personalizado_nombre, lugar_referencia_publica),
  UPDATE (entrega_programada_en, entrega_aceptada_en, lugar_personalizado_nombre,
    lugar_referencia_publica, lugar_publico_id, estado_punto, punto_propuesto_por,
    estado, version, actualizado_en) ON public.reservas TO tb4_gestor_reservas;
GRANT SELECT (nombre, referencia_publica) ON public.lugares_publicos TO tb4_gestor_reservas;

GRANT tb4_gestor_reservas TO CURRENT_USER WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO tb4_gestor_reservas;
SET ROLE tb4_gestor_reservas;
-- El RPC anterior no debe permitir un acuerdo sin fecha y hora.
REVOKE EXECUTE ON FUNCTION public.acordar_lugar_mi_reserva(uuid,integer,uuid,boolean,uuid) FROM authenticated;

CREATE FUNCTION public.acordar_entrega_mi_reserva(
  p_id uuid, p_version integer, p_lugar_id uuid, p_lugar_nombre text, p_referencia text,
  p_entrega_en timestamptz, p_aceptar boolean, p_actor_esperado uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE
  actor uuid := tb4_perfiles_privado.actor_confirmado();
  articulo uuid;
  campus uuid;
  r record;
  lugar text := pg_catalog.btrim(p_lugar_nombre);
  referencia text := pg_catalog.btrim(p_referencia);
  ahora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM p_actor_esperado THEN RAISE insufficient_privilege; END IF;
  IF p_id IS NULL OR p_version IS NULL OR p_version < 1 OR p_aceptar IS NULL THEN RAISE invalid_parameter_value; END IF;
  SELECT articulo_id INTO articulo FROM public.reservas
    WHERE id = p_id AND actor IN (comprador_id, vendedor_id);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'NO_ENCONTRADO'; END IF;
  SELECT campus_id INTO campus FROM public.articulos WHERE id = articulo FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFLICTO'; END IF;
  SELECT id, comprador_id, vendedor_id, estado, version, estado_punto,
    punto_propuesto_por, lugar_publico_id, lugar_personalizado_nombre, entrega_programada_en,
    entrega_aceptada_en, creado_en INTO STRICT r FROM public.reservas WHERE id = p_id FOR UPDATE;
  IF r.version <> p_version OR r.estado <> 'pendiente'
    OR r.creado_en + interval '48 hours' <= ahora THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFLICTO';
  END IF;
  IF p_aceptar THEN
    IF actor = r.punto_propuesto_por OR r.estado_punto <> 'propuesto'
      OR r.entrega_programada_en IS NULL OR p_lugar_id IS NOT NULL
      OR p_lugar_nombre IS NOT NULL OR p_referencia IS NOT NULL OR p_entrega_en IS NOT NULL THEN RAISE invalid_parameter_value; END IF;
    UPDATE public.reservas SET estado = 'confirmada', estado_punto = 'aceptado',
      entrega_aceptada_en = ahora, version = version + 1,
      actualizado_en = GREATEST(actualizado_en, ahora) WHERE id = p_id;
  ELSE
    IF r.estado_punto <> 'sin_proponer' OR p_entrega_en IS NULL
      OR p_entrega_en <= ahora OR p_entrega_en > ahora + interval '90 days'
      OR ((p_lugar_id IS NULL) = (lugar IS NULL))
      OR (lugar IS NOT NULL AND (pg_catalog.char_length(lugar) NOT BETWEEN 3 AND 100
        OR lugar ~ '[[:cntrl:]<>]' OR referencia IS NULL
        OR pg_catalog.char_length(referencia) NOT BETWEEN 1 AND 150
        OR referencia ~ '[[:cntrl:]<>]'))
      OR (p_lugar_id IS NOT NULL AND referencia IS NOT NULL) THEN RAISE invalid_parameter_value; END IF;
    IF p_lugar_id IS NOT NULL THEN
      PERFORM 1 FROM public.lugares_publicos WHERE id = p_lugar_id AND activo
        AND (campus_id = campus OR campus_id IS NULL) FOR SHARE;
      IF NOT FOUND THEN RAISE invalid_parameter_value; END IF;
    END IF;
    UPDATE public.reservas SET lugar_publico_id = p_lugar_id,
      lugar_personalizado_nombre = lugar, lugar_referencia_publica = referencia,
      estado_punto = 'propuesto', punto_propuesto_por = actor,
      entrega_programada_en = p_entrega_en, entrega_aceptada_en = NULL,
      version = version + 1, actualizado_en = GREATEST(actualizado_en, ahora)
      WHERE id = p_id;
  END IF;
  RETURN pg_catalog.jsonb_build_object('id', p_id, 'version', p_version + 1,
    'estado', CASE WHEN p_aceptar THEN 'confirmada' ELSE 'pendiente' END,
    'estadoPunto', CASE WHEN p_aceptar THEN 'aceptado' ELSE 'propuesto' END);
END;
$f$;
REVOKE ALL ON FUNCTION public.acordar_entrega_mi_reserva(uuid,integer,uuid,text,text,timestamptz,boolean,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.acordar_entrega_mi_reserva(uuid,integer,uuid,text,text,timestamptz,boolean,uuid)
  TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM tb4_gestor_reservas;
REVOKE tb4_gestor_reservas FROM CURRENT_USER;

-- Mantiene completables las reservas históricas ya confirmadas, y exige acuerdo
-- completo a las nuevas transiciones de pendiente a confirmada.
CREATE FUNCTION tb4_reservas_privado.exigir_entrega_aceptada()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $f$
BEGIN
  IF OLD.estado = 'pendiente' AND NEW.estado = 'confirmada'
    AND (NEW.estado_punto <> 'aceptado' OR NEW.entrega_programada_en IS NULL
      OR NEW.entrega_aceptada_en IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'ENTREGA_SIN_ACUERDO';
  END IF;
  RETURN NEW;
END;
$f$;
CREATE TRIGGER reservas_entrega_aceptada_tb4 BEFORE UPDATE OF estado ON public.reservas
  FOR EACH ROW EXECUTE FUNCTION tb4_reservas_privado.exigir_entrega_aceptada();
COMMIT;
