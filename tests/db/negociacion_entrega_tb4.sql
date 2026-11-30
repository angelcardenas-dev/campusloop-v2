-- Base desechable con Auth simulado; el migrador debe poder SET ROLE authenticated.
BEGIN;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
 ('11111111-1111-4111-8111-111111111111','buyer@example.test',now()),
 ('22222222-2222-4222-8222-222222222222','seller@example.test',now()),
 ('66666666-6666-4666-8666-666666666666','third@example.test',now());
UPDATE public.perfiles SET nombre_visible = 'Vendedor sintético', vendedor_activado = true,
 campus_id = (SELECT id FROM public.campus WHERE activo LIMIT 1)
 WHERE id = '22222222-2222-4222-8222-222222222222';
UPDATE public.perfiles SET nombre_visible = 'Comprador sintético' WHERE id = '11111111-1111-4111-8111-111111111111';
INSERT INTO public.articulos (id, vendedor_id, titulo, descripcion, categoria_id, condicion,
 precio_centimos, campus_id, imagen_bucket, imagen_ruta, imagen_url, imagen_formato,
 imagen_bytes, imagen_ancho, imagen_alto)
SELECT '33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222',
 'Artículo sintético', 'Prueba de negociación', c.id, 'usado', 10000, u.id,
 'articulos', '22222222-2222-4222-8222-222222222222/prueba.jpg',
 'https://example.test/prueba.jpg', 'image/jpeg', 100, 10, 10
FROM public.categorias c CROSS JOIN public.campus u WHERE c.activa AND u.activo LIMIT 1;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","is_anonymous":false}', true);
DO $test$
DECLARE d jsonb; cid uuid; rid uuid;
BEGIN
 d := public.iniciar_mi_conversacion('33333333-3333-4333-8333-333333333333',
   '11111111-1111-4111-8111-111111111111');
 cid := (d->>'id')::uuid;
 d := public.crear_mi_reserva('33333333-3333-4333-8333-333333333333', 1,
   '11111111-1111-4111-8111-111111111111');
 rid := (d->>'id')::uuid;
 IF (d->>'conversacionId')::uuid IS DISTINCT FROM cid THEN RAISE EXCEPTION 'Reserva duplicó la conversación'; END IF;
 d := public.acordar_entrega_mi_reserva(rid, 1, NULL, 'Biblioteca central', 'Entrada principal',
   now() + interval '2 days', false, '11111111-1111-4111-8111-111111111111');
 IF d->>'accion' <> 'propuesta' OR d->>'estado' <> 'pendiente' THEN RAISE EXCEPTION 'Propuesta inicial incorrecta'; END IF;
 BEGIN
   PERFORM public.acordar_entrega_mi_reserva(rid, 2, NULL, NULL, NULL, NULL, true,
     '11111111-1111-4111-8111-111111111111');
   RAISE EXCEPTION 'Se permitió autoaceptar';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END;
$test$;

SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","is_anonymous":false}', true);
DO $test$
DECLARE rid uuid; d jsonb;
BEGIN
 SELECT id INTO rid FROM public.reservas WHERE articulo_id = '33333333-3333-4333-8333-333333333333';
 d := public.acordar_entrega_mi_reserva(rid, 2, NULL, NULL, NULL, NULL, false,
   '22222222-2222-4222-8222-222222222222');
 IF d->>'accion' <> 'rechazada' OR d->>'estado' <> 'pendiente' THEN RAISE EXCEPTION 'Rechazo canceló reserva'; END IF;
 d := public.acordar_entrega_mi_reserva(rid, 3, NULL, 'Patio principal', 'Junto a recepción',
   now() + interval '3 days', false, '22222222-2222-4222-8222-222222222222');
 IF d->>'accion' <> 'propuesta' THEN RAISE EXCEPTION 'Nueva propuesta incorrecta'; END IF;
END;
$test$;

SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","is_anonymous":false}', true);
DO $test$
DECLARE rid uuid; d jsonb;
BEGIN
 SELECT id INTO rid FROM public.reservas WHERE articulo_id = '33333333-3333-4333-8333-333333333333';
 d := public.acordar_entrega_mi_reserva(rid, 4, NULL, 'Biblioteca central', 'Puerta norte',
   now() + interval '4 days', false, '11111111-1111-4111-8111-111111111111');
 IF d->>'accion' <> 'contrapropuesta' THEN RAISE EXCEPTION 'Contrapropuesta incorrecta'; END IF;
END;
$test$;

SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","is_anonymous":false}', true);
DO $test$
DECLARE rid uuid; d jsonb;
BEGIN
 SELECT id INTO rid FROM public.reservas WHERE articulo_id = '33333333-3333-4333-8333-333333333333';
 BEGIN
   PERFORM public.acordar_entrega_mi_reserva(rid, 4, NULL, NULL, NULL, NULL, true,
     '22222222-2222-4222-8222-222222222222');
   RAISE EXCEPTION 'Se aceptó versión anterior';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 d := public.acordar_entrega_mi_reserva(rid, 5, NULL, NULL, NULL, NULL, true,
   '22222222-2222-4222-8222-222222222222');
 IF d->>'estado' <> 'confirmada' THEN RAISE EXCEPTION 'Acuerdo no confirmó reserva'; END IF;
END;
$test$;

SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","is_anonymous":false}', true);
DO $test$
DECLARE rid uuid; d jsonb;
BEGIN
 SELECT id INTO rid FROM public.reservas WHERE articulo_id = '33333333-3333-4333-8333-333333333333';
 d := public.gestionar_mi_reserva(rid, 6, 'confirmar_intercambio',
   '11111111-1111-4111-8111-111111111111');
 IF d->>'estado' <> 'confirmada' OR d->>'confirmadaCompraEn' IS NULL THEN
   RAISE EXCEPTION 'Confirmación individual incorrecta'; END IF;
END;
$test$;

SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","is_anonymous":false}', true);
DO $test$
DECLARE rid uuid; d jsonb;
BEGIN
 SELECT id INTO rid FROM public.reservas WHERE articulo_id = '33333333-3333-4333-8333-333333333333';
 BEGIN
   PERFORM public.gestionar_mi_reserva(rid, 7, 'cancelar',
     '22222222-2222-4222-8222-222222222222');
   RAISE EXCEPTION 'Se canceló tras la primera confirmación';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 d := public.gestionar_mi_reserva(rid, 7, 'confirmar_intercambio',
   '22222222-2222-4222-8222-222222222222');
 IF d->>'estado' <> 'completada' THEN RAISE EXCEPTION 'No se completó bilateralmente'; END IF;
 d := public.calificar_mi_intercambio(rid, 5, 'Entrega puntual',
   '22222222-2222-4222-8222-222222222222');
 IF (d->>'estrellas')::integer <> 5 THEN RAISE EXCEPTION 'Calificación de vendedor no registrada'; END IF;
END;
$test$;

SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","is_anonymous":false}', true);
DO $test$
DECLARE rid uuid; d jsonb;
BEGIN
 SELECT id INTO rid FROM public.reservas WHERE articulo_id = '33333333-3333-4333-8333-333333333333';
 d := public.calificar_mi_intercambio(rid, 4, 'Buen intercambio',
   '11111111-1111-4111-8111-111111111111');
 IF (d->>'estrellas')::integer <> 4 THEN RAISE EXCEPTION 'Calificación de comprador no registrada'; END IF;
 PERFORM public.calificar_mi_intercambio(rid, 4, 'Buen intercambio',
   '11111111-1111-4111-8111-111111111111');
 BEGIN
   PERFORM public.calificar_mi_intercambio(rid, 3, 'Otro valor',
     '11111111-1111-4111-8111-111111111111');
   RAISE EXCEPTION 'Se cambió una calificación existente';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
END;
$test$;

RESET ROLE;
DO $test$
BEGIN
 IF (SELECT estado FROM public.articulos WHERE id = '33333333-3333-4333-8333-333333333333') <> 'vendido'
 THEN RAISE EXCEPTION 'Artículo no vendido'; END IF;
 BEGIN
   UPDATE public.articulos SET eliminado_en = now() WHERE id = '33333333-3333-4333-8333-333333333333';
   RAISE EXCEPTION 'Se retiró artículo vendido';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
END;
$test$;

INSERT INTO public.articulos (id, vendedor_id, titulo, descripcion, categoria_id, condicion,
 precio_centimos, campus_id, imagen_bucket, imagen_ruta, imagen_url, imagen_formato,
 imagen_bytes, imagen_ancho, imagen_alto)
SELECT '77777777-7777-4777-8777-777777777777', '22222222-2222-4222-8222-222222222222',
 'Segundo artículo sintético', 'Prueba de reintento de reserva', c.id, 'usado', 20000, u.id,
 'articulos', '22222222-2222-4222-8222-222222222222/segunda.jpg',
 'https://example.test/segunda.jpg', 'image/jpeg', 100, 10, 10
FROM public.categorias c CROSS JOIN public.campus u WHERE c.activa AND u.activo LIMIT 1;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","is_anonymous":false}', true);
DO $test$
DECLARE cid uuid; rid uuid; d jsonb;
BEGIN
 d := public.iniciar_mi_conversacion('77777777-7777-4777-8777-777777777777',
   '11111111-1111-4111-8111-111111111111');
 cid := (d->>'id')::uuid;
 d := public.enviar_mi_mensaje(cid, '88888888-8888-4888-8888-888888888888',
   'Mensaje persistente', '11111111-1111-4111-8111-111111111111');
 IF d->>'texto' <> 'Mensaje persistente' THEN RAISE EXCEPTION 'Mensaje no persistido'; END IF;
 d := public.crear_mi_reserva('77777777-7777-4777-8777-777777777777', 1,
   '11111111-1111-4111-8111-111111111111');
 rid := (d->>'id')::uuid;
 PERFORM public.gestionar_mi_reserva(rid, 1, 'cancelar',
   '11111111-1111-4111-8111-111111111111');
 d := public.crear_mi_reserva('77777777-7777-4777-8777-777777777777', 3,
   '11111111-1111-4111-8111-111111111111');
 IF (d->>'conversacionId')::uuid IS DISTINCT FROM cid
   OR (SELECT count(*) FROM public.conversaciones WHERE articulo_id = '77777777-7777-4777-8777-777777777777') <> 1
   OR (SELECT count(*) FROM public.reservas WHERE articulo_id = '77777777-7777-4777-8777-777777777777') <> 2
   OR (SELECT count(*) FROM public.mensajes WHERE conversacion_id = cid) <> 1
 THEN RAISE EXCEPTION 'Se duplicó interacción o se perdió mensaje'; END IF;
 rid := (d->>'id')::uuid;
 d := public.acordar_entrega_mi_reserva(rid, 1, NULL, 'Biblioteca central', 'Mesa de entrada',
   now() + interval '2 days', false, '11111111-1111-4111-8111-111111111111');
 d := public.acordar_entrega_mi_reserva(rid, 2, NULL, 'Biblioteca central', 'Puerta de entrada',
   now() + interval '3 days', false, '11111111-1111-4111-8111-111111111111');
 IF d->>'accion' <> 'modificada' THEN RAISE EXCEPTION 'No se modificó propuesta propia'; END IF;
END;
$test$;

SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","is_anonymous":false}', true);
DO $test$
DECLARE rid uuid; d jsonb;
BEGIN
 SELECT id INTO rid FROM public.reservas WHERE articulo_id = '77777777-7777-4777-8777-777777777777'
   AND estado = 'pendiente';
 d := public.acordar_entrega_mi_reserva(rid, 3, NULL, 'Patio central', 'Junto a recepción',
   now() + interval '4 days', false, '22222222-2222-4222-8222-222222222222');
 IF d->>'accion' <> 'contrapropuesta' THEN RAISE EXCEPTION 'No se contrapropuso desde vendedor'; END IF;
 d := public.acordar_entrega_mi_reserva(rid, 4, NULL, NULL, NULL, NULL, false,
   '22222222-2222-4222-8222-222222222222');
 IF d->>'accion' <> 'retirada' OR d->>'estado' <> 'pendiente' THEN
   RAISE EXCEPTION 'Retirar propuesta canceló la reserva'; END IF;
END;
$test$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","is_anonymous":false}', true);
DO $test$
BEGIN
 IF EXISTS (SELECT 1 FROM public.reservas WHERE articulo_id = '33333333-3333-4333-8333-333333333333')
   OR EXISTS (SELECT 1 FROM public.conversaciones WHERE articulo_id = '33333333-3333-4333-8333-333333333333')
 THEN RAISE EXCEPTION 'Un tercero vio la interacción'; END IF;
END;
$test$;
ROLLBACK;
