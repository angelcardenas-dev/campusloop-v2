const RUTA = '/api/agente';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MENSAJES = Object.freeze({
  VALIDACION: 'Revisa el mensaje antes de enviarlo.', NO_AUTORIZADO: 'Inicia sesión para usar el agente.',
  CANCELADA: 'La solicitud fue cancelada.',
  SOLICITUD_CANCELADA: 'La solicitud fue cancelada.',
  LIMITE: 'Se alcanzó el límite de uso.', TIEMPO_AGOTADO: 'El agente tardó demasiado.',
  AGENTE_DESHABILITADO: 'El agente todavía no está habilitado.',
  RED: 'No pudimos conectar con el agente.', SERVIDOR: 'El agente no pudo completar la solicitud.',
});
const ESTADOS_ERROR = Object.freeze({ METODO_NO_PERMITIDO: 405, TIPO_NO_PERMITIDO: 415,
  CUERPO_GRANDE: 413, VALIDACION: 400, SOLICITUD_CANCELADA: 408, NO_AUTORIZADO: 401,
  ORIGEN_NO_PERMITIDO: 403, LIMITE: 429, TIEMPO_AGOTADO: 504,
  AGENTE_DESHABILITADO: 503, SERVIDOR: 502 });
const fallo = codigo => ({ ok: false, datos: null, error: { codigo: Object.hasOwn(MENSAJES, codigo) ? codigo : 'SERVIDOR',
  mensaje: Object.hasOwn(MENSAJES, codigo) ? MENSAJES[codigo] : MENSAJES.SERVIDOR } });
const objetoExacto = (v, claves) => v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === claves.length && claves.every(k => Object.hasOwn(v, k));
function esperarConCancelacion(promesa, signal) {
  return new Promise((resolve, reject) => {
    let finalizada = false;
    const limpiar = () => signal.removeEventListener('abort', cancelar);
    const terminar = (fn, valor) => { if (finalizada) return; finalizada = true; limpiar(); fn(valor); };
    const cancelar = () => terminar(reject, Object.assign(new Error('cancelada'), { codigo: 'CANCELADA' }));
    signal.addEventListener('abort', cancelar, { once: true });
    Promise.resolve(promesa).then(v => terminar(resolve, v), () => terminar(reject, Object.assign(new Error('fallo'), { codigo: 'DEPENDENCIA' })));
    if (signal.aborted) cancelar();
  });
}
async function leerJsonAcotado(response, signal) {
  const longitud = response.headers?.get('content-length');
  if (longitud !== null && longitud !== undefined && (!/^\d+$/.test(longitud) || Number(longitud) > 32768)) return null;
  const reader = response.body?.getReader(); if (!reader) return null;
  let bytes = 0; const partes = [];
  const cancelar = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancelar, { once: true });
  try {
    while (true) {
      const parte = await esperarConCancelacion(reader.read(), signal);
      if (parte.done) break;
      bytes += parte.value.byteLength;
      if (bytes > 32768) { void reader.cancel().catch(() => {}); return null; }
      partes.push(parte.value.slice());
    }
    const contenido = new Uint8Array(bytes); let offset = 0;
    for (const parte of partes) { contenido.set(parte, offset); offset += parte.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contenido));
  } catch { return null; }
  finally {
    signal.removeEventListener('abort', cancelar);
    if (!signal.aborted) reader.releaseLock();
  }
}
const UUID_VALIDO = valor => typeof valor === 'string' && UUID.test(valor);
export function validarResultado(datos) {
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return false;
  if (datos.tipo === 'mensaje') return Object.keys(datos).sort().join(',') === 'mensaje,tipo'
    && typeof datos.mensaje === 'string' && datos.mensaje.trim().length > 0 && datos.mensaje.length <= 4000;
  const estadosVendedor = ['APROBADO', 'PENDIENTE', 'RECHAZADO', 'NO_SOLICITADO'];
  const articuloValido = a => objetoExacto(a, ['id', 'titulo', 'precioCentimos', 'moneda', 'estado'])
    && UUID_VALIDO(a.id) && typeof a.titulo === 'string' && a.titulo.trim().length > 0 && a.titulo.length <= 100
    && Number.isSafeInteger(a.precioCentimos) && a.precioCentimos > 0 && a.moneda === 'PEN'
    && ['disponible', 'reservado', 'vendido'].includes(a.estado);
  if (datos.tipo === 'resultado_catalogo' || datos.tipo === 'publicaciones_propias') {
    const campo = datos.tipo === 'resultado_catalogo' ? 'articulos' : 'articulos';
    return objetoExacto(datos, ['tipo', campo]) && Array.isArray(datos[campo]) && datos[campo].length <= 24
      && datos[campo].every(articuloValido)
      && new Set(datos[campo].map(a => a.id.toLowerCase())).size === datos[campo].length;
  }
  if (datos.tipo === 'cuenta_propietaria') {
    const c = datos.cuenta;
    return objetoExacto(datos, ['tipo', 'cuenta']) && objetoExacto(c, ['nombre', 'universidad', 'campus', 'estadoVendedor'])
      && [c.nombre, c.universidad, c.campus].every(v => v === null || (typeof v === 'string' && v.length <= 150))
      && estadosVendedor.includes(c.estadoVendedor);
  }
  if (datos.tipo === 'estado_vendedor' || datos.tipo === 'vendedor_no_aprobado') {
    const claves = datos.tipo === 'estado_vendedor' ? ['estado', 'tipo', 'vendedorActivado'] : ['estado', 'tipo'];
    return objetoExacto(datos, claves) && estadosVendedor.includes(datos.estado)
      && (datos.tipo !== 'estado_vendedor' || datos.vendedorActivado === (datos.estado === 'APROBADO'));
  }
  if (datos.tipo === 'navegacion') return objetoExacto(datos, ['tipo', 'destino', 'articuloId'])
    && ['inicio', 'explorar', 'cuenta', 'publicaciones', 'reservas', 'publicar', 'activar_vendedor', 'detalle'].includes(datos.destino)
    && (datos.destino === 'detalle' ? UUID_VALIDO(datos.articuloId) : datos.articuloId === null);
  if (datos.tipo === 'resultado_titular') {
    const privado = datos.datos;
    if (Object.keys(datos).sort().join(',') !== 'datos,tipo' || !objetoExacto(privado, ['destino', 'reservas'])
      || privado.destino !== 'titular' || !Array.isArray(privado.reservas) || privado.reservas.length > 24) return false;
    const ids = new Set();
    return Array.from({ length: privado.reservas.length }, (_, i) => {
      const reserva = privado.reservas[i];
      if (!Object.hasOwn(privado.reservas, i) || !objetoExacto(reserva,
        ['id', 'titulo', 'precioCentimos', 'estado', 'rol', 'fecha', 'enlace']) || !UUID_VALIDO(reserva.id)
        || (reserva.titulo !== null && (typeof reserva.titulo !== 'string' || !reserva.titulo.trim() || reserva.titulo.length > 100))
        || (reserva.precioCentimos !== null && (!Number.isSafeInteger(reserva.precioCentimos) || reserva.precioCentimos < 0))
        || !['pendiente', 'confirmada', 'cancelada', 'rechazada', 'expirada', 'completada'].includes(reserva.estado)
        || !['comprador', 'vendedor'].includes(reserva.rol)
        || typeof reserva.fecha !== 'string' || !Number.isFinite(Date.parse(reserva.fecha))
        || reserva.enlace !== `/pages/reservas/reservas.html?reservaId=${reserva.id.toLowerCase()}`) return false;
      const id = reserva.id.toLowerCase(); if (ids.has(id)) return false; ids.add(id); return true;
    }).every(Boolean);
  }
  if (datos.tipo === 'borrador_revisable') {
    const d = datos.datos;
    return Object.keys(datos).sort().join(',') === 'datos,tipo' && objetoExacto(d, ['tipo', 'borrador', 'requiereRevisionHumana'])
      && d.tipo === 'borrador_publicacion' && d.requiereRevisionHumana === true
      && objetoExacto(d.borrador, ['titulo', 'descripcion', 'categoriaId', 'categoriaNombre', 'precioCentimos',
        'condicion', 'campusId', 'campusNombre'])
      && typeof d.borrador.titulo === 'string' && d.borrador.titulo.trim().length > 0 && Array.from(d.borrador.titulo).length <= 100
      && typeof d.borrador.descripcion === 'string' && d.borrador.descripcion.trim().length > 0 && Array.from(d.borrador.descripcion).length <= 1000
      && UUID_VALIDO(d.borrador.categoriaId) && UUID_VALIDO(d.borrador.campusId)
      && typeof d.borrador.categoriaNombre === 'string' && d.borrador.categoriaNombre.trim().length > 0 && Array.from(d.borrador.categoriaNombre).length <= 150
      && typeof d.borrador.campusNombre === 'string' && d.borrador.campusNombre.trim().length > 0 && Array.from(d.borrador.campusNombre).length <= 150
      && Number.isSafeInteger(d.borrador.precioCentimos) && d.borrador.precioCentimos > 0
      && ['nuevo', 'como_nuevo', 'buen_estado', 'usado'].includes(d.borrador.condicion);
  }
  return false;
}

export function crearClienteAgente({ obtenerToken, fetchImpl = (...args) => globalThis.fetch(...args),
  ruta = RUTA, timeoutMs = 20000 } = {}) {
  let secuencia = 0; let activa = null;
  return Object.freeze({ async solicitar({ mensaje, contexto = [], solicitudId, signal } = {}) {
    if (typeof mensaje !== 'string' || !mensaje.trim() || Array.from(mensaje).length > 2000
      || !Array.isArray(contexto) || contexto.length > 8 || typeof obtenerToken !== 'function'
      || typeof fetchImpl !== 'function' || ruta !== RUTA || !Number.isSafeInteger(timeoutMs)
      || timeoutMs < 1 || timeoutMs > 30000) return fallo('VALIDACION');
    const idSolicitud = solicitudId ?? (globalThis.crypto?.randomUUID?.() ?? '');
    if (!UUID.test(idSolicitud)) return fallo('VALIDACION');
    for (const item of contexto) if (!objetoExacto(item, ['role', 'content'])
      || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string'
      || !item.content.trim() || Array.from(item.content).length > 2000) return fallo('VALIDACION');
    if (signal?.aborted) return fallo('CANCELADA');
    const actual = ++secuencia; activa?.abort();
    const controller = new AbortController(); activa = controller; let vencido = false; let fase = 'token';
    const cancelar = () => controller.abort(); signal?.addEventListener('abort', cancelar, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(() => { vencido = true; controller.abort(); }, timeoutMs);
    try {
      if (controller.signal.aborted) return fallo('CANCELADA');
      const token = await esperarConCancelacion(obtenerToken({ signal: controller.signal }), controller.signal);
      if (controller.signal.aborted) return fallo(vencido ? 'TIEMPO_AGOTADO' : 'CANCELADA');
      if (typeof token !== 'string' || !token.trim() || token.length > 8192) return fallo('NO_AUTORIZADO');
      fase = 'fetch';
      const response = await esperarConCancelacion(fetchImpl(ruta, { method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ schemaVersion: 1, solicitudId: idSolicitud, mensaje, contexto }) }), controller.signal);
      if (actual !== secuencia) return fallo('CANCELADA');
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers?.get('content-type') ?? '')) return fallo('SERVIDOR');
      fase = 'respuesta';
      const body = await leerJsonAcotado(response, controller.signal);
      if (controller.signal.aborted) return fallo(vencido ? 'TIEMPO_AGOTADO' : 'CANCELADA');
      if (actual !== secuencia) return fallo('CANCELADA');
      if (!body) return fallo('SERVIDOR');
      if (!objetoExacto(body, ['ok', 'datos', 'error', 'solicitudId'])) return fallo('SERVIDOR');
      if (response.ok === true && body.ok === true && body.error === null && body.solicitudId === idSolicitud
        && validarResultado(body.datos)) {
        return { ok: true, datos: body.datos, error: null };
      }
      if (body.ok === false && body.datos === null && body.error && typeof body.error.codigo === 'string'
        && ESTADOS_ERROR[body.error.codigo] === response.status
        && (body.solicitudId === null || body.solicitudId === idSolicitud)) return fallo(body.error.codigo);
      return fallo('SERVIDOR');
    } catch {
      if (vencido) return fallo('TIEMPO_AGOTADO');
      if (actual !== secuencia || signal?.aborted || controller.signal.aborted) return fallo('CANCELADA');
      return fallo(fase === 'token' ? 'NO_AUTORIZADO' : 'RED');
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', cancelar);
      if (activa === controller) activa = null;
    }
  }, cancelarPendientes() { secuencia++; activa?.abort(); activa = null; } });
}
