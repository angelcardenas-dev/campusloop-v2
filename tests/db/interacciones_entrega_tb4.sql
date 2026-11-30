-- Ejecutar después de instalar las migraciones incrementales de Reservas.
BEGIN;
DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.reservas WHERE conversacion_id IS NULL) THEN
    RAISE EXCEPTION 'Hay reservas históricas sin conversación';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.reservas r JOIN public.conversaciones c ON c.id = r.conversacion_id
    WHERE (r.articulo_id, r.comprador_id, r.vendedor_id)
      IS DISTINCT FROM (c.articulo_id, c.comprador_id, c.vendedor_id)
  ) THEN RAISE EXCEPTION 'Reserva vinculada a otros participantes'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public'
    AND indexname = 'reservas_articulo_activo_uq') THEN
    RAISE EXCEPTION 'Falta unicidad de reserva activa';
  END IF;
  IF NOT pg_catalog.has_function_privilege('authenticated',
    'public.consultar_interlocutor_tb4(uuid,uuid)', 'EXECUTE')
    OR pg_catalog.has_function_privilege('anon',
      'public.consultar_interlocutor_tb4(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ACL de identidad de interlocutor incorrecta';
  END IF;
  IF NOT pg_catalog.has_function_privilege('authenticated',
    'public.acordar_entrega_mi_reserva(uuid,integer,uuid,text,text,timestamptz,boolean,uuid)', 'EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated',
      'public.acordar_lugar_mi_reserva(uuid,integer,uuid,boolean,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ACL del acuerdo de entrega incorrecta';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'reservas_entrega_aceptada_tb4'
    AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Falta control de confirmación bilateral';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'reservas_no_cancelar_confirmada_tb4'
    AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Falta protección contra cancelación tras confirmación individual';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'articulos_vendidos_no_retirar_tb4'
    AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Falta protección de publicaciones vendidas';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'conversaciones')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'reservas') THEN
    RAISE EXCEPTION 'Faltan tablas de interacción en Realtime';
  END IF;
  IF NOT pg_catalog.has_column_privilege('authenticated', 'public.reservas',
    'entrega_programada_en', 'SELECT')
    OR pg_catalog.has_column_privilege('authenticated', 'public.reservas',
      'entrega_programada_en', 'UPDATE')
    OR pg_catalog.has_column_privilege('anon', 'public.reservas',
      'entrega_programada_en', 'SELECT') THEN
    RAISE EXCEPTION 'ACL de la fecha de entrega incorrecta';
  END IF;
END;
$test$;
ROLLBACK;
