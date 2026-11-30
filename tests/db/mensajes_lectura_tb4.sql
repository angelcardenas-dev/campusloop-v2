-- Ejecutar solo en PostgreSQL desechable después de todas las migraciones TB4.
-- Prueba cursores por participante, aislamiento, ejecución de RPC y ACL.
BEGIN;

DO $precondiciones$
BEGIN
  IF NOT EXISTS (SELECT FROM public.categorias WHERE activa)
    OR NOT EXISTS (SELECT FROM public.campus WHERE activo) THEN
    RAISE EXCEPTION 'La fixture requiere al menos una categoría y un campus activo';
  END IF;
  IF EXISTS (SELECT FROM auth.users WHERE id BETWEEN
      '00000000-0000-4000-8000-000000000081'::uuid AND '00000000-0000-4000-8000-000000000083'::uuid) THEN
    RAISE EXCEPTION 'Los UUID de esta fixture ya existen';
  END IF;
END;
$precondiciones$;

INSERT INTO auth.users (id, email, email_confirmed_at, is_anonymous) VALUES
  ('00000000-0000-4000-8000-000000000081', 'lectura-vendedor@test.invalid', now(), false),
  ('00000000-0000-4000-8000-000000000082', 'lectura-comprador@test.invalid', now(), false),
  ('00000000-0000-4000-8000-000000000083', 'lectura-tercero@test.invalid', now(), false);

INSERT INTO public.articulos (
  id, vendedor_id, titulo, descripcion, categoria_id, condicion, precio_centimos, moneda,
  campus_id, imagen_bucket, imagen_ruta, imagen_url, imagen_formato, imagen_bytes, imagen_ancho, imagen_alto
)
SELECT '00000000-0000-4000-8000-000000000084',
  '00000000-0000-4000-8000-000000000081', 'Artículo de prueba', 'Artículo para probar lectura.',
  cat.id, 'usado', 1000, 'PEN', campus.id, 'articulos',
  '00000000-0000-4000-8000-000000000081/lectura.jpg',
  'https://example.invalid/lectura.jpg', 'image/jpeg', 100, 10, 10
FROM (SELECT id FROM public.categorias WHERE activa ORDER BY id LIMIT 1) cat
CROSS JOIN (SELECT id FROM public.campus WHERE activo ORDER BY id LIMIT 1) campus;

INSERT INTO public.conversaciones (id, articulo_id, comprador_id, vendedor_id) VALUES
  ('00000000-0000-4000-8000-000000000085', '00000000-0000-4000-8000-000000000084',
   '00000000-0000-4000-8000-000000000082', '00000000-0000-4000-8000-000000000081');
INSERT INTO public.mensajes (id, conversacion_id, remitente_id, texto, posicion) VALUES
  ('00000000-0000-4000-8000-000000000086', '00000000-0000-4000-8000-000000000085',
   '00000000-0000-4000-8000-000000000082', 'Mensaje del comprador', 1),
  ('00000000-0000-4000-8000-000000000087', '00000000-0000-4000-8000-000000000085',
   '00000000-0000-4000-8000-000000000081', 'Respuesta del vendedor', 2);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000082","is_anonymous":false}', true);
DO $comprador$
DECLARE
  filas jsonb[];
  marcado jsonb;
BEGIN
  SELECT array_agg(v ORDER BY v->>'conversacionId') INTO filas
    FROM public.consultar_mis_mensajes_no_leidos('00000000-0000-4000-8000-000000000082') v;
  IF coalesce(cardinality(filas), 0) <> 1
    OR filas[1]->>'cantidad' <> '1' OR filas[1]->>'ultimaPosicion' <> '2' THEN
    RAISE EXCEPTION 'El comprador debe tener un mensaje no leído en la posición 2: %', filas;
  END IF;
  marcado := public.marcar_mis_mensajes_leidos(
    '00000000-0000-4000-8000-000000000085', '00000000-0000-4000-8000-000000000082');
  IF marcado->>'leidoHasta' <> '2' THEN RAISE EXCEPTION 'Cursor de lectura incorrecto: %', marcado; END IF;
  IF EXISTS (SELECT FROM public.consultar_mis_mensajes_no_leidos(
      '00000000-0000-4000-8000-000000000082')) THEN
    RAISE EXCEPTION 'Marcar como leído no limpió el conteo';
  END IF;
  BEGIN
    UPDATE public.conversaciones SET comprador_leido_hasta = 0
      WHERE id = '00000000-0000-4000-8000-000000000085';
    RAISE EXCEPTION 'Authenticated modificó directamente el cursor';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$comprador$;

SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000081","is_anonymous":false}', true);
DO $vendedor$
DECLARE
  filas jsonb[];
BEGIN
  SELECT array_agg(v) INTO filas
    FROM public.consultar_mis_mensajes_no_leidos('00000000-0000-4000-8000-000000000081') v;
  IF coalesce(cardinality(filas), 0) <> 1
    OR filas[1]->>'cantidad' <> '1' OR filas[1]->>'ultimaPosicion' <> '1' THEN
    RAISE EXCEPTION 'El vendedor debe ver como no leído el mensaje del comprador: %', filas;
  END IF;
END;
$vendedor$;

SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000083","is_anonymous":false}', true);
DO $tercero$
BEGIN
  IF EXISTS (SELECT FROM public.consultar_mis_mensajes_no_leidos(
      '00000000-0000-4000-8000-000000000083')) THEN
    RAISE EXCEPTION 'Un tercero recibió mensajes de otra conversación';
  END IF;
  BEGIN
    PERFORM public.marcar_mis_mensajes_leidos(
      '00000000-0000-4000-8000-000000000085', '00000000-0000-4000-8000-000000000083');
    RAISE EXCEPTION 'Un tercero marcó una conversación ajena';
  EXCEPTION WHEN SQLSTATE 'PT404' THEN NULL;
  END;
END;
$tercero$;

RESET ROLE;
DO $acl$
BEGIN
  IF has_function_privilege('anon', 'public.consultar_mis_mensajes_no_leidos(uuid)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.marcar_mis_mensajes_leidos(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon tiene permisos de lectura o actualización de cursores';
  END IF;
  IF has_column_privilege('authenticated', 'public.conversaciones', 'comprador_leido_hasta', 'UPDATE')
    OR has_column_privilege('authenticated', 'public.conversaciones', 'vendedor_leido_hasta', 'UPDATE') THEN
    RAISE EXCEPTION 'authenticated tiene escritura directa de cursores';
  END IF;
END;
$acl$;

ROLLBACK;
