-- Lectura de publicaciones propias, incluidas las retiradas. Los permisos de
-- columna y la guarda restrictiva de sesión registrada ya existen en 00100.
BEGIN;
CREATE POLICY articulos_lectura_vendedor_propio ON public.articulos
  FOR SELECT TO authenticated
  USING (vendedor_id = (SELECT auth.uid())
    AND ((SELECT auth.jwt() -> 'is_anonymous') = 'false'::jsonb) IS TRUE);
COMMIT;
