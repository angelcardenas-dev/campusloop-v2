// Datos de presentación de una exposición en un único navegador.
// La autorización y los estados efectivos proceden siempre de las RPC TB4.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const prefijo = 'campusloop_demo_v1_';

function almacenamiento() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function claveSolicitud(actorId) {
  if (typeof actorId !== 'string' || !UUID.test(actorId)) return null;
  const local = almacenamiento();
  if (!local) return null;
  const clave = `${prefijo}intencion_${actorId.toLowerCase()}`;
  try {
    const anterior = local.getItem(clave);
    if (typeof anterior === 'string' && UUID.test(anterior)) return anterior;
    const nueva = globalThis.crypto?.randomUUID?.();
    if (!nueva) return null;
    local.setItem(clave, nueva);
    return nueva;
  } catch { return null; }
}

export function eliminarClaveSolicitud(actorId) {
  if (typeof actorId !== 'string' || !UUID.test(actorId)) return;
  try { almacenamiento()?.removeItem(`${prefijo}intencion_${actorId.toLowerCase()}`); } catch { /* Opcional. */ }
}

export function guardarNombreDemo(actorId, nombre) {
  if (typeof actorId !== 'string' || !UUID.test(actorId)
    || typeof nombre !== 'string' || nombre.trim().length < 2 || nombre.length > 100) return;
  try { almacenamiento()?.setItem(`${prefijo}nombre_${actorId.toLowerCase()}`, nombre.trim()); }
  catch { /* La cuenta de Auth sigue siendo la fuente de identidad. */ }
}

export function leerNombreDemo(actorId) {
  if (typeof actorId !== 'string' || !UUID.test(actorId)) return null;
  try {
    const nombre = almacenamiento()?.getItem(`${prefijo}nombre_${actorId.toLowerCase()}`);
    return typeof nombre === 'string' && nombre.length >= 2 && nombre.length <= 100 ? nombre : null;
  } catch { return null; }
}

export function guardarSolicitud(id, { actorId, nombre, correo } = {}) {
  if (typeof id !== 'string' || !UUID.test(id) || typeof actorId !== 'string' || !UUID.test(actorId)
    || typeof nombre !== 'string' || nombre.length > 100 || typeof correo !== 'string' || correo.length > 254) return;
  try {
    almacenamiento()?.setItem(`${prefijo}solicitud_${id.toLowerCase()}`, JSON.stringify({
      actorId: actorId.toLowerCase(), nombre: nombre.trim(), correo: correo.trim().toLowerCase(),
    }));
  } catch { /* La RPC ya confirmó la solicitud; la copia local es opcional. */ }
}

export function leerSolicitud(id) {
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  try {
    const dato = JSON.parse(almacenamiento()?.getItem(`${prefijo}solicitud_${id.toLowerCase()}`) ?? 'null');
    if (dato && typeof dato.actorId === 'string' && UUID.test(dato.actorId)
      && typeof dato.nombre === 'string' && dato.nombre.length <= 100
      && typeof dato.correo === 'string' && dato.correo.length <= 254) return dato;
  } catch { /* No se muestra información local corrupta. */ }
  return null;
}

export function guardarDecisionSolicitud(id, estado) {
  if (!['aprobado', 'rechazado'].includes(estado)) return;
  const anterior = leerSolicitud(id);
  if (!anterior) return;
  try {
    almacenamiento()?.setItem(`${prefijo}solicitud_${id.toLowerCase()}`,
      JSON.stringify({ ...anterior, estado }));
  } catch { /* La decisión confirmada en la RPC conserva su validez. */ }
}
