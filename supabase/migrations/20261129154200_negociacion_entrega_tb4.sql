-- Amplía la negociación sin modificar las migraciones ya aplicadas.
BEGIN;
GRANT tb4_gestor_reservas TO CURRENT_USER WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO tb4_gestor_reservas;
SET ROLE tb4_gestor_reservas;
CREATE OR REPLACE FUNCTION public.acordar_entrega_mi_reserva(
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
  accion text;
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM p_actor_esperado THEN RAISE insufficient_privilege; END IF;
  IF p_id IS NULL OR p_version IS NULL OR p_version < 1 OR p_aceptar IS NULL THEN RAISE invalid_parameter_value; END IF;
  SELECT articulo_id INTO articulo FROM public.reservas
    WHERE id = p_id AND actor IN (comprador_id, vendedor_id);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'NO_ENCONTRADO'; END IF;
  -- El orden de bloqueo coincide con el ciclo de reservas y el retiro del artículo.
  SELECT campus_id INTO campus FROM public.articulos WHERE id = articulo FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFLICTO'; END IF;
  SELECT id, comprador_id, vendedor_id, estado, version, estado_punto,
    punto_propuesto_por, entrega_programada_en, creado_en INTO STRICT r
    FROM public.reservas WHERE id = p_id FOR UPDATE;
  IF r.version <> p_version OR r.estado <> 'pendiente'
    OR r.creado_en + interval '48 hours' <= ahora THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFLICTO';
  END IF;
  IF p_aceptar THEN
    IF actor = r.punto_propuesto_por OR r.estado_punto <> 'propuesto'
      OR r.entrega_programada_en IS NULL OR p_lugar_id IS NOT NULL
      OR p_lugar_nombre IS NOT NULL OR p_referencia IS NOT NULL OR p_entrega_en IS NOT NULL THEN
      RAISE invalid_parameter_value;
    END IF;
    UPDATE public.reservas SET estado = 'confirmada', estado_punto = 'aceptado',
      entrega_aceptada_en = ahora, version = version + 1,
      actualizado_en = GREATEST(actualizado_en, ahora) WHERE id = p_id;
    accion := 'aceptada';
  ELSIF p_lugar_id IS NULL AND p_lugar_nombre IS NULL AND p_referencia IS NULL AND p_entrega_en IS NULL THEN
    IF r.estado_punto <> 'propuesto' THEN RAISE invalid_parameter_value; END IF;
    accion := CASE WHEN actor = r.punto_propuesto_por THEN 'retirada' ELSE 'rechazada' END;
    UPDATE public.reservas SET lugar_publico_id = NULL,
      lugar_personalizado_nombre = NULL, lugar_referencia_publica = NULL,
      estado_punto = 'sin_proponer', punto_propuesto_por = NULL,
      entrega_programada_en = NULL, entrega_aceptada_en = NULL,
      version = version + 1, actualizado_en = GREATEST(actualizado_en, ahora)
      WHERE id = p_id;
  ELSE
    IF p_entrega_en IS NULL OR p_entrega_en <= ahora OR p_entrega_en > ahora + interval '90 days'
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
    accion := CASE WHEN r.estado_punto = 'sin_proponer' THEN 'propuesta'
      WHEN actor = r.punto_propuesto_por THEN 'modificada' ELSE 'contrapropuesta' END;
    UPDATE public.reservas SET lugar_publico_id = p_lugar_id,
      lugar_personalizado_nombre = lugar, lugar_referencia_publica = referencia,
      estado_punto = 'propuesto', punto_propuesto_por = actor,
      entrega_programada_en = p_entrega_en, entrega_aceptada_en = NULL,
      version = version + 1, actualizado_en = GREATEST(actualizado_en, ahora)
      WHERE id = p_id;
  END IF;
  RETURN pg_catalog.jsonb_build_object('id', p_id, 'version', p_version + 1,
    'estado', CASE WHEN p_aceptar THEN 'confirmada' ELSE 'pendiente' END,
    'estadoPunto', CASE WHEN p_aceptar THEN 'aceptado'
      WHEN accion IN ('rechazada', 'retirada') THEN 'sin_proponer' ELSE 'propuesto' END,
    'accion', accion);
END;
$f$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM tb4_gestor_reservas;
REVOKE tb4_gestor_reservas FROM CURRENT_USER;

-- La cancelación unilateral termina al registrarse la primera confirmación.
CREATE FUNCTION tb4_reservas_privado.impedir_cancelacion_tras_confirmacion()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $f$
BEGIN
  IF OLD.estado = 'confirmada' AND NEW.estado = 'cancelada'
    AND (OLD.confirmada_compra_en IS NOT NULL OR OLD.confirmada_venta_en IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'CONFIRMACION_YA_REGISTRADA';
  END IF;
  RETURN NEW;
END;
$f$;
REVOKE ALL ON FUNCTION tb4_reservas_privado.impedir_cancelacion_tras_confirmacion()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER reservas_no_cancelar_confirmada_tb4 BEFORE UPDATE OF estado ON public.reservas
  FOR EACH ROW EXECUTE FUNCTION tb4_reservas_privado.impedir_cancelacion_tras_confirmacion();
COMMIT;
