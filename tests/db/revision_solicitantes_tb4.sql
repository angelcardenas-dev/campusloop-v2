-- Ejecutar solo en PostgreSQL desechable, después de la migración 20261127183210.
-- Comprueba que el revisor autorizado recibe nombre/correo y otros actores no.
BEGIN;

DO $precondiciones$
DECLARE campus uuid;
BEGIN
  IF EXISTS (SELECT FROM auth.users WHERE id IN (
      '60000000-0000-4000-8000-000000000071'::uuid,
      '60000000-0000-4000-8000-000000000072'::uuid,
      '60000000-0000-4000-8000-000000000073'::uuid)) THEN
    RAISE EXCEPTION 'Los UUID sintéticos de revisión ya existen';
  END IF;
  SELECT id INTO campus FROM public.campus WHERE activo ORDER BY id LIMIT 1;
  IF campus IS NULL THEN RAISE EXCEPTION 'Falta un campus activo para la fixture'; END IF;
  IF EXISTS (SELECT FROM public.documentos_legales_registro WHERE activo) THEN
    RAISE EXCEPTION 'Ejecutar en una base desechable sin documentos activos previos';
  END IF;
  IF NOT pg_catalog.has_function_privilege('authenticated',
       'public.consultar_solicitudes_revision(integer,timestamptz,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon',
       'public.consultar_solicitudes_revision(integer,timestamptz,uuid)', 'EXECUTE')
     OR pg_catalog.has_column_privilege('authenticated', 'auth.users', 'email', 'SELECT')
     OR pg_catalog.has_column_privilege('anon', 'auth.users', 'email', 'SELECT') THEN
    RAISE EXCEPTION 'Permisos de RPC o auth.users incompatibles';
  END IF;
END;
$precondiciones$;

INSERT INTO public.documentos_legales_registro (clave, version, url, activo) VALUES
  ('TERMINOS_CONDICIONES', 'TEST-REVISION-SINTETICA', 'https://example.invalid/test-terms', true),
  ('POLITICA_PRIVACIDAD', 'TEST-REVISION-SINTETICA', 'https://example.invalid/test-privacy', true);

DO $usuarios$
DECLARE
  campus uuid;
  persona record;
  documentos jsonb := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('clave', 'TERMINOS_CONDICIONES', 'version', 'TEST-REVISION-SINTETICA'),
    pg_catalog.jsonb_build_object('clave', 'POLITICA_PRIVACIDAD', 'version', 'TEST-REVISION-SINTETICA')
  );
BEGIN
  SELECT c.id INTO STRICT campus
    FROM public.campus c
    JOIN public.universidades u ON u.id = c.universidad_id AND u.activa AND u.sigla = 'UPC'
    JOIN public.dominios_universitarios d ON d.universidad_id = u.id AND d.activo AND d.dominio = 'upc.edu.pe'
    WHERE c.activo ORDER BY c.id LIMIT 1;
  FOR persona IN
    SELECT * FROM (VALUES
      ('60000000-0000-4000-8000-000000000071'::uuid, 'reviewer@upc.edu.pe', 'Revisor sintético'),
      ('60000000-0000-4000-8000-000000000072'::uuid, 'applicant@upc.edu.pe', 'Solicitante sintético'),
      ('60000000-0000-4000-8000-000000000073'::uuid, 'other@upc.edu.pe', 'Tercero sintético')
    ) AS personas(id, correo, nombre)
  LOOP
    INSERT INTO auth.users (id, email, email_confirmed_at, is_anonymous, raw_user_meta_data)
    VALUES (persona.id, persona.correo, pg_catalog.clock_timestamp(), false,
      pg_catalog.jsonb_build_object('campusloop_nombre_visible', persona.nombre,
        'campusloop_campus_id', campus::text, 'campusloop_documentos_aceptados', documentos));
  END LOOP;
END;
$usuarios$;

DO $fixture$
DECLARE campus uuid;
BEGIN
  SELECT id INTO STRICT campus FROM public.campus WHERE activo ORDER BY id LIMIT 1;
  UPDATE public.perfiles SET nombre_visible = 'Solicitante sintético', campus_id = campus
    WHERE id = '60000000-0000-4000-8000-000000000072';
  INSERT INTO tb4_ventas_privado.revisores(perfil_id, habilitado)
    VALUES ('60000000-0000-4000-8000-000000000071', true);
  INSERT INTO tb4_ventas_privado.normas(version, vigente) VALUES ('TEST-REVISION-SINTETICA', true);
  INSERT INTO tb4_ventas_privado.solicitudes (
    id, solicitante_id, clave_idempotencia, tiene_experiencia, campus_id_al_enviar,
    normas_version, normas_aceptadas_en, estado, enviada_en, responder_antes_de
  ) VALUES (
    '60000000-0000-4000-8000-000000000074',
    '60000000-0000-4000-8000-000000000072',
    '60000000-0000-4000-8000-000000000075', false, campus,
    'TEST-REVISION-SINTETICA', pg_catalog.clock_timestamp(), 'pendiente',
    pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '48 hours'
  );
END;
$fixture$;

SET LOCAL ROLE authenticated;
SELECT pg_catalog.set_config('request.jwt.claims',
  '{"sub":"60000000-0000-4000-8000-000000000071","is_anonymous":false}', true);
DO $revisor$
DECLARE fila jsonb;
BEGIN
  SELECT consulta.valor INTO fila
    FROM public.consultar_solicitudes_revision(20, NULL, NULL) AS consulta(valor)
    WHERE consulta.valor ->> 'id' = '60000000-0000-4000-8000-000000000074';
  IF fila IS NULL
     OR fila ->> 'nombreSolicitante' <> 'Solicitante sintético'
     OR fila ->> 'correoSolicitante' <> 'applicant@test.invalid' THEN
    RAISE EXCEPTION 'El revisor habilitado no recibió los datos mínimos del solicitante';
  END IF;
END;
$revisor$;

SELECT pg_catalog.set_config('request.jwt.claims',
  '{"sub":"60000000-0000-4000-8000-000000000073","is_anonymous":false}', true);
DO $tercero$
DECLARE rechazado boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM public.consultar_solicitudes_revision(20, NULL, NULL);
  EXCEPTION WHEN insufficient_privilege THEN
    rechazado := true;
  END;
  IF NOT rechazado THEN RAISE EXCEPTION 'Una cuenta no revisora consultó la cola'; END IF;
END;
$tercero$;
RESET ROLE;

DO $acl_final$
BEGIN
  IF pg_catalog.has_column_privilege('authenticated', 'auth.users', 'email', 'SELECT')
     OR pg_catalog.has_column_privilege('anon', 'auth.users', 'email', 'SELECT')
     OR pg_catalog.has_function_privilege('anon',
       'public.consultar_solicitudes_revision(integer,timestamptz,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'La consulta de correo se expuso fuera de la RPC autorizada';
  END IF;
END;
$acl_final$;

ROLLBACK;
