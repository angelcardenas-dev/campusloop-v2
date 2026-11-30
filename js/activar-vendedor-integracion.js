import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { consultarMiPerfil } from './perfiles.js';
import { CONFIGURACION_PUBLICA } from './config-publica.js';
import { claveSolicitud, eliminarClaveSolicitud } from './demo-solicitudes.js';
import { consultarNormasVendedor, consultarEstadoVendedor, enviarSolicitudVendedor } from './operaciones-tb4.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function actorActual() {
  const r = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  return r?.ok && UUID.test(r.datos?.id || '') && UUID.test(r.datos?.sesionId || '')
    ? { id: r.datos.id.toLowerCase(), sesionId: r.datos.sesionId.toLowerCase() } : null;
}

const mismaSesion = (a, b) => a?.id === b?.id && a?.sesionId === b?.sesionId;

function observarCambioSesion(callback) {
  let activo = true;
  let observada = null;
  let cola = Promise.resolve();
  let generacionAuth = 0;
  void actorActual().then(actual => { if (activo && generacionAuth === 0) observada = actual; });
  let detener = null;
  try {
    detener = escucharCambiosAuth(() => {
      const generacion = ++generacionAuth;
      cola = cola.then(async () => {
        if (!activo || generacion !== generacionAuth) return;
        const actual = await actorActual();
        if (!activo || generacion !== generacionAuth || mismaSesion(observada, actual)) return;
        observada = actual;
        callback();
      }).catch(() => {});
    });
  } catch { detener = null; }
  return () => { activo = false; detener?.(); };
}

async function iniciar() {
  const crear = globalThis.CampusLoopVendedor?.crearControladorVendedor;
  if (typeof crear !== 'function') return;
  const estadoNormas = document.getElementById('estado-normas-vendedor');
  const contenidoNormas = document.getElementById('contenido-normas-vendedor');
  const normas = await consultarNormasVendedor();
  const version = normas?.ok && typeof normas.datos?.version === 'string' ? normas.datos.version : null;
  if (version && typeof normas.datos.contenido === 'string') {
    if (contenidoNormas) contenidoNormas.textContent = normas.datos.contenido;
    if (estadoNormas) estadoNormas.textContent = `Normas vigentes · versión ${version}`;
  } else if (estadoNormas) estadoNormas.textContent = 'No se pudieron cargar las normas vigentes.';
  const controlador = crear({ documento: document, servicios: {
    consultarEstado: consultarEstadoVendedor,
    solicitarActivacion: async ({ signal } = {}) => {
      if (signal?.aborted) return { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
      const actorEsperado = await actorActual();
      if (!actorEsperado || !version || document.getElementById('terminos')?.checked !== true) {
        return { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
      }
      const perfil = await consultarMiPerfil();
      const identidadPosterior = await actorActual();
      if (!mismaSesion(actorEsperado, identidadPosterior)) {
        return { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
      }
      if (!perfil?.ok || perfil.datos?.id !== actorEsperado.id) {
        return { ok: false, datos: null, error: { codigo: 'SERVIDOR' } };
      }
      if (!perfil.datos.completo) {
        return { ok: false, datos: null, error: { codigo: 'PERFIL_INCOMPLETO' } };
      }
      const identidadClave = `${actorEsperado.id}:${actorEsperado.sesionId}`;
      if (claveIdempotencia.identidad !== identidadClave || !claveIdempotencia.valor) {
        claveIdempotencia.identidad = identidadClave;
        claveIdempotencia.valor = (CONFIGURACION_PUBLICA.demoAcademica && claveSolicitud(actorEsperado.id))
          || globalThis.crypto?.randomUUID?.() || null;
      }
      if (!claveIdempotencia.valor) return { ok: false, datos: null, error: { codigo: 'SERVIDOR' } };
      const resultado = await enviarSolicitudVendedor({
        claveIdempotencia: claveIdempotencia.valor,
        tieneExperiencia: document.getElementById('experiencia-vendedor')?.checked === true,
        aceptaNormas: document.getElementById('terminos')?.checked === true,
        normasVersion: version,
      }, { actorEsperado: actorEsperado.id });
      const vigente = await actorActual();
      if (!mismaSesion(actorEsperado, vigente)) return { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
      if (resultado?.ok && resultado.error === null && resultado.datos?.estado === 'pendiente') {
        if (CONFIGURACION_PUBLICA.demoAcademica && typeof resultado.datos.id === 'string' && UUID.test(resultado.datos.id)) {
          // La solicitud y su estado viven en Supabase. Solo se descarta la
          // clave local ya confirmada; no se replica el expediente del servidor.
          eliminarClaveSolicitud(actorEsperado.id);
        }
        claveIdempotencia.identidad = identidadClave; claveIdempotencia.valor = null;
      }
      if (signal?.aborted) return { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
      return resultado?.ok && typeof resultado.datos?.estado === 'string'
        ? { ok: true, datos: { estado: resultado.datos.estado.toUpperCase() }, error: null } : resultado;
    },
  }, observarCambioIdentidad: observarCambioSesion });
  let temporizadorEstado = null;
  const refrescarEstadoCompartido = () => {
    if (document.visibilityState === 'hidden' || !controlador?.consultar) return;
    const estadoActual = document.getElementById('estado-vendedor')?.dataset.estado;
    if (estadoActual === 'PENDIENTE') void controlador.consultar();
  };
  const iniciarActualizacion = () => {
    if (temporizadorEstado !== null) return;
    temporizadorEstado = window.setInterval(refrescarEstadoCompartido, 10000);
  };
  const pausarActualizacion = () => {
    if (temporizadorEstado === null) return;
    window.clearInterval(temporizadorEstado);
    temporizadorEstado = null;
  };
  iniciarActualizacion();
  window.addEventListener('pagehide', pausarActualizacion);
  window.addEventListener('pageshow', () => {
    iniciarActualizacion();
    refrescarEstadoCompartido();
  });
}

const claveIdempotencia = { identidad: null, valor: null };

void iniciar();
