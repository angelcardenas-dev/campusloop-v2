-- Solo las señales necesarias para conversaciones nuevas y cambios de reserva.
BEGIN;
DO $sql$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'Falta la publicación supabase_realtime';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'conversaciones') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.conversaciones;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'reservas') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.reservas;
  END IF;
END;
$sql$;
COMMIT;
