import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { obtenerClienteSupabase } from './supabase-cliente.js';
import { consultarCategorias, consultarCampus } from './directorios.js';
import { consultarMiPerfil } from './perfiles.js';
import { consultarEstadoVendedor, crearMiArticulo } from './operaciones-tb4.js';
import { crearIntegracionFotografias } from './fotografias-storage.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let propietarioIntencion = null;
let claveIntencion = null;
let sesionPublicacion = null;

async function identidad() {
  const r = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  return r?.ok && UUID.test(r.datos?.id || '') && UUID.test(r.datos?.sesionId || '') ? r.datos : null;
}

async function catalogos() {
  const [categorias, perfil, cliente] = await Promise.all([consultarCategorias(), consultarMiPerfil(), obtenerClienteSupabase()]);
  if (!categorias?.ok || !perfil?.ok || !perfil.datos.campusId || !cliente?.ok) return null;
  const campusActual = await cliente.datos.from('campus').select('universidad_id').eq('id', perfil.datos.campusId).maybeSingle();
  if (campusActual.error || !UUID.test(campusActual.data?.universidad_id || '')) return null;
  const campus = await consultarCampus(campusActual.data.universidad_id);
  return campus?.ok ? {
    categorias: categorias.datos.map(item => ({ id: item.id, etiqueta: item.nombre })),
    campus: campus.datos.map(item => ({ id: item.id,
      etiqueta: [item.nombre, item.distrito, item.ciudad].filter(Boolean).join(' · ') })),
    campusId: perfil.datos.campusId,
  } : null;
}

const integracionFotografias = crearIntegracionFotografias({ obtenerIdentidad: identidad });

function observarCambioIdentidad(callback) {
  let activo = true;
  let observada = null;
  void identidad().then(actual => { if (activo) observada = actual; });
  const desuscribir = escucharCambiosAuth(() => {
    queueMicrotask(async () => {
      const actual = await identidad();
      if (!activo || (observada?.id === actual?.id && observada?.sesionId === actual?.sesionId)) return;
      if (!observada && !actual) return;
      observada = actual;
      sesionPublicacion = null;
      callback();
    });
  });
  return () => { activo = false; desuscribir?.(); };
}

async function resolverContextoStorage(opciones) {
  const antes = await identidad();
  if (!antes) return { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
  let resultado;
  try { resultado = await integracionFotografias.resolverContextoStorage(opciones); }
  catch (error) { resultado = { ok: false, datos: null, error: { codigo: opciones?.signal?.aborted
    ? 'CANCELADA' : error?.name === 'TimeoutError' ? 'TIEMPO' : 'RED' } }; }
  const despues = await identidad();
  if (!despues || antes.id !== despues.id || antes.sesionId !== despues.sesionId) {
    sesionPublicacion = null;
    return { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
  }
  if (!resultado?.ok) {
    sesionPublicacion = null;
    return resultado?.error?.codigo ? resultado
      : { ok: false, datos: null, error: { codigo: 'RESPUESTA_INVALIDA' } };
  }
  sesionPublicacion = despues;
  return resultado;
}

async function prepararPublicacion(entrada, { signal, fotografia, seleccionFotografia } = {}) {
  if (signal?.aborted || !fotografia || !seleccionFotografia) {
    return { ok: false, datos: null, error: { codigo: 'VALIDACION' } };
  }
  const subida = await fotografia.preparar({ signal, seleccion: seleccionFotografia });
  if (!subida?.ok || !subida.datos) {
    const codigo = subida?.error?.codigo || subida?.codigo;
    const etapaError = ['NO_ENCONTRADO', 'SERVIDOR', 'RED', 'LIMITE'].includes(codigo)
      ? 'ERROR_VERIFICACION' : 'ERROR_SUBIDA';
    return { ok: false, datos: null, error: codigo ? { codigo } : null, etapaError };
  }
  const fotoEsperada = subida.datos;
  if (!fotoEsperada || typeof fotoEsperada !== 'object'
    || !['ancho', 'alto', 'bucket', 'bytes', 'formato', 'proveedor', 'ruta'].every(k => Object.hasOwn(fotoEsperada, k))) {
    return { ok: false, datos: null, error: null, etapaError: 'ERROR_ADAPTACION' };
  }
  const foto = fotoEsperada;
  return { ok: true, error: null, seleccionFotografia, datos: {
    titulo: entrada.titulo, descripcion: entrada.descripcion, categoriaId: entrada.categoriaId,
    condicion: entrada.condicion, precioCentimos: entrada.precioCentimos, moneda: 'PEN',
    campusId: entrada.campusId, imagen: foto,
  } };
}

function leerBorradorAgente(ventana, actor) {
  const clave = 'campusloop.agente.borrador-publicacion.v1';
  try {
    const valor = JSON.parse(ventana.sessionStorage.getItem(clave) || 'null');
    const b = valor?.borrador;
    const valido = valor && Object.keys(valor).sort().join(',') === 'actor,borrador,sesion,vence,version'
      && valor.version === 1 && valor.actor === actor.id && valor.sesion === actor.sesionId
      && Number.isSafeInteger(valor.vence) && valor.vence > Date.now()
      && b && Object.keys(b).sort().join(',') === 'campusId,campusNombre,categoriaId,categoriaNombre,condicion,descripcion,precioCentimos,titulo'
      && typeof b.titulo === 'string' && !!b.titulo.trim() && Array.from(b.titulo).length <= 100
      && typeof b.descripcion === 'string' && !!b.descripcion.trim() && Array.from(b.descripcion).length <= 1000
      && UUID.test(b.categoriaId) && UUID.test(b.campusId)
      && typeof b.categoriaNombre === 'string' && !!b.categoriaNombre.trim() && Array.from(b.categoriaNombre).length <= 150
      && typeof b.campusNombre === 'string' && !!b.campusNombre.trim() && Array.from(b.campusNombre).length <= 150
      && Number.isSafeInteger(b.precioCentimos) && b.precioCentimos > 0
      && ['nuevo', 'como_nuevo', 'buen_estado', 'usado'].includes(b.condicion);
    if (!valido) { ventana.sessionStorage.removeItem(clave); return null; }
    return b;
  } catch { return null; }
}

let controladorPagina = null;
async function iniciar(vigente = () => true) {
  const crear = globalThis.CampusLoopPublicaciones?.crearControladorPublicaciones;
  if (!crear) return;
  const opcionesCatalogo = await catalogos();
  if (!vigente()) return;
  const controlador = crear({
    documento: document, opcionesCatalogo: opcionesCatalogo || { categorias: [], campus: [] }, verificarVendedor: consultarEstadoVendedor,
    resolverContextoStorage, prepararPublicacion,
    servicios: { crearPublicacion: async (dto, { signal } = {}) => {
      const actor = await identidad();
      if (!actor || !sesionPublicacion || actor.id !== sesionPublicacion.id
        || actor.sesionId !== sesionPublicacion.sesionId
        || actor.id !== dto.imagen?.ruta?.split('/')?.[0]) {
        return { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
      }
      const identidadIntencion = `${actor.id}:${actor.sesionId}`;
      if (propietarioIntencion !== identidadIntencion || !claveIntencion) {
        propietarioIntencion = identidadIntencion;
        claveIntencion = globalThis.crypto?.randomUUID?.() || null;
      }
      if (!claveIntencion) return { ok: false, datos: null, error: { codigo: 'SERVIDOR' } };
      const resultado = await crearMiArticulo({ ...dto, claveIdempotencia: claveIntencion }, { actorEsperado: actor.id });
      return resultado;
    }, publicacionConfirmada: articuloId => {
      guardarConfirmacion(articuloId);
      claveIntencion = null; propietarioIntencion = null; sesionPublicacion = null;
    },
    publicacionFallidaDefinitivamente: () => { claveIntencion = null; propietarioIntencion = null; } },
    serviciosImagenes: { subirFotografia: integracionFotografias.subirFotografia },
    observarCambioIdentidad,
  });
  controladorPagina = controlador;
  window.CampusLoopPublicarBorrador = {
    capturar: () => ['input-titulo', 'input-descripcion', 'input-categoria', 'input-condicion', 'input-precio', 'input-campus']
      .map(id => document.getElementById(id)?.value ?? ''),
    aplicar: (borrador, valoresEsperados) => controladorPagina === controlador
      && controlador.aplicarBorradorValidado(borrador, { confirmado: true, valoresEsperados }) === true,
  };
  const selectCampus = document.getElementById('input-campus');
  const actual = await identidad();
  if (!vigente()) return;
  const borrador = actual ? leerBorradorAgente(window, actual) : null;
  let borradorAplicado = false;
  if (borrador && typeof controlador?.aplicarBorradorValidado === 'function') {
    const valores = window.CampusLoopPublicarBorrador.capturar();
    const formularioOcupado = valores.slice(0, 5).some(valor => valor.trim());
    borradorAplicado = !formularioOcupado && controlador.aplicarBorradorValidado(borrador,
      { confirmado: true, valoresEsperados: valores }) === true;
    if (borradorAplicado) window.sessionStorage.removeItem('campusloop.agente.borrador-publicacion.v1');
    else {
      const estado = document.getElementById('mensaje-formulario') || document.getElementById('estado-publicacion');
      if (estado) estado.textContent = 'No sustituí los datos que ya estaban en el formulario. El borrador del agente sigue guardado en esta pestaña.';
    }
  }
  if (!borradorAplicado && opcionesCatalogo && selectCampus
    && opcionesCatalogo.campus.some(c => c.id === opcionesCatalogo.campusId)) {
    selectCampus.value = opcionesCatalogo.campusId;
  }
  const cambioCampus = async () => {
    const estado = document.getElementById('estado-catalogos');
    if (estado) estado.textContent = 'El campus debe coincidir con el perfil del vendedor.';
  };
  selectCampus?.addEventListener('change', cambioCampus);
  if (opcionesCatalogo) document.getElementById('estado-catalogos')?.replaceChildren(document.createTextNode('Categorías y campus cargados desde el servicio.'));
}

const zonaPublicar = document.querySelector('.publish-layout');
const panelConfirmacion = document.getElementById('publicar-confirmacion');
const nuevaPublicacion = document.getElementById('publicar-otro-articulo');
const CLAVE_CONFIRMACION = 'campusloop.publicacion.confirmada.v1';
let confirmacionLocal = null;
function leerConfirmacion() {
  try { const guardada = window.sessionStorage.getItem(CLAVE_CONFIRMACION); return guardada ? JSON.parse(guardada) : confirmacionLocal; }
  catch { return confirmacionLocal; }
}
function guardarConfirmacion(articuloId) {
  if (!UUID.test(articuloId || '') || !sesionAcceso) return;
  confirmacionLocal = { sesion: sesionAcceso, articuloId };
  try { window.sessionStorage.setItem(CLAVE_CONFIRMACION, JSON.stringify(confirmacionLocal)); } catch { /* sigue protegida en esta página */ }
  zonaPublicar.hidden = true;
  panelConfirmacion.hidden = false;
}
function limpiarConfirmacion() {
  confirmacionLocal = null;
  try { window.sessionStorage.removeItem(CLAVE_CONFIRMACION); } catch { /* almacenamiento no disponible */ }
  panelConfirmacion.hidden = true;
}
const avisoAcceso = document.getElementById('publicar-acceso');
const reintentarAcceso = document.getElementById('publicar-acceso-reintentar');
let turnoAcceso = 0, sesionAcceso = '', paginaActiva = true;
async function comprobarAcceso() {
  const turno = ++turnoAcceso;
  const vigente = () => paginaActiva && turno === turnoAcceso;
  zonaPublicar.hidden = true;
  reintentarAcceso.hidden = true;
  if (panelConfirmacion.hidden) avisoAcceso.textContent = 'Comprobando tu perfil vendedor…';
  try {
    const actor = await identidad();
    const estado = actor ? await consultarEstadoVendedor() : null;
    const posterior = await identidad();
    if (!vigente()) return;
    if (!actor || actor.id !== posterior?.id || actor.sesionId !== posterior?.sesionId) throw new Error('SESION');
    if (!estado?.ok) throw new Error('VENDEDOR');
    const clave = actor.id + ':' + actor.sesionId;
    if (sesionAcceso && sesionAcceso !== clave) { controladorPagina?.desmontar?.(); controladorPagina = null; sesionAcceso = ''; limpiarConfirmacion(); }
    const confirmacion = leerConfirmacion();
    if (confirmacion && confirmacion.sesion !== clave) limpiarConfirmacion();
    if (estado.datos?.estado === 'NO_SOLICITADO') { window.location.replace('/pages/vendedor/activar-vendedor.html'); return; }
    if (estado.datos?.estado !== 'APROBADO') {
      panelConfirmacion.hidden = true;
      avisoAcceso.textContent = estado.datos?.estado === 'PENDIENTE'
        ? 'Tu solicitud está pendiente de revisión. El proceso puede tardar hasta 48 horas.'
        : 'Tu solicitud no está aprobada. Revisa su estado en Activar perfil vendedor.';
      reintentarAcceso.hidden = false; return;
    }
    sesionAcceso = clave;
    if (confirmacion?.sesion === clave && UUID.test(confirmacion.articuloId || '')) {
      avisoAcceso.textContent = ''; zonaPublicar.hidden = true; panelConfirmacion.hidden = false; return;
    }
    if (!controladorPagina) await iniciar(vigente);
    if (!vigente()) return;
    sesionAcceso = clave; avisoAcceso.textContent = ''; zonaPublicar.hidden = false;
  } catch { if (vigente()) { zonaPublicar.hidden = true; panelConfirmacion.hidden = true;
    avisoAcceso.textContent = 'No pudimos comprobar tu perfil vendedor. Reintenta.'; reintentarAcceso.hidden = false; } }
}
reintentarAcceso.addEventListener('click', comprobarAcceso);
nuevaPublicacion?.addEventListener('click', () => { limpiarConfirmacion(); window.location.reload(); });
const detenerAcceso = escucharCambiosAuth(notificacion => {
  if (notificacion?.evento === 'SIGNED_OUT') limpiarConfirmacion();
  zonaPublicar.hidden = true; turnoAcceso++;
  setTimeout(() => { if (paginaActiva) void comprobarAcceso(); }, 0);
});
window.addEventListener('pagehide', () => { paginaActiva = false; turnoAcceso++; detenerAcceso?.();
  delete window.CampusLoopPublicarBorrador; controladorPagina?.desmontar?.(); });
window.addEventListener('pageshow', evento => { if (evento.persisted) window.location.reload(); });
void comprobarAcceso();
