BEGIN;
GRANT tb4_gestor_vendedores TO CURRENT_USER WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO tb4_gestor_vendedores;
CREATE OR REPLACE FUNCTION public.consultar_solicitudes_revision(p_limite integer DEFAULT 20, p_despues_de timestamp with time zone DEFAULT NULL::timestamp with time zone, p_despues_id uuid DEFAULT NULL::uuid)
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    actor uuid := tb4_perfiles_privado.actor_confirmado();
BEGIN
    IF actor IS NULL OR NOT EXISTS (
        SELECT FROM tb4_ventas_privado.revisores
        WHERE perfil_id = actor AND habilitado
    ) THEN
        RAISE insufficient_privilege;
    END IF;
    IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50
       OR (p_despues_de IS NULL) <> (p_despues_id IS NULL) THEN
        RAISE invalid_parameter_value;
    END IF;

    RETURN QUERY
    SELECT tb4_ventas_privado.dto_solicitud(s)
        || pg_catalog.jsonb_build_object(
            'solicitanteId', s.solicitante_id,
            'nombreSolicitante', p.nombre_visible,
            'correoSolicitante', NULL::text
        )
    FROM tb4_ventas_privado.solicitudes AS s
    JOIN public.perfiles AS p ON p.id = s.solicitante_id
    WHERE s.estado = 'pendiente'
      AND s.solicitante_id <> actor
      AND (p_despues_de IS NULL OR (s.responder_antes_de, s.id) > (p_despues_de, p_despues_id))
    ORDER BY s.responder_antes_de, s.id
    LIMIT p_limite;
END;
$function$;
REVOKE CREATE ON SCHEMA public FROM tb4_gestor_vendedores;
REVOKE tb4_gestor_vendedores FROM CURRENT_USER;
COMMIT;
