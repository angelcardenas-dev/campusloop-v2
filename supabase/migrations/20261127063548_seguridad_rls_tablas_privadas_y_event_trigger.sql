BEGIN;

-- Las tablas privadas solo se consumen desde funciones SECURITY DEFINER
-- y roles internos dedicados. RLS no concede acceso a anon/authenticated.
ALTER TABLE tb4_ventas_privado.solicitudes ENABLE ROW LEVEL SECURITY;
ALTER TABLE tb4_ventas_privado.notificaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE tb4_ventas_privado.fotos_en_limpieza ENABLE ROW LEVEL SECURITY;

-- El gestor necesita leer solicitudes para las RPC propias y la cola de revisión.
CREATE POLICY solicitudes_gestor_lectura
  ON tb4_ventas_privado.solicitudes FOR SELECT TO tb4_gestor_vendedores
  USING (true);

CREATE POLICY solicitudes_gestor_alta
  ON tb4_ventas_privado.solicitudes FOR INSERT TO tb4_gestor_vendedores
  WITH CHECK (solicitante_id = (SELECT tb4_perfiles_privado.actor_confirmado()));

CREATE POLICY solicitudes_gestor_decision
  ON tb4_ventas_privado.solicitudes FOR UPDATE TO tb4_gestor_vendedores
  USING (EXISTS (
    SELECT 1 FROM tb4_ventas_privado.revisores r
    WHERE r.perfil_id = (SELECT tb4_perfiles_privado.actor_confirmado())
      AND r.habilitado
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM tb4_ventas_privado.revisores r
    WHERE r.perfil_id = (SELECT tb4_perfiles_privado.actor_confirmado())
      AND r.habilitado
  ));

-- Notificaciones: lectura y marcado limitados al destinatario; altas solo por revisor.
CREATE POLICY notificaciones_gestor_lectura
  ON tb4_ventas_privado.notificaciones FOR SELECT TO tb4_gestor_vendedores
  USING (destinatario_id = (SELECT tb4_perfiles_privado.actor_confirmado()));

CREATE POLICY notificaciones_gestor_alta
  ON tb4_ventas_privado.notificaciones FOR INSERT TO tb4_gestor_vendedores
  WITH CHECK (EXISTS (
    SELECT 1 FROM tb4_ventas_privado.revisores r
    WHERE r.perfil_id = (SELECT tb4_perfiles_privado.actor_confirmado())
      AND r.habilitado
  ));

CREATE POLICY notificaciones_gestor_marcar
  ON tb4_ventas_privado.notificaciones FOR UPDATE TO tb4_gestor_vendedores
  USING (destinatario_id = (SELECT tb4_perfiles_privado.actor_confirmado()))
  WITH CHECK (destinatario_id = (SELECT tb4_perfiles_privado.actor_confirmado()));

-- El adaptador interno de artículos solo consulta las rutas excluidas.
CREATE POLICY fotos_limpieza_editor_lectura
  ON tb4_ventas_privado.fotos_en_limpieza FOR SELECT TO tb4_editor_articulos
  USING (true);

-- La función es un event trigger, no una RPC pública.
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

COMMIT;
