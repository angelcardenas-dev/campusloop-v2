BEGIN;
INSERT INTO public.campus (universidad_id,nombre,distrito,ciudad,activo)
SELECT u.id,v.nombre,v.distrito,'Lima',v.activo
FROM (VALUES
 ('UPC','Villa','Chorrillos',true),
 ('UPC','San Isidro','San Isidro',true),
 ('UPC','San Miguel','San Miguel',true),
 ('UPC','La Molina','La Molina',false),
 ('PUCP','CENTRUM PUCP','Santiago de Surco',true),
 ('PUCP','Centro Cultural PUCP','San Isidro',true),
 ('PUCP','Escuela de Música PUCP','Chorrillos',true),
 ('PUCP','Locales del Centro Histórico','Lima (Cercado de Lima)',true),
 ('PUCP','Idiomas PUCP - Pueblo Libre','Pueblo Libre',true),
 ('PUCP','Idiomas PUCP - San Borja','San Borja',true),
 ('UNMSM','San Fernando','Lima (Cercado de Lima)',true),
 ('UNMSM','Facultad de Medicina Veterinaria','San Borja',true),
 ('UNMSM','Centro Cultural de San Marcos','Lima (Cercado de Lima)',true),
 ('ULIMA','Mayorazgo','Ate',true)
) AS v(sigla,nombre,distrito,activo)
JOIN public.universidades u ON u.sigla=v.sigla AND u.activa
WHERE NOT EXISTS (
 SELECT 1 FROM public.campus c
 WHERE c.universidad_id=u.id AND lower(btrim(c.nombre))=lower(btrim(v.nombre))
);
COMMIT;
