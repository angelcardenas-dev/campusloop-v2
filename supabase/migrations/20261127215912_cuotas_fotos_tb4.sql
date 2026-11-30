BEGIN;

CREATE ROLE tb4_cuotas_fotos NOLOGIN NOSUPERUSER NOINHERIT NOBYPASSRLS;

GRANT tb4_cuotas_fotos TO CURRENT_USER WITH SET TRUE;
GRANT USAGE,CREATE ON SCHEMA tb4_ventas_privado TO tb4_cuotas_fotos;
GRANT USAGE ON SCHEMA public,auth TO tb4_cuotas_fotos;
GRANT EXECUTE ON FUNCTION auth.uid(),auth.jwt() TO tb4_cuotas_fotos;
GRANT CREATE ON SCHEMA public TO tb4_cuotas_fotos;

CREATE TABLE tb4_ventas_privado.cuotas_fotos (
  actor_id uuid NOT NULL,
  operacion text NOT NULL CHECK (operacion IN ('verificar','firmar','subir')),
  ventana_inicio timestamptz NOT NULL,
  solicitudes integer NOT NULL CHECK (solicitudes > 0),
  PRIMARY KEY (actor_id,operacion)
);
CREATE TABLE tb4_ventas_privado.fotos_operaciones_activas (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  operacion text NOT NULL CHECK (operacion IN ('verificar','firmar')),
  expira_en timestamptz NOT NULL
);
CREATE INDEX fotos_operaciones_activas_actor_idx
  ON tb4_ventas_privado.fotos_operaciones_activas(actor_id,operacion,expira_en);
ALTER TABLE tb4_ventas_privado.cuotas_fotos OWNER TO tb4_cuotas_fotos;
ALTER TABLE tb4_ventas_privado.fotos_operaciones_activas OWNER TO tb4_cuotas_fotos;
ALTER TABLE tb4_ventas_privado.cuotas_fotos ENABLE ROW LEVEL SECURITY;
ALTER TABLE tb4_ventas_privado.fotos_operaciones_activas ENABLE ROW LEVEL SECURITY;
CREATE POLICY cuotas_fotos_owner ON tb4_ventas_privado.cuotas_fotos
  TO tb4_cuotas_fotos USING (true) WITH CHECK (true);
CREATE POLICY fotos_activas_owner ON tb4_ventas_privado.fotos_operaciones_activas
  TO tb4_cuotas_fotos USING (true) WITH CHECK (true);
REVOKE ALL ON tb4_ventas_privado.cuotas_fotos,
  tb4_ventas_privado.fotos_operaciones_activas FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON tb4_ventas_privado.cuotas_fotos,
  tb4_ventas_privado.fotos_operaciones_activas TO tb4_cuotas_fotos;

CREATE FUNCTION public.tb4_adquirir_cuota_fotos(p_actor uuid,p_operacion text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $f$
DECLARE
  ahora timestamptz := pg_catalog.clock_timestamp();
  inicio timestamptz;
  ventana_segundos integer;
  limite integer;
  solicitudes_actuales integer;
  activas integer;
  lease uuid;
BEGIN
  IF p_actor IS NULL OR p_operacion IS NULL OR p_operacion NOT IN ('verificar','firmar') THEN
    RAISE invalid_parameter_value;
  END IF;
  ventana_segundos := 900;
  limite := CASE p_operacion WHEN 'verificar' THEN 20 ELSE 120 END;
  inicio := pg_catalog.to_timestamp(
    pg_catalog.floor(extract(epoch FROM ahora)::double precision / ventana_segundos) * ventana_segundos);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_actor::text || ':' || p_operacion, 70421));
  DELETE FROM tb4_ventas_privado.fotos_operaciones_activas
    WHERE actor_id=p_actor AND operacion=p_operacion AND expira_en<=ahora;
  SELECT pg_catalog.count(*) INTO activas FROM tb4_ventas_privado.fotos_operaciones_activas
    WHERE actor_id=p_actor AND operacion=p_operacion;
  IF activas>=2 THEN RETURN NULL; END IF;

  SELECT solicitudes INTO solicitudes_actuales FROM tb4_ventas_privado.cuotas_fotos
    WHERE actor_id=p_actor AND operacion=p_operacion FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO tb4_ventas_privado.cuotas_fotos(actor_id,operacion,ventana_inicio,solicitudes)
      VALUES(p_actor,p_operacion,inicio,1);
  ELSIF (SELECT ventana_inicio FROM tb4_ventas_privado.cuotas_fotos
      WHERE actor_id=p_actor AND operacion=p_operacion)<>inicio THEN
    UPDATE tb4_ventas_privado.cuotas_fotos SET ventana_inicio=inicio,solicitudes=1
      WHERE actor_id=p_actor AND operacion=p_operacion;
  ELSIF solicitudes_actuales>=limite THEN
    RETURN NULL;
  ELSE
    UPDATE tb4_ventas_privado.cuotas_fotos SET solicitudes=solicitudes+1
      WHERE actor_id=p_actor AND operacion=p_operacion;
  END IF;
  lease := pg_catalog.gen_random_uuid();
  INSERT INTO tb4_ventas_privado.fotos_operaciones_activas(id,actor_id,operacion,expira_en)
    VALUES(lease,p_actor,p_operacion,ahora+interval '30 seconds');
  RETURN lease;
END;
$f$;

CREATE FUNCTION public.tb4_liberar_cuota_fotos(p_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $f$
BEGIN
  IF p_id IS NULL THEN RETURN false; END IF;
  DELETE FROM tb4_ventas_privado.fotos_operaciones_activas WHERE id=p_id;
  RETURN FOUND;
END;
$f$;

CREATE FUNCTION public.tb4_admitir_subida_foto()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $f$
DECLARE
  actor uuid := auth.uid();
  ahora timestamptz := pg_catalog.clock_timestamp();
  inicio timestamptz;
  solicitudes_actuales integer;
BEGIN
  IF actor IS NULL OR ((auth.jwt()->'is_anonymous')='false'::jsonb) IS NOT TRUE THEN RETURN false; END IF;
  inicio := pg_catalog.to_timestamp(pg_catalog.floor(extract(epoch FROM ahora)::double precision / 3600) * 3600);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || ':subir', 70421));
  SELECT solicitudes INTO solicitudes_actuales FROM tb4_ventas_privado.cuotas_fotos
    WHERE actor_id=actor AND operacion='subir' FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO tb4_ventas_privado.cuotas_fotos(actor_id,operacion,ventana_inicio,solicitudes)
      VALUES(actor,'subir',inicio,1);
  ELSIF (SELECT ventana_inicio FROM tb4_ventas_privado.cuotas_fotos
      WHERE actor_id=actor AND operacion='subir')<>inicio THEN
    UPDATE tb4_ventas_privado.cuotas_fotos SET ventana_inicio=inicio,solicitudes=1
      WHERE actor_id=actor AND operacion='subir';
  ELSIF solicitudes_actuales>=12 THEN
    RETURN false;
  ELSE
    UPDATE tb4_ventas_privado.cuotas_fotos SET solicitudes=solicitudes+1
      WHERE actor_id=actor AND operacion='subir';
  END IF;
  RETURN true;
END;
$f$;

ALTER FUNCTION public.tb4_adquirir_cuota_fotos(uuid,text) OWNER TO tb4_cuotas_fotos;
ALTER FUNCTION public.tb4_liberar_cuota_fotos(uuid) OWNER TO tb4_cuotas_fotos;
ALTER FUNCTION public.tb4_admitir_subida_foto() OWNER TO tb4_cuotas_fotos;
REVOKE ALL ON FUNCTION public.tb4_adquirir_cuota_fotos(uuid,text),
  public.tb4_liberar_cuota_fotos(uuid),public.tb4_admitir_subida_foto() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tb4_adquirir_cuota_fotos(uuid,text),
  public.tb4_liberar_cuota_fotos(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.tb4_admitir_subida_foto() TO authenticated;
CREATE POLICY fotos_tb4_cuota_alta ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (bucket_id<>'articulos' OR public.tb4_admitir_subida_foto());

REVOKE CREATE ON SCHEMA public FROM tb4_cuotas_fotos;
REVOKE CREATE ON SCHEMA tb4_ventas_privado FROM tb4_cuotas_fotos;
REVOKE tb4_cuotas_fotos FROM CURRENT_USER;
COMMIT;
