-- Lectura autenticada y acotada de los campos públicos del perfil de vendedor.
-- No concede SELECT de perfiles a authenticated ni amplía las políticas del cliente.
BEGIN;

CREATE ROLE tb4_lector_perfil_vendedor NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public, tb4_perfiles_privado TO tb4_lector_perfil_vendedor;
GRANT EXECUTE ON FUNCTION tb4_perfiles_privado.actor_confirmado() TO tb4_lector_perfil_vendedor;
GRANT SELECT (id, nombre_visible, campus_id, vendedor_activado)
  ON public.perfiles TO tb4_lector_perfil_vendedor;

CREATE POLICY perfiles_vendedor_publico_lectura
  ON public.perfiles FOR SELECT TO tb4_lector_perfil_vendedor
  USING (vendedor_activado AND nombre_visible IS NOT NULL AND campus_id IS NOT NULL);

CREATE FUNCTION public.consultar_perfil_vendedor_tb4(p_usuario uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $funcion$
DECLARE actor uuid := tb4_perfiles_privado.actor_confirmado();
BEGIN
  IF actor IS NULL THEN RAISE insufficient_privilege; END IF;
  IF p_usuario IS NULL THEN RAISE invalid_parameter_value; END IF;

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
      'id', p.id,
      'nombreVisible', p.nombre_visible,
      'campusId', p.campus_id,
      'vendedorActivado', p.vendedor_activado
    )
    FROM public.perfiles p
    WHERE p.id = p_usuario
  );
END;
$funcion$;

REVOKE ALL ON FUNCTION public.consultar_perfil_vendedor_tb4(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consultar_perfil_vendedor_tb4(uuid) TO authenticated;
GRANT tb4_lector_perfil_vendedor TO CURRENT_USER WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO tb4_lector_perfil_vendedor;
ALTER FUNCTION public.consultar_perfil_vendedor_tb4(uuid) OWNER TO tb4_lector_perfil_vendedor;
REVOKE tb4_lector_perfil_vendedor FROM CURRENT_USER;
REVOKE CREATE ON SCHEMA public FROM tb4_lector_perfil_vendedor;

COMMIT;
