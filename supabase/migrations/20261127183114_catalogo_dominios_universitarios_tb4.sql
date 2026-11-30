BEGIN;
CREATE TABLE public.dominios_universitarios (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    universidad_id uuid NOT NULL REFERENCES public.universidades(id) ON DELETE RESTRICT,
    dominio text NOT NULL,
    activo boolean NOT NULL DEFAULT true,
    creado_en timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT dominios_universitarios_unicos UNIQUE (dominio),
    CONSTRAINT dominios_universitarios_formato CHECK (
        dominio = pg_catalog.lower(pg_catalog.btrim(dominio))
        AND dominio ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
    )
);
ALTER TABLE public.dominios_universitarios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dominios_universitarios FROM PUBLIC, anon, authenticated;
GRANT SELECT (universidad_id, dominio) ON public.dominios_universitarios TO anon, authenticated;
CREATE POLICY dominios_universitarios_consulta_activos
    ON public.dominios_universitarios FOR SELECT TO anon, authenticated
    USING (activo AND EXISTS (
        SELECT 1 FROM public.universidades u
        WHERE u.id = dominios_universitarios.universidad_id AND u.activa
    ));
GRANT SELECT (id, universidad_id, dominio, activo), UPDATE (id)
    ON public.dominios_universitarios TO tb4_editor_perfil;
CREATE POLICY dominios_universitarios_editor_lectura
    ON public.dominios_universitarios FOR SELECT TO tb4_editor_perfil
    USING (activo AND EXISTS (
        SELECT 1 FROM public.universidades u
        WHERE u.id = dominios_universitarios.universidad_id AND u.activa
    ));
CREATE POLICY dominios_universitarios_editor_bloqueo
    ON public.dominios_universitarios FOR UPDATE TO tb4_editor_perfil
    USING (activo) WITH CHECK (false);
INSERT INTO public.dominios_universitarios (universidad_id, dominio, activo)
SELECT u.id,v.dominio,true
FROM (VALUES ('UPC','upc.edu.pe'),('PUCP','pucp.edu.pe'),('UNMSM','unmsm.edu.pe'),('ULIMA','ulima.edu.pe')) v(sigla,dominio)
JOIN public.universidades u ON u.sigla=v.sigla AND u.activa;
DO $verificar$
BEGIN
    IF (SELECT count(*) FROM public.dominios_universitarios) <> 4 THEN
        RAISE EXCEPTION 'Se esperaban cuatro dominios institucionales';
    END IF;
END;
$verificar$;
COMMIT;
