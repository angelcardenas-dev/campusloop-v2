-- Cuota transaccional compartida por /api/agente y /api/asistente.
-- La identidad procede de Auth; no se usa memoria efímera de funciones serverless.
BEGIN;

CREATE ROLE tb4_control_ia NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE SCHEMA tb4_ia_privado;
REVOKE ALL ON SCHEMA tb4_ia_privado FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA tb4_ia_privado, tb4_perfiles_privado TO tb4_control_ia;
GRANT EXECUTE ON FUNCTION tb4_perfiles_privado.actor_confirmado() TO tb4_control_ia;

CREATE TABLE tb4_ia_privado.solicitudes (
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  solicitud_id uuid NOT NULL,
  operacion text NOT NULL CHECK (operacion IN ('AGENTE', 'ASISTENTE')),
  creada_en timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (actor_id, operacion, solicitud_id)
);
CREATE INDEX solicitudes_ia_creada_en_idx ON tb4_ia_privado.solicitudes (creada_en);
GRANT SELECT, INSERT, DELETE ON tb4_ia_privado.solicitudes TO tb4_control_ia;

CREATE FUNCTION public.reservar_cuota_ia_tb4(
  p_solicitud_id uuid, p_actor_esperado uuid, p_operacion text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $funcion$
DECLARE
  actor uuid := tb4_perfiles_privado.actor_confirmado();
  existente boolean;
  actor_hora integer;
  actor_dia integer;
  total_dia integer;
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM p_actor_esperado
    OR p_solicitud_id IS NULL OR p_operacion IS NULL OR p_operacion NOT IN ('AGENTE', 'ASISTENTE') THEN
    RAISE insufficient_privilege;
  END IF;

  -- Serializa globalmente para que los topes por usuario y del proyecto sean atómicos.
  PERFORM pg_catalog.pg_advisory_xact_lock(771233, 0);
  PERFORM pg_catalog.pg_advisory_xact_lock(771233, pg_catalog.hashtext(actor::text));
  DELETE FROM tb4_ia_privado.solicitudes
    WHERE creada_en < pg_catalog.clock_timestamp() - interval '2 days';

  SELECT EXISTS (SELECT FROM tb4_ia_privado.solicitudes
    WHERE actor_id = actor AND operacion = p_operacion AND solicitud_id = p_solicitud_id)
    INTO existente;
  IF existente THEN
    RETURN pg_catalog.jsonb_build_object('permitida', true, 'nueva', false, 'reservaId', p_solicitud_id);
  END IF;

  SELECT pg_catalog.count(*) FILTER (WHERE creada_en >= pg_catalog.clock_timestamp() - interval '1 hour')::integer,
         pg_catalog.count(*) FILTER (WHERE creada_en >= pg_catalog.clock_timestamp() - interval '1 day')::integer
    INTO actor_hora, actor_dia
    FROM tb4_ia_privado.solicitudes
    WHERE actor_id = actor;
  SELECT pg_catalog.count(*)::integer INTO total_dia FROM tb4_ia_privado.solicitudes
    WHERE creada_en >= pg_catalog.clock_timestamp() - interval '1 day';

  -- Topes conservadores: 20 solicitudes por usuario/hora y 200 por proyecto/día.
  IF actor_hora >= 20 OR actor_dia >= 100 OR total_dia >= 200 THEN
    RETURN pg_catalog.jsonb_build_object('permitida', false, 'nueva', false, 'reservaId', p_solicitud_id);
  END IF;

  INSERT INTO tb4_ia_privado.solicitudes(actor_id, solicitud_id, operacion)
    VALUES (actor, p_solicitud_id, p_operacion);
  RETURN pg_catalog.jsonb_build_object('permitida', true, 'nueva', true, 'reservaId', p_solicitud_id);
END;
$funcion$;

REVOKE ALL ON FUNCTION public.reservar_cuota_ia_tb4(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reservar_cuota_ia_tb4(uuid, uuid, text) TO authenticated;
GRANT tb4_control_ia TO CURRENT_USER WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO tb4_control_ia;
ALTER FUNCTION public.reservar_cuota_ia_tb4(uuid, uuid, text) OWNER TO tb4_control_ia;
REVOKE CREATE ON SCHEMA public FROM tb4_control_ia;
REVOKE tb4_control_ia FROM CURRENT_USER;

COMMIT;
