-- Conserva la publicación y sus referencias históricas después del intercambio.
BEGIN;
CREATE FUNCTION tb4_reservas_privado.impedir_retiro_articulo_vendido()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $f$
BEGIN
  IF OLD.estado = 'vendido' AND NEW.eliminado_en IS DISTINCT FROM OLD.eliminado_en THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'ARTICULO_VENDIDO';
  END IF;
  RETURN NEW;
END;
$f$;
REVOKE ALL ON FUNCTION tb4_reservas_privado.impedir_retiro_articulo_vendido()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER articulos_vendidos_no_retirar_tb4 BEFORE UPDATE OF eliminado_en ON public.articulos
  FOR EACH ROW EXECUTE FUNCTION tb4_reservas_privado.impedir_retiro_articulo_vendido();
COMMIT;
