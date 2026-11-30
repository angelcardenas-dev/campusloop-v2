import { obtenerClienteSupabase } from './supabase-cliente.js';
import { validarConfiguracionPublica } from './config-publica.js';
import { consultarDisponibilidadFotos, verificarMiFoto } from './operaciones-tb4.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EXTENSION = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });
const exito = datos => ({ ok: true, datos, error: null });
const fallo = codigo => ({ ok: false, datos: null, error: { codigo } });

// Una selección conserva su ruta durante los reintentos. Si la subida tuvo
// resultado incierto, se verifica el mismo objeto antes de volver a subirlo.
export function crearIntegracionFotografias({ obtenerIdentidad } = {}) {
  let propietario = null;
  const intentos = new WeakMap();

  async function identidad() {
    try {
      const actual = await obtenerIdentidad?.();
      return actual && UUID.test(actual.id || '') && UUID.test(actual.sesionId || '')
        ? { id: actual.id.toLowerCase(), sesionId: actual.sesionId.toLowerCase() } : null;
    } catch { return null; }
  }

  async function resolverContextoStorage({ signal } = {}) {
    if (signal?.aborted) return fallo('CANCELADA');
    const [actor, config] = await Promise.all([identidad(), Promise.resolve(validarConfiguracionPublica())]);
    if (!actor || !config.ok) return fallo(actor ? 'CONFIGURACION' : 'NO_AUTORIZADO');
    const disponibilidad = await consultarDisponibilidadFotos({ signal });
    const actual = await identidad();
    if (signal?.aborted) return fallo('CANCELADA');
    if (!actual || actual.id !== actor.id || actual.sesionId !== actor.sesionId) return fallo('NO_AUTORIZADO');
    if (!disponibilidad?.ok) return disponibilidad;
    if (disponibilidad.datos.habilitadas !== true) return fallo('FOTOS_DESHABILITADAS');
    propietario = actor;
    return exito({ proveedor: 'supabase', bucket: 'articulos', propietarioId: actor.id,
      origenStorage: config.datos.supabaseUrl });
  }

  async function subirFotografia(datos, { signal, contextoStorage, seleccion } = {}) {
    if (signal?.aborted) return fallo('CANCELADA');
    if (!seleccion || typeof seleccion !== 'object' || !datos
      || !datos.archivo || typeof datos.archivo.arrayBuffer !== 'function' || !EXTENSION[datos.formato]
      || !Number.isSafeInteger(datos.bytes) || datos.bytes < 1 || datos.bytes > 2 * 1024 * 1024
      || !Number.isSafeInteger(datos.ancho) || !Number.isSafeInteger(datos.alto)
      || !contextoStorage || contextoStorage.bucket !== 'articulos'
      || contextoStorage.proveedor !== 'supabase'
      || contextoStorage.propietarioId !== propietario?.id) return fallo('VALIDACION');

    const actor = await identidad();
    if (!actor || actor.id !== propietario.id || actor.sesionId !== propietario.sesionId
      || signal?.aborted) return fallo('NO_AUTORIZADO');

    // El controlador puede crear un token de captura distinto para el mismo
    // File al reintentar; la referencia de Storage se mantiene por archivo.
    const claveSeleccion = seleccion.archivo || seleccion.datos?.archivo || seleccion;
    let intento = intentos.get(claveSeleccion);
    if (!intento) {
      const uuid = globalThis.crypto?.randomUUID?.();
      if (!uuid) return fallo('SERVIDOR');
      intento = { ruta: `${actor.id}/${uuid}.${EXTENSION[datos.formato]}`, referencia: null,
        datos: { formato: datos.formato, bytes: datos.bytes, ancho: datos.ancho, alto: datos.alto } };
      intentos.set(claveSeleccion, intento);
    }
    if (intento.referencia) return exito({ referencia: intento.referencia });
    if (Object.keys(intento.datos).some(k => intento.datos[k] !== datos[k])) return fallo('CONFLICTO');

    try {
      // Una verificación previa permite recuperar una subida que terminó en
      // Storage aunque la respuesta de red se perdiera.
      let evidencia = await verificarMiFoto({ ruta: intento.ruta, actorEsperado: actor.id }, { signal });
      if (!evidencia?.ok && evidencia?.error?.codigo === 'NO_ENCONTRADO') {
        const sdk = await obtenerClienteSupabase();
        const vigente = await identidad();
        if (!sdk?.ok || !vigente || vigente.id !== actor.id || vigente.sesionId !== actor.sesionId
          || signal?.aborted) return fallo('NO_AUTORIZADO');
        const subida = await sdk.datos.storage.from('articulos').upload(intento.ruta, datos.archivo,
          { upsert: false, contentType: datos.formato });
        // A conflict can mean the previous upload succeeded but its response
        // was lost; verify the same immutable route below.
        if (subida.error && subida.error.statusCode !== '409'
          && subida.error.error !== 'Duplicate' && subida.error.message !== 'The resource already exists') {
          evidencia = await verificarMiFoto({ ruta: intento.ruta, actorEsperado: actor.id }, { signal });
          if (!evidencia?.ok) return fallo(evidencia?.error?.codigo || 'SERVIDOR');
        } else {
          evidencia = await verificarMiFoto({ ruta: intento.ruta, actorEsperado: actor.id }, { signal });
        }
      }
      const despues = await identidad();
      if (signal?.aborted) return fallo('CANCELADA');
      if (!despues || despues.id !== actor.id || despues.sesionId !== actor.sesionId) return fallo('NO_AUTORIZADO');
      const referencia = evidencia?.datos;
      if (!evidencia?.ok || referencia?.proveedor !== 'supabase' || referencia.bucket !== 'articulos'
        || referencia.ruta !== intento.ruta || referencia.formato !== datos.formato
        || referencia.bytes !== datos.bytes || referencia.ancho !== datos.ancho || referencia.alto !== datos.alto) {
        return fallo(evidencia?.error?.codigo || 'SERVIDOR');
      }
      intento.referencia = Object.freeze({ ...referencia });
      return exito({ referencia: intento.referencia });
    } catch { return fallo(signal?.aborted ? 'CANCELADA' : 'SERVIDOR'); }
  }

  return Object.freeze({ resolverContextoStorage, subirFotografia });
}
