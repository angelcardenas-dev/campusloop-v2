-- Ejecutar únicamente en una base PostgreSQL desechable después de todas las
-- migraciones TB4. Crea documentos legales y usuarios sintéticos dentro de la
-- transacción y revierte todo al final.
BEGIN;

DO $precondiciones$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.dominios_universitarios d
        JOIN public.universidades u ON u.id = d.universidad_id
        WHERE d.dominio = 'upc.edu.pe' AND d.activo AND u.sigla = 'UPC' AND u.activa
    ) THEN
        RAISE EXCEPTION 'Falta el dominio UPC verificado para la prueba';
    END IF;
    IF (SELECT count(*) FROM public.dominios_universitarios d
        JOIN public.universidades u ON u.id = d.universidad_id AND u.activa
        WHERE d.activo AND (u.sigla, d.dominio) IN (
            ('UPC', 'upc.edu.pe'), ('PUCP', 'pucp.edu.pe'),
            ('UNMSM', 'unmsm.edu.pe'), ('ULIMA', 'ulima.edu.pe')
        )) <> 4 THEN
        RAISE EXCEPTION 'Faltan dominios universitarios aplicados';
    END IF;
    IF EXISTS (SELECT 1 FROM public.documentos_legales_registro WHERE activo) THEN
        RAISE EXCEPTION 'Ejecutar en un entorno desechable sin documentos legales activos previos';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.users WHERE id BETWEEN
        '00000000-0000-4000-8000-000000000041'::uuid AND '00000000-0000-4000-8000-000000000060'::uuid) THEN
        RAISE EXCEPTION 'Los UUID de fixtures de esta prueba ya existen';
    END IF;
END;
$precondiciones$;

INSERT INTO public.documentos_legales_registro (clave, version, url, activo) VALUES
    ('TERMINOS_CONDICIONES', 'TEST-ROLLBACK-1', 'https://example.invalid/test-terms', true),
    ('POLITICA_PRIVACIDAD', 'TEST-ROLLBACK-1', 'https://example.invalid/test-privacy', true);

INSERT INTO public.universidades (id, nombre, sigla, activa) VALUES
    ('00000000-0000-4000-8000-000000000061', 'Universidad sintética inactiva', 'UTI', false),
    ('00000000-0000-4000-8000-000000000062', 'Universidad sintética activa', 'UTS', true);
INSERT INTO public.campus (id, universidad_id, nombre, activo) VALUES
    ('00000000-0000-4000-8000-000000000063', '00000000-0000-4000-8000-000000000061', 'Campus inactivo', true),
    ('00000000-0000-4000-8000-000000000064', '00000000-0000-4000-8000-000000000062', 'Campus sintético', true);
INSERT INTO public.dominios_universitarios (universidad_id, dominio, activo) VALUES
    ('00000000-0000-4000-8000-000000000061', 'inactiva.invalid', true),
    ('00000000-0000-4000-8000-000000000062', 'sintetica.invalid', true);

CREATE FUNCTION pg_temp.assert_signup_rechazado(
    p_id uuid, p_email text, p_campus uuid, p_documentos jsonb, p_mensaje text
) RETURNS void LANGUAGE plpgsql AS $prueba$
DECLARE
    estado text;
    mensaje text;
BEGIN
    BEGIN
        INSERT INTO auth.users (id, email, email_confirmed_at, is_anonymous, raw_user_meta_data)
        VALUES (p_id, p_email, NULL, false, jsonb_build_object(
            'campusloop_nombre_visible', 'Estudiante sintético',
            'campusloop_campus_id', p_campus::text,
            'campusloop_documentos_aceptados', p_documentos
        ));
        RAISE EXCEPTION USING ERRCODE = 'ZX001', MESSAGE = 'La inserción debería haberse rechazado';
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS estado = RETURNED_SQLSTATE, mensaje = MESSAGE_TEXT;
        IF estado <> '22023' OR mensaje <> p_mensaje THEN RAISE; END IF;
    END;
END;
$prueba$;

-- Dominio no admitido (incluye Gmail), correo de otra universidad y dominio desconocido.
SELECT pg_temp.assert_signup_rechazado('00000000-0000-4000-8000-000000000041', 'alumna@gmail.com',
    '82d7186a-920c-49e2-bcc5-9aaa03ad655e',
    '[{"clave":"TERMINOS_CONDICIONES","version":"TEST-ROLLBACK-1"},{"clave":"POLITICA_PRIVACIDAD","version":"TEST-ROLLBACK-1"}]',
    'REGISTRO_INVALIDO');
SELECT pg_temp.assert_signup_rechazado('00000000-0000-4000-8000-000000000042', 'alumna@pucp.edu.pe',
    '82d7186a-920c-49e2-bcc5-9aaa03ad655e',
    '[{"clave":"TERMINOS_CONDICIONES","version":"TEST-ROLLBACK-1"},{"clave":"POLITICA_PRIVACIDAD","version":"TEST-ROLLBACK-1"}]',
    'REGISTRO_INVALIDO');
SELECT pg_temp.assert_signup_rechazado('00000000-0000-4000-8000-000000000043', 'alumna@no-registrado.invalid',
    '82d7186a-920c-49e2-bcc5-9aaa03ad655e',
    '[{"clave":"TERMINOS_CONDICIONES","version":"TEST-ROLLBACK-1"},{"clave":"POLITICA_PRIVACIDAD","version":"TEST-ROLLBACK-1"}]',
    'REGISTRO_INVALIDO');

-- Universidad inactiva y campus de una universidad distinta del dominio UPC.
SELECT pg_temp.assert_signup_rechazado('00000000-0000-4000-8000-000000000044', 'alumna@inactiva.invalid',
    '00000000-0000-4000-8000-000000000063',
    '[{"clave":"TERMINOS_CONDICIONES","version":"TEST-ROLLBACK-1"},{"clave":"POLITICA_PRIVACIDAD","version":"TEST-ROLLBACK-1"}]',
    'REGISTRO_INVALIDO');
DO $campus_otra_universidad$
DECLARE
    campus_pucp uuid;
BEGIN
    SELECT c.id INTO campus_pucp FROM public.campus c
    JOIN public.universidades u ON u.id = c.universidad_id
    WHERE u.sigla = 'PUCP' AND c.activo ORDER BY c.id LIMIT 1;
    IF campus_pucp IS NULL THEN RAISE EXCEPTION 'Falta campus PUCP en la fixture autorizada'; END IF;
    PERFORM pg_temp.assert_signup_rechazado('00000000-0000-4000-8000-000000000045', 'alumna@upc.edu.pe',
        campus_pucp,
        '[{"clave":"TERMINOS_CONDICIONES","version":"TEST-ROLLBACK-1"},{"clave":"POLITICA_PRIVACIDAD","version":"TEST-ROLLBACK-1"}]',
        'REGISTRO_INVALIDO');
END;
$campus_otra_universidad$;

-- Falta de aceptación de documentos y duplicidad global de dominios.
SELECT pg_temp.assert_signup_rechazado('00000000-0000-4000-8000-000000000046', 'alumna@upc.edu.pe',
    '82d7186a-920c-49e2-bcc5-9aaa03ad655e', '[]', 'DOCUMENTOS_NO_ACEPTADOS');
DO $unicidad$
BEGIN
    BEGIN
        INSERT INTO public.dominios_universitarios (universidad_id, dominio, activo)
        VALUES ('00000000-0000-4000-8000-000000000062', 'upc.edu.pe', true);
        RAISE EXCEPTION 'Se aceptó un dominio duplicado';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
END;
$unicidad$;

-- El correo se normaliza, el trigger guarda datos y consentimiento en servidor,
-- pero no completa el perfil mientras el correo siga sin confirmar.
INSERT INTO auth.users (id, email, email_confirmed_at, is_anonymous, raw_user_meta_data) VALUES (
    '00000000-0000-4000-8000-000000000050', 'ESTUDIANTE@UPC.EDU.PE', NULL, false,
    '{"campusloop_nombre_visible":"Estudiante de prueba","campusloop_campus_id":"82d7186a-920c-49e2-bcc5-9aaa03ad655e","campusloop_documentos_aceptados":[{"clave":"TERMINOS_CONDICIONES","version":"TEST-ROLLBACK-1"},{"clave":"POLITICA_PRIVACIDAD","version":"TEST-ROLLBACK-1"}]}'::jsonb
);
INSERT INTO auth.sessions (id, user_id)
VALUES ('00000000-0000-4000-8000-000000000099', '00000000-0000-4000-8000-000000000050');
DO $captura$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.perfiles WHERE id = '00000000-0000-4000-8000-000000000050'
                   AND nombre_visible IS NULL AND campus_id IS NULL)
       OR NOT EXISTS (SELECT 1 FROM tb4_registro_privado.registros_pendientes
                      WHERE usuario_id = '00000000-0000-4000-8000-000000000050')
       OR (SELECT count(*) FROM tb4_registro_privado.aceptaciones_legales
           WHERE usuario_id = '00000000-0000-4000-8000-000000000050') <> 2
       OR EXISTS (SELECT 1 FROM tb4_registro_privado.aceptaciones_legales
                  WHERE usuario_id = '00000000-0000-4000-8000-000000000050'
                    AND aceptado_en > pg_catalog.clock_timestamp()) THEN
        RAISE EXCEPTION 'El trigger no guardó el pendiente/consentimientos con hora de servidor';
    END IF;
END;
$captura$;

SET LOCAL ROLE authenticated;
SELECT pg_catalog.set_config('request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-000000000050","is_anonymous":false,"session_id":"00000000-0000-4000-8000-000000000099"}', true);
DO $sin_confirmar$
BEGIN
    BEGIN
        PERFORM * FROM public.completar_mi_registro(
            '00000000-0000-4000-8000-000000000050', '00000000-0000-4000-8000-000000000099');
        RAISE EXCEPTION 'Se completó un perfil antes de confirmar el correo';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$sin_confirmar$;
RESET ROLE;

UPDATE auth.users SET email_confirmed_at = pg_catalog.clock_timestamp()
WHERE id = '00000000-0000-4000-8000-000000000050';
SET LOCAL ROLE authenticated;
DO $sesion_obsoleta$
BEGIN
    PERFORM pg_catalog.set_config('request.jwt.claims',
        '{"sub":"00000000-0000-4000-8000-000000000050","is_anonymous":false,"session_id":"00000000-0000-4000-8000-000000000099"}', true);
    BEGIN
        PERFORM * FROM public.completar_mi_registro(
            '00000000-0000-4000-8000-000000000050', '00000000-0000-4000-8000-000000000098');
        RAISE EXCEPTION 'Se aceptó una sesión esperada anterior';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$sesion_obsoleta$;
DO $completar$
DECLARE
    fila record;
BEGIN
    PERFORM pg_catalog.set_config('request.jwt.claims',
        '{"sub":"00000000-0000-4000-8000-000000000050","is_anonymous":false,"session_id":"00000000-0000-4000-8000-000000000099"}', true);
    SELECT * INTO STRICT fila FROM public.completar_mi_registro(
        '00000000-0000-4000-8000-000000000050', '00000000-0000-4000-8000-000000000099');
    IF fila.estado <> 'COMPLETADO' OR fila.id <> auth.uid()
       OR fila.nombre_visible <> 'Estudiante de prueba'
       OR fila.campus_id <> '82d7186a-920c-49e2-bcc5-9aaa03ad655e'::uuid
       OR fila.version <> 2 THEN
        RAISE EXCEPTION 'El perfil confirmado no se completó correctamente';
    END IF;
    SELECT * INTO STRICT fila FROM public.completar_mi_registro(
        '00000000-0000-4000-8000-000000000050', '00000000-0000-4000-8000-000000000099');
    IF fila.estado <> 'YA_COMPLETO' OR fila.version <> 2 THEN
        RAISE EXCEPTION 'La operación repetida no fue idempotente';
    END IF;
END;
$completar$;
RESET ROLE;

DO $seguridad$
BEGIN
    IF pg_catalog.has_schema_privilege('authenticated', 'tb4_registro_privado', 'USAGE')
       OR pg_catalog.has_table_privilege('authenticated', 'tb4_registro_privado.aceptaciones_legales', 'SELECT,INSERT,UPDATE,DELETE')
       OR pg_catalog.has_table_privilege('anon', 'tb4_registro_privado.registros_pendientes', 'SELECT,INSERT,UPDATE,DELETE')
       OR pg_catalog.has_function_privilege('anon', 'public.completar_mi_registro(uuid,uuid,text,uuid,jsonb)', 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('authenticated', 'public.completar_mi_registro(uuid,uuid,text,uuid,jsonb)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Los permisos del flujo de registro no cumplen mínimo privilegio';
    END IF;
END;
$seguridad$;

ROLLBACK;
