import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { consultarInterlocutor, consultarMisConversaciones, consultarMensajes, enviarMiMensaje,
  consultarMisMensajesNoLeidos, marcarMisMensajesLeidos } from './mensajeria.js';
import { suscribirMensajes, suscribirInteracciones } from './mensajeria-tiempo-real.js';
import {
  acordarEntregaMiReserva, calificarMiIntercambio, consultarMisEvaluaciones,
  consultarMisReservas, crearMiReserva, gestionarMiReserva,
} from './reservas.js';
import { consultarArticuloPorId } from './articulos.js';
import { consultarCampusPorId, consultarLugaresPublicos } from './directorios.js';
import { resolverFotoPrivada } from './operaciones-tb4.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ESTADOS_RESERVA = Object.freeze({
  pendiente: 'Pendiente de respuesta', confirmada: 'Confirmada',
  completada: 'Intercambio completado', cancelada: 'Cancelada',
});
const CONDICIONES = Object.freeze({ nuevo: 'Nuevo', como_nuevo: 'Como nuevo', buen_estado: 'Buen estado', usado: 'Usado' });
const MOTIVOS_CIERRE = Object.freeze({ rechazada: 'La solicitud fue rechazada.', cancelada: 'La operación fue cancelada.', expirada: 'La solicitud venció.' });
const FECHA = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Lima' });
const FECHA_ENTREGA = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeZone: 'America/Lima' });
const HORA_ENTREGA = new Intl.DateTimeFormat('es-PE', { timeStyle: 'short', timeZone: 'America/Lima' });
const el = id => document.getElementById(id);
const esId = value => typeof value === 'string' && UUID.test(value);
const texto = value => typeof value === 'string' ? value : '';
const clavePareja = item => `${item.articuloId}:${item.compradorId}:${item.vendedorId}`;
const reservaVigente = item => ['pendiente', 'confirmada'].includes(item.estado);
const nombreEstado = item => !item ? 'Consulta' : ({
  pendiente: 'Reserva', confirmada: 'Confirmada', completada: 'Completada', cancelada: 'Cancelada',
})[item.estado] || 'Consulta';
const claseEstado = item => !item ? 'consulta' : item.estado === 'cancelada'
  ? item.motivoCierre || 'cancelada' : item.estado;
function masReciente(...fechas) {
  return fechas.filter(Boolean).reduce((actual, fecha) =>
    !actual || Date.parse(fecha) > Date.parse(actual) ? fecha : actual, null);
}
function iniciales(nombre) {
  return nombre.trim().split(/\s+/u).filter(Boolean).slice(0, 2).map(parte => parte[0].toLocaleUpperCase('es')).join('') || '?';
}

function fechaVisible(value) {
  if (typeof value !== 'string') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : FECHA.format(date);
}

function resultadoError(resultado, fallback) {
  const mensaje = resultado?.error?.mensaje;
  return typeof mensaje === 'string' && mensaje.length <= 180 ? mensaje : fallback;
}

async function enLotes(items, tamano, tarea) {
  let siguiente = 0;
  const workers = Array.from({ length: Math.min(tamano, items.length) }, async () => {
    while (siguiente < items.length) {
      const indice = siguiente++;
      await tarea(items[indice]);
    }
  });
  await Promise.all(workers);
}

if (typeof document !== 'undefined' && document.body?.classList.contains('reservation-page')) {
  const pagina = document.body;
  const estado = {
    cerrada: false, identidad: null, identidadInicializada: false, generacion: 0, comprobacion: 0, cargarTurno: 0,
    controladorListas: null, conversaciones: [], cursorConversaciones: null, hayMasConversaciones: false,
    reservas: [], reservasDisponibles: false, conversacionesDisponibles: false, evaluaciones: null, evaluacionesDisponibles: false,
    articulos: new Map(), erroresArticulos: new Map(), perfiles: new Map(), vistasPrevias: new Map(), actividadMensajes: new Map(), lugares: new Map(), enviosPorConversacion: new Map(), tarjetas: new Map(),
    noLeidos: new Map(), temporizadorNoLeidos: null,
    conversacionId: null, reservaId: null, mensajes: [], cursorAnterior: null, hayMasMensajes: false,
    controladorChat: null, suscripcion: null, suscripcionInteracciones: null,
    suscripcionInteraccionesPendiente: null,
    reconciliacionTurno: 0, reconciliacionOcupada: false, reconciliacionPendiente: false,
    controladorReconciliacion: null,
    chatTurno: 0, detalleTurno: 0, controladorDetalle: null,
    envioPendiente: null, accionOcupada: false, cancelarAuth: null,
  };
  const urlInicial = new URL(location.href);
  const conversacionInicial = urlInicial.searchParams.get('conversacionId')?.toLowerCase() || null;
  const reservaInicial = urlInicial.searchParams.get('reservaId')?.toLowerCase() || null;

  function crear(tag, className, contenido) {
    const nodo = document.createElement(tag);
    if (className) nodo.className = className;
    if (contenido !== undefined) nodo.textContent = contenido;
    return nodo;
  }

  function fechaCampoLima(value) {
    if (!value) return '';
    const fecha = new Date(value);
    if (Number.isNaN(fecha.getTime())) return '';
    const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      hourCycle: 'h23' }).formatToParts(fecha);
    const campo = tipo => partes.find(parte => parte.type === tipo)?.value || '';
    return `${campo('year')}-${campo('month')}-${campo('day')}T${campo('hour')}:${campo('minute')}`;
  }

  function setModo(modo, { push = true, replace = false, conversacionId = estado.conversacionId, reservaId = estado.reservaId } = {}) {
    const anterior = pagina.dataset.reservationView;
    pagina.dataset.reservationView = modo;
    el('chat-back').hidden = modo !== 'chat';
    el('detail-back').hidden = modo !== 'detalle';
    const url = new URL(location.href);
    if (conversacionId) url.searchParams.set('conversacionId', conversacionId);
    else url.searchParams.delete('conversacionId');
    if (reservaId) url.searchParams.set('reservaId', reservaId);
    else url.searchParams.delete('reservaId');
    const data = { campusloopReservas: true, pushed: push && !replace, modo, anterior,
      conversacionId: conversacionId || null, reservaId: reservaId || null };
    if (replace) history.replaceState(data, '', url);
    else if (push) history.pushState(data, '', url);
    if (modo === 'chat') requestAnimationFrame(() => el('reservation-conversation').focus());
    if (modo === 'detalle') requestAnimationFrame(() => el('reservation-detail-title').focus());
    if (modo === 'list') requestAnimationFrame(() => el('reservation-list-title').focus());
  }

  function claveIdentidad(identidad) { return identidad ? `${identidad.id}:${identidad.sesionId}` : ''; }

  async function leerIdentidad() {
    try {
      const resultado = await obtenerUsuarioActual({ verificarSesionMemoria: true });
      const id = resultado?.ok ? resultado.datos?.id : null;
      const sesionId = resultado?.ok ? resultado.datos?.sesionId : null;
      if (!esId(id) || !esId(sesionId)) return null;
      return { id: id.toLowerCase(), sesionId: sesionId.toLowerCase(), key: `${id.toLowerCase()}:${sesionId.toLowerCase()}` };
    } catch { return null; }
  }

  function invalidaOperaciones() {
    estado.controladorListas?.abort(); estado.controladorListas = null;
    estado.controladorChat?.abort(); estado.controladorChat = null;
    estado.controladorDetalle?.abort(); estado.controladorDetalle = null;
    estado.suscripcion?.desmontar?.(); estado.suscripcion = null;
    estado.suscripcionInteracciones?.desmontar?.(); estado.suscripcionInteracciones = null;
    estado.suscripcionInteraccionesPendiente = null;
    estado.controladorReconciliacion?.abort(); estado.controladorReconciliacion = null;
    estado.reconciliacionTurno++; estado.reconciliacionPendiente = false;
    estado.reconciliacionOcupada = false;
    estado.chatTurno++; estado.detalleTurno++; estado.cargarTurno++;
    estado.envioPendiente = null; estado.accionOcupada = false;
  }

  function limpiarPrivado() {
    estado.turnoNoLeidos = (estado.turnoNoLeidos || 0) + 1;
    if (estado.temporizadorNoLeidos !== null) {
      clearInterval(estado.temporizadorNoLeidos);
      estado.temporizadorNoLeidos = null;
    }
    estado.conversaciones = []; estado.cursorConversaciones = null; estado.hayMasConversaciones = false;
    estado.reservas = []; estado.reservasDisponibles = false; estado.conversacionesDisponibles = false;
    estado.evaluaciones = null; estado.evaluacionesDisponibles = false;
    estado.articulos.clear(); estado.erroresArticulos.clear(); estado.perfiles.clear(); estado.vistasPrevias.clear(); estado.actividadMensajes.clear(); estado.lugares.clear(); estado.enviosPorConversacion.clear(); estado.tarjetas.clear();
    estado.noLeidos.clear();
    estado.conversacionId = null; estado.reservaId = null; estado.mensajes = [];
    el('conversation-list').replaceChildren(); el('message-list').replaceChildren();
    el('conversation-list-status').textContent = '';
    el('chat-content').hidden = true; el('chat-empty').hidden = false;
    el('reservation-detail-content').hidden = true; el('reservation-detail-empty').hidden = false;
    el('reservation-layout').hidden = true;
  }

  async function comprobarIdentidadActual(capturada = estado.identidad) {
    if (!capturada || estado.cerrada || capturada.key !== estado.identidad?.key) return false;
    const actual = await leerIdentidad();
    if (estado.cerrada || capturada.key !== estado.identidad?.key) return false;
    if (actual?.key !== capturada.key) {
      await aplicarIdentidad(actual);
      return false;
    }
    return true;
  }

  async function aplicarIdentidad(nueva, forzar = false) {
    if (estado.cerrada) return;
    const revision = ++estado.comprobacion;
    const identidad = nueva === undefined ? await leerIdentidad() : nueva;
    if (estado.cerrada || revision !== estado.comprobacion) return;
    if (!forzar && estado.identidadInicializada && claveIdentidad(identidad) === claveIdentidad(estado.identidad)) return;
    estado.identidadInicializada = true;
    estado.identidad = identidad;
    estado.generacion++;
    invalidaOperaciones(); limpiarPrivado();
    el('reservation-error').hidden = true;
    el('reservation-retry').hidden = true;
    el('reservation-login').hidden = Boolean(identidad);
    if (!identidad) {
      el('reservation-status').textContent = 'Inicia sesión con una cuenta registrada para consultar tus conversaciones y reservas.';
      el('reservation-login').hidden = false;
      return;
    }
    el('reservation-status').textContent = 'Cargando tus conversaciones y reservas…';
    el('reservation-empty-confirmed').hidden = true;
    el('reservation-layout').hidden = true;
    await cargarListas();
    if (vigente(identidad) && estado.temporizadorNoLeidos === null) {
      estado.temporizadorNoLeidos = window.setInterval(() => void cargarNoLeidos(identidad), 15000);
    }
  }

  function vigente(capturada, turno = null) {
    return !estado.cerrada && capturada && estado.identidad?.key === capturada.key
      && (turno === null || turno === estado.generacion);
  }

  function mostrarErrorGlobal(mensaje) {
    el('reservation-error').textContent = mensaje;
    el('reservation-error').hidden = false;
    el('reservation-retry').hidden = false;
  }

  async function cargarMetadatos(capturada, conversaciones, reservas, signal) {
    const articulosIds = [...new Set([...conversaciones.map(item => item.articuloId), ...reservas.map(item => item.articuloId)])]
      .filter(esId).filter(id => !estado.articulos.has(id));
    const interlocutores = [...conversaciones, ...reservas.filter(item => esId(item.conversacionId))
      .map(item => ({ ...item, id: item.conversacionId }))].filter(item => {
      const otro = item.compradorId === capturada.id ? item.vendedorId : item.compradorId;
      return esId(otro) && !estado.perfiles.has(otro);
    });
    await Promise.all([
      enLotes(articulosIds, 4, async id => {
        if (!vigente(capturada)) return;
        try {
          const respuesta = await consultarArticuloPorId(id, { signal });
          if (vigente(capturada)) {
            estado.articulos.set(id, respuesta?.ok ? respuesta.datos : null);
            if (!respuesta?.ok) estado.erroresArticulos.set(id, respuesta?.error?.codigo || 'SERVIDOR');
            else estado.erroresArticulos.delete(id);
          }
        } catch { if (vigente(capturada)) { estado.articulos.set(id, null); estado.erroresArticulos.set(id, 'RED'); } }
      }),
      enLotes(interlocutores, 3, async conversacion => {
        if (!vigente(capturada)) return;
        const id = conversacion.compradorId === capturada.id ? conversacion.vendedorId : conversacion.compradorId;
        try {
          const respuesta = await consultarInterlocutor(conversacion.id, { actorEsperado: capturada.id });
          if (vigente(capturada)) estado.perfiles.set(id, respuesta?.ok ? respuesta.datos : null);
        } catch { if (vigente(capturada)) estado.perfiles.set(id, null); }
      }),
      enLotes(conversaciones.filter(item => !estado.vistasPrevias.has(item.id)), 4, async conversacion => {
        if (!vigente(capturada)) return;
        try {
          const respuesta = await consultarMensajes(conversacion.id, { limite: 1, signal });
          if (vigente(capturada)) {
            const mensajes = respuesta?.ok ? loteMensajesValidado(respuesta.datos, conversacion) : null;
            if (mensajes) {
              estado.vistasPrevias.set(conversacion.id, mensajes.at(-1)?.texto || '');
              if (mensajes.length) estado.actividadMensajes.set(conversacion.id, mensajes.at(-1).creadoEn);
              if (resolverEnvioPendienteConfirmado(conversacion.id, mensajes)
                && estado.conversacionId === conversacion.id) pintarMensajes(true);
            } else estado.vistasPrevias.set(conversacion.id, null);
          }
        } catch { if (vigente(capturada)) estado.vistasPrevias.set(conversacion.id, null); }
      }),
    ]);
  }

  async function reconciliarInteracciones() {
    const capturada = estado.identidad;
    if (!capturada || !vigente(capturada)) return;
    if (estado.accionOcupada || estado.reconciliacionOcupada) {
      estado.reconciliacionPendiente = true; return;
    }
    estado.reconciliacionPendiente = false;
    estado.reconciliacionOcupada = true;
    const turno = ++estado.reconciliacionTurno;
    const controlador = new AbortController(); estado.controladorReconciliacion = controlador;
    try {
      const [conversaciones, reservas, evaluaciones] = await Promise.all([
        consultarMisConversaciones({ limite: 20, signal: controlador.signal }),
        consultarMisReservas({ signal: controlador.signal }),
        consultarMisEvaluaciones({ limite: 50 }),
      ]);
      if (!vigente(capturada) || turno !== estado.reconciliacionTurno || controlador.signal.aborted
        || !await comprobarIdentidadActual(capturada)) return;
      if (!conversaciones?.ok || !reservas?.ok) {
        el('reservation-status').textContent = 'No pudimos actualizar las interacciones. Se reintentará.';
        return;
      }
      const conocidos = new Set(conversaciones.datos.map(item => item.id));
      const lista = [...conversaciones.datos, ...estado.conversaciones.filter(item => !conocidos.has(item.id))];
      const cambiaronConversaciones = JSON.stringify(lista) !== JSON.stringify(estado.conversaciones);
      const cambiaronReservas = JSON.stringify(reservas.datos) !== JSON.stringify(estado.reservas);
      const cambiaronEvaluaciones = evaluaciones?.ok &&
        JSON.stringify(evaluaciones.datos) !== JSON.stringify(estado.evaluaciones);
      if (!cambiaronConversaciones && !cambiaronReservas && !cambiaronEvaluaciones) return;
      const anteriores = new Set(estado.conversaciones.map(item => item.id));
      estado.conversaciones = lista; estado.reservas = reservas.datos;
      estado.conversacionesDisponibles = estado.reservasDisponibles = true;
      if (evaluaciones?.ok) {
        estado.evaluacionesDisponibles = true; estado.evaluaciones = evaluaciones.datos;
      }
      const nuevas = lista.filter(item => !anteriores.has(item.id));
      await cargarMetadatos(capturada, nuevas, reservas.datos, controlador.signal);
      if (!vigente(capturada) || turno !== estado.reconciliacionTurno || controlador.signal.aborted
        || !await comprobarIdentidadActual(capturada)) return;
      const conversacion = estado.conversaciones.find(item => item.id === estado.conversacionId);
      if (conversacion) estado.reservaId = reservaDeInteraccion(conversacion)?.id || null;
      const actual = estado.reservas.find(item => item.id === estado.reservaId);
      if (actual && cambiaronReservas) {
        const articulo = await consultarArticuloPorId(actual.articuloId, { signal: controlador.signal });
        if (vigente(capturada) && turno === estado.reconciliacionTurno && articulo?.ok) {
          estado.articulos.set(actual.articuloId, articulo.datos);
          estado.erroresArticulos.delete(actual.articuloId);
        }
      }
      if (!vigente(capturada) || turno !== estado.reconciliacionTurno || controlador.signal.aborted) return;
      el('reservation-status').textContent = '';
      el('reservation-empty-confirmed').hidden = Boolean(lista.length || reservas.datos.length);
      el('reservation-layout').hidden = !lista.length && !reservas.datos.length;
      renderListas();
      if (estado.conversacionId || estado.reservaId) await renderDetalle();
      void cargarNoLeidos(capturada);
    } catch {
      if (vigente(capturada) && turno === estado.reconciliacionTurno) {
        el('reservation-status').textContent = 'No pudimos actualizar las interacciones. Se reintentará.';
      }
    } finally {
      if (turno === estado.reconciliacionTurno) {
        estado.controladorReconciliacion = null;
        estado.reconciliacionOcupada = false;
      }
      if (turno === estado.reconciliacionTurno && estado.reconciliacionPendiente && vigente(capturada)) {
        estado.reconciliacionPendiente = false;
        queueMicrotask(() => { void reconciliarInteracciones(); });
      }
    }
  }

  async function iniciarSincronizacionInteracciones(capturada) {
    if (!vigente(capturada) || estado.suscripcionInteracciones || estado.suscripcionInteraccionesPendiente) return;
    const pendiente = suscribirInteracciones({ actorEsperado: capturada.id,
      alCambio: reconciliarInteracciones,
      alError: codigo => {
        if (!vigente(capturada)) return;
        if (codigo === 'NO_AUTORIZADO') void aplicarIdentidad();
        else el('reservation-status').textContent = 'Actualización en tiempo real interrumpida. Reintentaremos la consulta.';
      },
    });
    estado.suscripcionInteraccionesPendiente = pendiente;
    let resultado;
    try { resultado = await pendiente; }
    catch { resultado = null; }
    if (estado.suscripcionInteraccionesPendiente !== pendiente || !vigente(capturada)) {
      resultado?.datos?.desmontar?.(); return;
    }
    estado.suscripcionInteraccionesPendiente = null;
    if (resultado?.ok) estado.suscripcionInteracciones = resultado.datos;
    else el('reservation-status').textContent = 'Actualización en tiempo real no disponible. Usa Reintentar carga.';
  }

  function cargarListas() {
    const capturada = estado.identidad;
    if (!capturada) return Promise.resolve();
    const turnoCarga = ++estado.cargarTurno;
    const generacion = estado.generacion;
    estado.controladorListas?.abort();
    const controlador = new AbortController();
    estado.controladorListas = controlador;
    el('reservation-error').hidden = true;
    el('reservation-retry').hidden = true;
    el('reservation-status').textContent = 'Cargando tus conversaciones y reservas…';
    el('conversation-list-status').textContent = 'Cargando conversaciones…';
    return (async () => {
      const evaluacionesPendientes = consultarMisEvaluaciones({ limite: 50 }).catch(() => null);
      const [conversaciones, reservas] = await Promise.all([
        consultarMisConversaciones({ limite: 20, signal: controlador.signal }),
        consultarMisReservas({ signal: controlador.signal }),
      ]);
      if (!vigente(capturada, generacion) || turnoCarga !== estado.cargarTurno || controlador.signal.aborted
        || !await comprobarIdentidadActual(capturada)) return;
      estado.conversaciones = conversaciones?.ok && Array.isArray(conversaciones.datos) ? conversaciones.datos : [];
      estado.conversacionesDisponibles = Boolean(conversaciones?.ok && Array.isArray(conversaciones.datos));
      estado.cursorConversaciones = estado.conversaciones.length === 20
        ? { id: estado.conversaciones.at(-1).id, creadoEn: estado.conversaciones.at(-1).creadoEn } : null;
      estado.hayMasConversaciones = Boolean(estado.cursorConversaciones);
      estado.reservas = reservas?.ok && Array.isArray(reservas.datos) ? reservas.datos : [];
      estado.reservasDisponibles = Boolean(reservas?.ok && Array.isArray(reservas.datos));
      estado.evaluacionesDisponibles = false; estado.evaluaciones = null;
      await cargarMetadatos(capturada, estado.conversaciones, estado.reservas, controlador.signal);
      if (!vigente(capturada, generacion) || turnoCarga !== estado.cargarTurno || controlador.signal.aborted
        || !await comprobarIdentidadActual(capturada)) return;
      renderListas();
      void cargarNoLeidos(capturada);
      const fallos = [];
      if (!conversaciones?.ok) fallos.push(resultadoError(conversaciones, 'No se pudieron cargar las conversaciones.'));
      if (!reservas?.ok) fallos.push(resultadoError(reservas, 'No se pudieron cargar las reservas.'));
      if (fallos.length) mostrarErrorGlobal(fallos.join(' '));
      else el('reservation-status').textContent = '';
      const vacio = !fallos.length && !estado.conversaciones.length && !estado.reservas.length;
      el('reservation-empty-confirmed').hidden = !vacio;
      el('reservation-layout').hidden = vacio;
      if (fallos.length && !estado.conversaciones.length && !estado.reservas.length) {
        el('reservation-layout').hidden = true;
        el('reservation-retry').hidden = false;
      }
      el('reservation-login').hidden = true;
      if (conversacionInicial && esId(conversacionInicial)) {
        const encontrado = await buscarConversacion(conversacionInicial, capturada);
        if (vigente(capturada, generacion) && encontrado) await seleccionarConversacion(encontrado.id, { push: false, modo: 'chat' });
        else if (vigente(capturada, generacion)) mostrarErrorGlobal('No encontramos esa conversación entre tus conversaciones autorizadas.');
      } else if (conversacionInicial) {
        mostrarErrorGlobal('El identificador de conversación no es válido.');
      } else if (reservaInicial && esId(reservaInicial)) {
        const reserva = estado.reservas.find(item => item.id === reservaInicial.toLowerCase());
        if (reserva) await seleccionarReserva(reserva.id, { push: false, modo: 'detalle' });
        else mostrarErrorGlobal('No encontramos esa reserva entre tus 50 operaciones más recientes.');
      } else if (reservaInicial) {
        mostrarErrorGlobal('El identificador de reserva no es válido.');
      }
      void evaluacionesPendientes.then(async evaluaciones => {
        if (!vigente(capturada, generacion) || turnoCarga !== estado.cargarTurno
          || !await comprobarIdentidadActual(capturada)) return;
        estado.evaluacionesDisponibles = Boolean(evaluaciones?.ok && Array.isArray(evaluaciones.datos));
        estado.evaluaciones = estado.evaluacionesDisponibles ? evaluaciones.datos : null;
        if (estado.reservaId) await renderDetalle();
      });
      void iniciarSincronizacionInteracciones(capturada);
    })().catch(error => {
      if (error?.name !== 'AbortError' && vigente(capturada, generacion)) {
        mostrarErrorGlobal('No se pudo cargar la información. Comprueba tu conexión e inténtalo de nuevo.');
      }
    });
  }

  function nombreInterlocutor(item) {
    const otroId = item.compradorId === estado.identidad?.id ? item.vendedorId : item.compradorId;
    return estado.perfiles.get(otroId)?.nombreVisible || (otroId === item.vendedorId ? 'Vendedor' : 'Comprador');
  }

  function reservaDeInteraccion(item) {
    const relacionadas = estado.reservas.filter(reserva => clavePareja(reserva) === clavePareja(item));
    return relacionadas.find(reservaVigente) || relacionadas[0] || null;
  }

  function etiquetaArticulo(id) {
    const articulo = estado.articulos.get(id);
    if (articulo?.titulo) return articulo.titulo;
    if (!estado.articulos.has(id)) return 'Artículo relacionado';
    return estado.erroresArticulos.get(id) === 'NO_ENCONTRADO'
      ? 'Artículo retirado o no visible' : 'Información del artículo temporalmente no disponible';
  }

  function filaInteraccion({ nombre, articulo, estadoTexto, clase, motivo, vistaPrevia, fecha, seleccionado, noLeidos = 0, activar }) {
    const item = crear('li');
    const tarjeta = crear('article', `reservation-interaction${seleccionado ? ' is-selected' : ''}`);
    const cabecera = crear('div', 'reservation-interaction-identity');
    const avatar = crear('span', 'reservation-interaction-avatar', iniciales(nombre));
    avatar.setAttribute('aria-hidden', 'true');
    const detalles = crear('div', 'reservation-interaction-details');
    detalles.append(crear('h4', 'reservation-interaction-name', nombre), crear('p', 'reservation-interaction-product', articulo));
    cabecera.append(avatar, detalles);
    const tag = crear('span', `status reservation-state-${clase}`, estadoTexto);
    const unreadTag = Number.isSafeInteger(noLeidos) && noLeidos > 0
      ? crear('span', 'reservation-unread-badge', `${noLeidos} sin leer`) : null;
    const preview = crear('p', 'reservation-interaction-preview', vistaPrevia || '');
    const date = fecha ? crear('time', 'reservation-interaction-date', fechaVisible(fecha)) : null;
    if (date) date.dateTime = fecha;
    const button = crear('button', 'reservation-open');
    button.type = 'button'; button.setAttribute('aria-current', seleccionado ? 'true' : 'false');
    button.setAttribute('aria-label', `${nombre}. ${articulo}. ${estadoTexto}.`);
    button.addEventListener('click', activar);
    tarjeta.append(cabecera, tag);
    if (unreadTag) { unreadTag.setAttribute('aria-label', `${noLeidos} mensajes sin leer`); tarjeta.append(unreadTag); }
    if (motivo) tarjeta.append(crear('p', 'reservation-interaction-reason', motivo));
    tarjeta.append(preview);
    if (date) tarjeta.append(date);
    tarjeta.append(button); item.append(tarjeta); return item;
  }

  function renderListas() {
    const conversaciones = el('conversation-list');
    const claves = new Set();
    const siguientes = new Map();
    const nodos = [];
    const agregar = (clave, objetivoId, datos) => {
      const firma = JSON.stringify([objetivoId, datos.nombre, datos.articulo, datos.estadoTexto,
        datos.clase, datos.motivo, datos.vistaPrevia, datos.fecha, datos.seleccionado, datos.noLeidos]);
      const anterior = estado.tarjetas.get(clave);
      const nodo = anterior?.firma === firma ? anterior.nodo : filaInteraccion(datos);
      siguientes.set(clave, { firma, nodo });
      nodos.push(nodo);
    };
    for (const item of estado.conversaciones) {
      const clave = clavePareja(item);
      if (claves.has(clave)) continue;
      claves.add(clave);
      const reserva = reservaDeInteraccion(item);
      const preview = estado.vistasPrevias.get(item.id);
      agregar(clave, item.id, { nombre: nombreInterlocutor(item),
        articulo: etiquetaArticulo(item.articuloId), estadoTexto: nombreEstado(reserva),
        clase: claseEstado(reserva), motivo: MOTIVOS_CIERRE[reserva?.motivoCierre] || '',
        noLeidos: estado.noLeidos.get(item.id) || 0,
        vistaPrevia: preview === null ? 'Mensajes no disponibles' : preview || 'Sin mensajes todavía',
        fecha: masReciente(reserva?.actualizadoEn, estado.actividadMensajes.get(item.id), item.creadoEn),
        seleccionado: item.id === estado.conversacionId,
        activar: () => void seleccionarConversacion(item.id) });
    }
    for (const reserva of estado.reservas) {
      const clave = clavePareja(reserva);
      if (claves.has(clave)) continue;
      claves.add(clave);
      const actual = reservaDeInteraccion(reserva);
      agregar(clave, actual.id, { nombre: nombreInterlocutor(reserva),
        articulo: etiquetaArticulo(reserva.articuloId), estadoTexto: nombreEstado(actual),
        clase: claseEstado(actual), motivo: MOTIVOS_CIERRE[actual?.motivoCierre] || '',
        vistaPrevia: MOTIVOS_CIERRE[actual?.motivoCierre] || 'Conversación no disponible hasta actualizar el servicio.',
        fecha: masReciente(actual?.actualizadoEn, actual?.creadoEn), seleccionado: actual?.id === estado.reservaId,
        activar: () => void seleccionarReserva(actual.id) });
    }
    if (nodos.length !== conversaciones.childElementCount
      || nodos.some((nodo, indice) => conversaciones.children[indice] !== nodo)) conversaciones.replaceChildren(...nodos);
    estado.tarjetas = siguientes;
    el('conversation-list-status').textContent = conversaciones.childElementCount
      ? `${conversaciones.childElementCount} ${conversaciones.childElementCount === 1 ? 'interacción' : 'interacciones'}.`
      : estado.conversacionesDisponibles && estado.reservasDisponibles ? 'Todavía no tienes interacciones.' : 'No se pudieron consultar todas tus interacciones.';
    el('conversation-more').hidden = !estado.hayMasConversaciones;
  }

  async function cargarNoLeidos(capturada = estado.identidad) {
    if (!capturada || !vigente(capturada)) return;
    const turno = (estado.turnoNoLeidos || 0) + 1;
    estado.turnoNoLeidos = turno;
    const respuesta = await consultarMisMensajesNoLeidos();
    if (!vigente(capturada) || turno !== estado.turnoNoLeidos
      || !await comprobarIdentidadActual(capturada)) return;
    if (!respuesta?.ok || !Array.isArray(respuesta.datos)) return;
    const actualizados = new Map();
    for (const fila of respuesta.datos) {
      if (esId(fila?.conversacionId) && Number.isSafeInteger(fila.cantidad) && fila.cantidad > 0) {
        actualizados.set(fila.conversacionId.toLowerCase(), fila.cantidad);
      }
    }
    const cambio = actualizados.size !== estado.noLeidos.size
      || [...actualizados].some(([id, cantidad]) => estado.noLeidos.get(id) !== cantidad);
    if (cambio) { estado.noLeidos = actualizados; renderListas(); }
  }

  async function marcarConversacionLeida(conversacionId, capturada = estado.identidad, turno = estado.chatTurno) {
    if (!esId(conversacionId) || !capturada || !vigente(capturada)
      || estado.conversacionId !== conversacionId.toLowerCase() || turno !== estado.chatTurno
      || !await comprobarIdentidadActual(capturada)) return;
    const resultado = await marcarMisMensajesLeidos(conversacionId, { actorEsperado: capturada.id });
    if (!resultado?.ok || !vigente(capturada) || turno !== estado.chatTurno
      || estado.conversacionId !== conversacionId.toLowerCase()
      || !await comprobarIdentidadActual(capturada)) return;
    estado.noLeidos.delete(conversacionId.toLowerCase());
    renderListas();
    void cargarNoLeidos(capturada);
  }

  async function fetchPaginaConversaciones(capturada) {
    if (!estado.hayMasConversaciones || !estado.cursorConversaciones || !await comprobarIdentidadActual(capturada)) return false;
    const respuesta = await consultarMisConversaciones({ limite: 20, cursor: estado.cursorConversaciones });
    if (!vigente(capturada) || !respuesta?.ok || !Array.isArray(respuesta.datos)
      || !await comprobarIdentidadActual(capturada)) {
      if (vigente(capturada)) mostrarErrorGlobal(resultadoError(respuesta, 'No se pudieron cargar más conversaciones.'));
      return false;
    }
    const nuevas = respuesta.datos.filter(item => !estado.conversaciones.some(actual => actual.id === item.id));
    estado.conversaciones.push(...nuevas);
    estado.cursorConversaciones = respuesta.datos.length === 20
      ? { id: respuesta.datos.at(-1).id, creadoEn: respuesta.datos.at(-1).creadoEn } : null;
    estado.hayMasConversaciones = Boolean(estado.cursorConversaciones);
    await cargarMetadatos(capturada, nuevas, [], undefined);
    if (vigente(capturada) && await comprobarIdentidadActual(capturada)) renderListas();
    return true;
  }

  async function buscarConversacion(id, capturada) {
    let paginas = 0;
    while (!estado.conversaciones.some(item => item.id === id) && estado.hayMasConversaciones && paginas < 20) {
      if (!await fetchPaginaConversaciones(capturada)) break;
      paginas++;
    }
    return estado.conversaciones.find(item => item.id === id) || null;
  }

  function fusionarMensajes(nuevos) {
    const conversacion = estado.conversaciones.find(item => item.id === estado.conversacionId);
    if (!conversacion || !Array.isArray(nuevos)) return;
    const ids = new Set(estado.mensajes.map(item => item.id.toLowerCase()));
    let incorporados = 0;
    for (const item of nuevos) {
      if (!mensajeConfirmadoValido(item, conversacion) || ids.has(item.id.toLowerCase())) continue;
      ids.add(item.id.toLowerCase()); estado.mensajes.push(item); incorporados++;
    }
    const pendienteResuelto = resolverEnvioPendienteConfirmado(conversacion.id, nuevos);
    if (!incorporados && !pendienteResuelto) return;
    estado.mensajes.sort((a, b) => a.posicion - b.posicion);
    if (estado.mensajes.length) {
      estado.vistasPrevias.set(conversacion.id, estado.mensajes.at(-1).texto);
      estado.actividadMensajes.set(conversacion.id, estado.mensajes.at(-1).creadoEn);
      el('chat-status').textContent = 'Mensajes actualizados.';
    }
    pintarMensajes(true);
    renderListas();
  }

  function mensajeConfirmadoValido(item, conversacion) {
    return Boolean(item && esId(item.id) && esId(item.conversacionId)
      && item.conversacionId.toLowerCase() === conversacion.id.toLowerCase()
      && esId(item.remitenteId)
      && [conversacion.compradorId, conversacion.vendedorId].some(id => esId(id) && id.toLowerCase() === item.remitenteId.toLowerCase())
      && typeof item.texto === 'string' && typeof item.creadoEn === 'string'
      && Number.isSafeInteger(item.posicion) && item.posicion > 0);
  }

  function loteMensajesValidado(datos, conversacion) {
    if (!Array.isArray(datos) || datos.some(item => !mensajeConfirmadoValido(item, conversacion))) return null;
    const unicos = new Map();
    for (const item of datos) {
      const id = item.id.toLowerCase();
      if (!unicos.has(id)) unicos.set(id, item);
    }
    return [...unicos.values()].sort((a, b) => a.posicion - b.posicion);
  }

  function resolverEnvioPendienteConfirmado(conversacionId, mensajes = estado.mensajes) {
    const pendiente = estado.envioPendiente?.conversacionId === conversacionId
      ? estado.envioPendiente : estado.enviosPorConversacion.get(conversacionId);
    if (!pendiente || !mensajes.some(item => item.id.toLowerCase() === pendiente.id.toLowerCase())) return false;
    estado.enviosPorConversacion.delete(conversacionId);
    if (estado.envioPendiente === pendiente) {
      estado.envioPendiente = null;
      if (el('message-text').value.trim() === pendiente.texto) el('message-text').value = '';
      el('message-text').disabled = false;
      el('message-send').disabled = false;
      el('message-retry').hidden = true;
      el('message-retry-status').textContent = 'Mensaje confirmado.';
    }
    return true;
  }

  function nodoMensaje(mensaje, pendiente = false) {
    const propio = mensaje.remitenteId === estado.identidad?.id;
    const fila = crear('li', `reservation-message ${propio ? 'reservation-message-outgoing' : 'reservation-message-incoming'}${pendiente ? ' reservation-message-pending' : ''}`);
    const cuerpo = crear('p', '', mensaje.texto); fila.append(cuerpo);
    if (pendiente) fila.append(crear('span', 'reservation-muted', mensaje.confirmado ? 'Confirmado por el servicio' : 'Pendiente de confirmación'));
    else {
      const time = crear('time', '', fechaVisible(mensaje.creadoEn));
      if (mensaje.creadoEn) time.dateTime = mensaje.creadoEn;
      fila.append(time);
    }
    return fila;
  }

  function pintarMensajes(mantenerFinal = false, mantenerPosicion = false) {
    const lista = el('message-list');
    const altura = lista.scrollHeight, top = lista.scrollTop;
    const alFinal = lista.scrollHeight - lista.scrollTop - lista.clientHeight < 36;
    lista.replaceChildren(...estado.mensajes.map(mensaje => nodoMensaje(mensaje)));
    const pendiente = estado.envioPendiente;
    if (pendiente && pendiente.conversacionId === estado.conversacionId) {
      lista.append(nodoMensaje({ texto: pendiente.texto, remitenteId: estado.identidad?.id }, true));
    }
    if (mantenerPosicion) lista.scrollTop = top + (lista.scrollHeight - altura);
    else if (mantenerFinal || alFinal) lista.scrollTop = lista.scrollHeight;
  }

  function desmontarChat() {
    estado.chatTurno++; estado.controladorChat?.abort(); estado.controladorChat = null;
    estado.suscripcion?.desmontar?.(); estado.suscripcion = null;
    if (estado.envioPendiente?.conversacionId) {
      estado.enviosPorConversacion.set(estado.envioPendiente.conversacionId, estado.envioPendiente);
    }
    estado.envioPendiente = null; estado.mensajes = []; estado.cursorAnterior = null; estado.hayMasMensajes = false;
    el('message-list').replaceChildren(); el('message-text').value = ''; el('message-text').disabled = true;
    el('message-send').disabled = true; el('message-retry').hidden = true; el('message-retry-status').textContent = '';
    el('messages-older').hidden = true;
  }

  async function seleccionarConversacion(id, { push = true, modo = 'chat' } = {}) {
    if (!esId(id) || !estado.identidad) return;
    if (estado.conversacionId === id.toLowerCase() && estado.controladorChat && !estado.controladorChat.signal.aborted) {
      estado.reservaId = reservaDeInteraccion(estado.conversaciones.find(item => item.id === estado.conversacionId))?.id || null;
      setModo(modo, { push, replace: !push });
      renderListas(); void renderDetalle();
      return;
    }
    const capturada = estado.identidad;
    const turno = ++estado.chatTurno;
    desmontarChat(); estado.chatTurno = turno;
    const controlador = new AbortController(); estado.controladorChat = controlador;
    estado.conversacionId = id.toLowerCase();
    estado.envioPendiente = estado.enviosPorConversacion.get(estado.conversacionId) || null;
    const conversacion = estado.conversaciones.find(item => item.id === estado.conversacionId);
    if (!conversacion) { el('chat-status').textContent = 'La conversación no está en tus interacciones cargadas.'; return; }
    const vinculada = reservaDeInteraccion(conversacion);
    estado.reservaId = vinculada?.id || null;
    el('chat-empty').hidden = true; el('chat-content').hidden = false;
    el('conversation-title-active').textContent = nombreInterlocutor(conversacion);
    el('conversation-avatar').textContent = iniciales(nombreInterlocutor(conversacion));
    const persona = estado.perfiles.get(conversacion.compradorId === capturada.id
      ? conversacion.vendedorId : conversacion.compradorId);
    el('conversation-person-meta').textContent = '';
    if (persona?.campusId) {
      void consultarCampusPorId(persona.campusId).then(resultado => {
        if (vigente(capturada) && turno === estado.chatTurno && resultado?.ok) {
          el('conversation-person-meta').textContent = [resultado.datos.nombre,
            resultado.datos.distrito, resultado.datos.ciudad].filter(Boolean).join(' · ');
        }
      }).catch(() => {});
    }
    const articuloChat = estado.articulos.get(conversacion.articuloId);
    el('conversation-product').textContent = etiquetaArticulo(conversacion.articuloId);
    el('conversation-article-price').textContent = articuloChat ? precioVisible(articuloChat) : '';
    const enlaceArticulo = el('conversation-article-link');
    if (articuloChat) enlaceArticulo.href = `/pages/marketplace/detalle.html?id=${encodeURIComponent(articuloChat.id)}`;
    else enlaceArticulo.removeAttribute('href');
    const fotoChat = el('conversation-article-photo');
    fotoChat.hidden = true; fotoChat.removeAttribute('src');
    el('conversation-article-placeholder').hidden = false;
    if (articuloChat?.imagen) {
      void (async () => {
        const foto = articuloChat.imagen.acceso === 'privado'
          ? await resolverFotoPrivada(articuloChat.id, { signal: controlador.signal, versionFoto: articuloChat.imagen.ruta })
          : { ok: true, datos: { url: articuloChat.imagen.url } };
        if (!vigente(capturada) || turno !== estado.chatTurno || controlador.signal.aborted
          || !foto?.ok || !await comprobarIdentidadActual(capturada)) return;
        fotoChat.src = foto.datos.url;
        fotoChat.alt = articuloChat.titulo;
        fotoChat.hidden = false;
        el('conversation-article-placeholder').hidden = true;
      })().catch(() => {});
    }
    el('chat-status').textContent = 'Consultando mensajes…';
    el('message-text').disabled = true; el('message-send').disabled = true;
    el('reservation-layout').hidden = false;
    if (push) setModo(modo, { conversacionId: conversacion.id, reservaId: estado.reservaId });
    else setModo(modo, { push: false, replace: true, conversacionId: conversacion.id, reservaId: estado.reservaId });
    renderListas(); void renderDetalle();
    try {
      const respuesta = await consultarMensajes(conversacion.id, { limite: 50, signal: controlador.signal });
      if (!vigente(capturada) || turno !== estado.chatTurno || controlador.signal.aborted) return;
      if (!await comprobarIdentidadActual(capturada)) return;
      if (!respuesta?.ok || !Array.isArray(respuesta.datos)) {
        el('chat-status').textContent = resultadoError(respuesta, 'No se pudieron consultar los mensajes.');
        return;
      }
      const mensajes = loteMensajesValidado(respuesta.datos, conversacion);
      if (!mensajes) {
        el('chat-status').textContent = 'El servicio devolvió mensajes con datos incompatibles.';
        return;
      }
      estado.mensajes = mensajes;
      const envioRecuperado = resolverEnvioPendienteConfirmado(conversacion.id);
      estado.cursorAnterior = estado.mensajes.length ? estado.mensajes[0] : null;
      estado.hayMasMensajes = respuesta.datos.length === 50;
      pintarMensajes(true);
      el('messages-older').hidden = !estado.hayMasMensajes;
      if (estado.envioPendiente) {
        el('message-text').value = estado.envioPendiente.texto;
        el('message-retry').hidden = false;
        el('message-retry-status').textContent = 'Hay un envío sin confirmación. Reintenta el mismo mensaje antes de escribir otro.';
      } else {
        el('message-retry').hidden = true;
        el('message-retry-status').textContent = envioRecuperado ? 'Mensaje confirmado.' : '';
      }
      el('chat-status').textContent = estado.mensajes.length ? 'Mensajes cargados.' : 'Esta conversación todavía no tiene mensajes.';
      el('message-text').disabled = Boolean(estado.envioPendiente); el('message-send').disabled = Boolean(estado.envioPendiente);
      void marcarConversacionLeida(conversacion.id, capturada, turno);
      const ultimo = estado.mensajes.at(-1);
      const resultado = await suscribirMensajes(conversacion.id, {
        actorEsperado: capturada.id,
        cursor: ultimo ? { id: ultimo.id, creadoEn: ultimo.creadoEn, posicion: ultimo.posicion } : null,
        alRecibir: nuevos => {
          if (vigente(capturada) && turno === estado.chatTurno) {
            fusionarMensajes(nuevos);
            void marcarConversacionLeida(conversacion.id, capturada, turno);
          }
        },
        alError: codigo => {
          if (!vigente(capturada) || turno !== estado.chatTurno) return;
          if (codigo === 'NO_AUTORIZADO') { el('chat-status').textContent = 'Tu sesión cambió. Vuelve a verificarla para seguir.'; void aplicarIdentidad(); }
          else el('chat-status').textContent = 'La actualización en tiempo real no está disponible; puedes seguir consultando y enviando mensajes.';
        },
      });
      if (!vigente(capturada) || turno !== estado.chatTurno) { resultado?.datos?.desmontar?.(); return; }
      if (resultado?.ok) estado.suscripcion = resultado.datos;
      else if (resultado?.error?.codigo === 'NO_AUTORIZADO') {
        el('chat-status').textContent = resultadoError(resultado, 'No tienes acceso a esta conversación.');
        el('message-text').disabled = true; el('message-send').disabled = true;
      } else el('chat-status').textContent = 'Los mensajes están cargados; no se pudo activar la actualización en tiempo real.';
    } catch (error) {
      if (error?.name !== 'AbortError' && vigente(capturada) && turno === estado.chatTurno) {
        el('chat-status').textContent = 'No se pudieron consultar los mensajes. Comprueba tu conexión e inténtalo de nuevo.';
      }
    }
  }

  async function cargarMensajesAnteriores() {
    const conversacion = estado.conversaciones.find(item => item.id === estado.conversacionId);
    const cursor = estado.cursorAnterior, capturada = estado.identidad;
    const controlador = estado.controladorChat, turno = estado.chatTurno;
    if (!conversacion || !cursor || !estado.hayMasMensajes || !controlador || !await comprobarIdentidadActual(capturada)) return;
    el('messages-older').disabled = true; el('chat-status').textContent = 'Cargando mensajes anteriores…';
    try {
      const respuesta = await consultarMensajes(conversacion.id, { limite: 50,
        cursor: { id: cursor.id, creadoEn: cursor.creadoEn, posicion: cursor.posicion },
        posteriores: false, signal: controlador.signal });
      if (!vigente(capturada) || turno !== estado.chatTurno || controlador.signal.aborted) return;
      if (!await comprobarIdentidadActual(capturada)) return;
      if (!respuesta?.ok || !Array.isArray(respuesta.datos)) {
        el('chat-status').textContent = resultadoError(respuesta, 'No se pudieron cargar mensajes anteriores.'); return;
      }
      const lote = loteMensajesValidado(respuesta.datos, conversacion);
      if (!lote) { el('chat-status').textContent = 'El servicio devolvió mensajes anteriores con datos incompatibles.'; return; }
      const idsActuales = new Set(estado.mensajes.map(item => item.id.toLowerCase()));
      const anteriores = lote.filter(item => !idsActuales.has(item.id.toLowerCase()));
      estado.mensajes = [...anteriores, ...estado.mensajes].sort((a, b) => a.posicion - b.posicion);
      resolverEnvioPendienteConfirmado(conversacion.id);
      estado.cursorAnterior = estado.mensajes[0] || null;
      estado.hayMasMensajes = respuesta.datos.length === 50;
      pintarMensajes(false, true); el('messages-older').hidden = !estado.hayMasMensajes;
      el('chat-status').textContent = anteriores.length ? 'Mensajes anteriores cargados.' : 'No hay más mensajes anteriores.';
    } catch (error) {
      if (error?.name !== 'AbortError' && vigente(capturada) && turno === estado.chatTurno) {
        el('chat-status').textContent = 'No se pudieron cargar mensajes anteriores.';
      }
    } finally { if (turno === estado.chatTurno) el('messages-older').disabled = false; }
  }

  async function enviarMensaje(mismoIntento = false) {
    const capturada = estado.identidad;
    const conversacionId = estado.conversacionId;
    if (!capturada || !conversacionId || estado.envioPendiente && !mismoIntento) return;
    let pendiente = mismoIntento ? estado.envioPendiente : null;
    if (!pendiente) {
      const contenido = el('message-text').value.trim();
      if (!contenido || [...contenido].length > 1000 || contenido.includes('\0')) {
        el('message-retry-status').textContent = 'Escribe un mensaje de hasta 1000 caracteres.'; return;
      }
      if (!globalThis.crypto?.randomUUID) { el('message-retry-status').textContent = 'Este navegador no puede preparar un identificador seguro para el mensaje.'; return; }
      pendiente = { id: crypto.randomUUID(), texto: contenido, conversacionId, identidadKey: capturada.key, generacion: estado.generacion };
      estado.envioPendiente = pendiente;
      estado.enviosPorConversacion.set(conversacionId, pendiente);
      pintarMensajes(true);
    }
    if (pendiente.conversacionId !== conversacionId || pendiente.identidadKey !== capturada.key
      || pendiente.generacion !== estado.generacion) return;
    el('message-send').disabled = true; el('message-retry').hidden = true;
    el('message-text').disabled = true;
    el('message-retry-status').textContent = mismoIntento ? 'Reintentando el mismo mensaje…' : 'Enviando; espera la confirmación del servicio…';
    try {
      if (!await comprobarIdentidadActual(capturada)) return;
      const respuesta = await enviarMiMensaje({ conversacionId, mensajeId: pendiente.id, texto: pendiente.texto }, { actorEsperado: capturada.id });
      if (!vigente(capturada) || estado.envioPendiente !== pendiente) return;
      if (!await comprobarIdentidadActual(capturada)) return;
      const conversacion = estado.conversaciones.find(item => item.id === conversacionId);
      if (!respuesta?.ok || !conversacion || !mensajeConfirmadoValido(respuesta.datos, conversacion)
        || respuesta.datos.id.toLowerCase() !== pendiente.id.toLowerCase()
        || respuesta.datos.remitenteId.toLowerCase() !== capturada.id.toLowerCase()
        || respuesta.datos.texto !== pendiente.texto) {
        el('message-retry-status').textContent = resultadoError(respuesta, 'El servicio no confirmó el mensaje. Puedes reintentar el mismo envío.');
        el('message-retry').hidden = false; el('message-text').disabled = true; el('message-send').disabled = true;
        return;
      }
      estado.envioPendiente = null;
      estado.enviosPorConversacion.delete(conversacionId);
      fusionarMensajes([respuesta.datos]);
      el('message-text').value = ''; el('message-text').disabled = false; el('message-send').disabled = false;
      el('message-retry-status').textContent = 'Mensaje confirmado.';
      estado.vistasPrevias.set(conversacionId, pendiente.texto); renderListas();
    } catch {
      if (vigente(capturada) && estado.envioPendiente === pendiente) {
        el('message-retry-status').textContent = 'No pudimos confirmar el envío. Reintenta con el mismo identificador.';
        el('message-retry').hidden = false; el('message-text').disabled = true; el('message-send').disabled = true;
      }
    }
  }

  function precioVisible(articulo) {
    return `S/ ${(articulo.precioCentimos / 100).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function limpiarFoto() {
    const imagen = el('reservation-product-photo');
    imagen.removeAttribute('src'); imagen.hidden = true; imagen.onerror = null;
    delete imagen.dataset.articuloId; delete imagen.dataset.ruta;
    el('reservation-photo-empty').hidden = false;
  }

  function ponerTextoArticulo(articulo, articuloId) {
    if (!articulo) {
      const retirado = estado.erroresArticulos.get(articuloId) === 'NO_ENCONTRADO';
      el('reservation-product-title').textContent = retirado ? 'Artículo retirado o no visible' : 'Información del artículo no disponible';
      el('reservation-product-price').textContent = '';
      el('reservation-product-description').textContent = retirado
        ? 'La operación se conserva aunque la publicación ya no esté disponible.' : 'La operación sigue disponible en tu historial.';
      el('reservation-product-campus').textContent = '';
      el('reservation-product-status').textContent = '';
      limpiarFoto(); return;
    }
    el('reservation-product-title').textContent = articulo.titulo;
    el('reservation-product-price').textContent = precioVisible(articulo);
    el('reservation-product-description').textContent = articulo.descripcion;
    el('reservation-product-status').textContent = `Artículo: ${articulo.estado === 'reservado' ? 'Reservado' : articulo.estado === 'vendido' ? 'Vendido' : 'Disponible'} · Condición: ${CONDICIONES[articulo.condicion] || 'No disponible'}.`;
    const imagen = el('reservation-product-photo');
    if (imagen.dataset.articuloId !== articulo.id || imagen.dataset.ruta !== articulo.imagen?.ruta) limpiarFoto();
  }

  async function cargarFotoArticulo(articulo, capturada, turno) {
    const imagen = el('reservation-product-photo');
    if (imagen.dataset.articuloId === articulo.id && imagen.dataset.ruta === articulo.imagen?.ruta
      && imagen.getAttribute('src') && !imagen.hidden) return;
    const resultado = articulo.imagen?.acceso === 'privado'
      ? await resolverFotoPrivada(articulo.id, { signal: estado.controladorDetalle?.signal, versionFoto: articulo.imagen.ruta })
      : (typeof articulo.imagen?.url === 'string' ? { ok: true, datos: { url: articulo.imagen.url } } : null);
    if (!vigente(capturada) || turno !== estado.detalleTurno || !resultado?.ok
      || typeof resultado.datos?.url !== 'string' || !await comprobarIdentidadActual(capturada)) return;
    imagen.src = resultado.datos.url; imagen.alt = articulo.titulo;
    imagen.dataset.articuloId = articulo.id; imagen.dataset.ruta = articulo.imagen?.ruta || '';
    imagen.onerror = () => {
      if (turno === estado.detalleTurno) { imagen.removeAttribute('src'); imagen.hidden = true; el('reservation-photo-empty').hidden = false; }
    };
    imagen.hidden = false; el('reservation-photo-empty').hidden = true;
  }

  async function obtenerArticulo(id, capturada, signal) {
    if (estado.articulos.has(id)) return estado.articulos.get(id);
    const respuesta = await consultarArticuloPorId(id, { signal });
    if (!vigente(capturada)) return null;
    const articulo = respuesta?.ok ? respuesta.datos : null;
    estado.articulos.set(id, articulo);
    if (!respuesta?.ok) estado.erroresArticulos.set(id, respuesta?.error?.codigo || 'SERVIDOR');
    else estado.erroresArticulos.delete(id);
    return articulo;
  }

  async function renderDetalle() {
    const capturada = estado.identidad, turno = ++estado.detalleTurno;
    estado.controladorDetalle?.abort();
    const controller = new AbortController(); estado.controladorDetalle = controller;
    const reserva = estado.reservas.find(item => item.id === estado.reservaId) || null;
    const conversacion = estado.conversaciones.find(item => item.id === estado.conversacionId) || null;
    if (!reserva && !conversacion) {
      el('reservation-detail-empty').hidden = false; el('reservation-detail-content').hidden = true; return;
    }
    el('reservation-detail-empty').hidden = true; el('reservation-detail-content').hidden = false;
    el('reservation-actions').replaceChildren(); el('reservation-action-status').textContent = '';
    el('meeting-place-form').hidden = true; el('rating-form').hidden = true; el('meeting-place-status').textContent = '';
    const articuloId = reserva?.articuloId || conversacion?.articuloId;
    if (el('reservation-product-photo').dataset.articuloId !== articuloId) limpiarFoto();
    el('reservation-operation-id').textContent = reserva ? 'Reserva asociada a esta conversación.' : 'Consulta sin reserva.';
    if (reserva && conversacion && reserva.conversacionId !== conversacion.id) {
      el('reservation-operation-id').textContent = 'Esta reserva aún no tiene el chat vinculado.';
    }
    el('reservation-state').textContent = nombreEstado(reserva);
    el('reservation-state').className = `status${reserva?.estado === 'completada' ? ' status-completed' : ''}`;
    const pasos = ['Consulta', 'Reserva', 'Confirmado', 'Completada'];
    const etapa = !reserva ? 0 : reserva.estado === 'pendiente' || reserva.estado === 'cancelada' ? 1
      : reserva.estado === 'confirmada' ? 2 : 3;
    el('reservation-progress').replaceChildren(...pasos.map((paso, indice) => {
      const item = crear('li', indice <= etapa ? 'is-done' : '', paso);
      if (indice === etapa) item.setAttribute('aria-current', 'step');
      return item;
    }));
    el('reservation-date').textContent = reserva ? `Actualizada: ${fechaVisible(reserva.actualizadoEn) || fechaVisible(reserva.creadoEn)}` : '';
    el('reservation-close-reason').textContent = reserva ? (MOTIVOS_CIERRE[reserva.motivoCierre] || '') : '';
    if (conversacion && !reserva) {
      el('reservation-state').textContent = 'Consulta';
    }
    let articulo = null;
    try { articulo = await obtenerArticulo(articuloId, capturada, controller.signal); }
    catch { articulo = null; }
    if (!vigente(capturada) || turno !== estado.detalleTurno || controller.signal.aborted
      || !await comprobarIdentidadActual(capturada)) return;
    ponerTextoArticulo(articulo, articuloId);
    el('reservation-article-link')?.remove();
    if (articulo) {
      void cargarFotoArticulo(articulo, capturada, turno);
      try {
        const campus = await consultarCampusPorId(articulo.campusId);
        if (vigente(capturada) && turno === estado.detalleTurno && campus?.ok && await comprobarIdentidadActual(capturada)) {
          el('reservation-product-campus').textContent = [campus.datos.nombre, campus.datos.distrito, campus.datos.ciudad]
            .filter(Boolean).join(' · ');
        }
      } catch { /* La operación se conserva aunque el directorio no esté disponible. */ }
      const detalle = crear('a', 'reservation-article-link', 'Ver publicación'); detalle.id = 'reservation-article-link';
      detalle.href = `/pages/marketplace/detalle.html?id=${encodeURIComponent(articulo.id)}`;
      el('reservation-product-title').after(detalle);
    }
    if (reserva) {
      await renderLugar(reserva, articulo, capturada, turno);
      if (!vigente(capturada) || turno !== estado.detalleTurno || controller.signal.aborted) return;
      renderAccionesReserva(reserva, capturada);
      renderCalificacion(reserva, capturada);
      if (reserva.estado === 'cancelada' && articulo?.estado === 'disponible'
        && conversacion && conversacion.id === reserva.conversacionId
        && conversacion.compradorId === capturada.id
        && !estado.reservas.some(item => item.articuloId === articulo.id && reservaVigente(item))) {
        const volver = crear('button', 'button button-primary reservation-action', 'Volver a solicitar reserva');
        volver.type = 'button';
        volver.addEventListener('click', () => void crearReservaDesdeConversacion(articulo, conversacion));
        el('reservation-actions').append(volver);
      }
      if (reserva.conversacionId && reserva.conversacionId !== estado.conversacionId) {
        const abrir = crear('button', 'button button-outline reservation-action', 'Abrir conversación');
        abrir.type = 'button'; abrir.addEventListener('click', () => void abrirConversacionRelacionada(reserva.conversacionId));
        el('reservation-actions').prepend(abrir);
      }
    } else {
      el('meeting-place-current').textContent = 'El lugar de encuentro se gestiona dentro de una reserva.';
      const puedoReservar = articulo && articulo.estado === 'disponible'
        && conversacion.compradorId === capturada.id && conversacion.vendedorId !== capturada.id
        && !estado.reservas.some(item => item.articuloId === articulo.id && item.estado !== 'cancelada');
      if (puedoReservar) {
        const solicitar = crear('button', 'button button-primary reservation-action', 'Solicitar reserva');
        solicitar.type = 'button'; solicitar.addEventListener('click', () => void crearReservaDesdeConversacion(articulo, conversacion));
        el('reservation-actions').append(solicitar);
      }
    }
  }

  async function renderLugar(reserva, articulo, capturada, turno) {
    const punto = reserva.puntoEncuentro || {};
    const activo = reserva.estado === 'pendiente';
    const propio = punto.propuestoPor === capturada.id;
    const resumen = el('meeting-place-current');
    resumen.replaceChildren();
    if (!punto.estado || punto.estado === 'sin_proponer') {
      resumen.textContent = 'Aún no hay una propuesta de fecha, hora y lugar.';
    } else {
      let lugar = estado.lugares.get(punto.lugarId);
      if (punto.lugarId && !lugar && articulo?.campusId) {
        const resultado = await consultarLugaresPublicos(articulo?.campusId || null);
        if (vigente(capturada) && turno === estado.detalleTurno
          && await comprobarIdentidadActual(capturada) && resultado?.ok) {
          for (const item of resultado.datos) estado.lugares.set(item.id, item);
          lugar = estado.lugares.get(punto.lugarId);
        }
      }
      const nombre = punto.nombre || lugar?.nombre || 'Punto oficial registrado';
      const referencia = punto.referencia || lugar?.referenciaPublica;
      resumen.append(crear('strong', '', punto.estado === 'aceptado' ? 'Entrega acordada' : 'Propuesta de entrega'));
      const entrega = new Date(reserva.entregaProgramadaEn);
      if (reserva.entregaProgramadaEn && Number.isFinite(entrega.getTime())) {
        resumen.append(crear('span', '', `Fecha: ${FECHA_ENTREGA.format(entrega)}`));
        resumen.append(crear('span', '', `Hora: ${HORA_ENTREGA.format(entrega)} (Lima)`));
      }
      resumen.append(crear('span', '', `Lugar: ${nombre}`));
      if (referencia) resumen.append(crear('span', '', `Referencia: ${referencia}`));
      if (punto.estado === 'propuesto') resumen.append(crear('span', '', propio
        ? 'Esperando respuesta de la otra persona.' : 'Puedes aceptar, rechazar o enviar una contrapropuesta.'));
    }
    if (!activo) return;
    if (punto.estado === 'propuesto' && !propio && reserva.entregaProgramadaEn) {
      const aceptar = crear('button', 'button button-primary reservation-action', 'Aceptar propuesta de entrega');
      aceptar.disabled = estado.accionOcupada;
      aceptar.type = 'button'; aceptar.addEventListener('click', () => void actualizarLugar(reserva, { accion: 'aceptar' }));
      el('reservation-actions').append(aceptar);
      botonAccion('Rechazar propuesta', 'rechazar_propuesta', () => void actualizarLugar(reserva, { accion: 'rechazar' }));
    } else if (punto.estado === 'propuesto' && propio) {
      botonAccion('Retirar propuesta', 'retirar_propuesta', () => void actualizarLugar(reserva, { accion: 'retirar' }));
    }
    if (punto.estado === 'aceptado') return;
    const select = el('meeting-place-select'); select.replaceChildren();
    select.append(new Option('Selecciona un punto oficial si está disponible', ''));
    let puntosDisponibles = false;
    if (articulo?.campusId) {
      const respuesta = await consultarLugaresPublicos(articulo.campusId);
      if (!vigente(capturada) || turno !== estado.detalleTurno || !await comprobarIdentidadActual(capturada)) return;
      if (respuesta?.ok) {
        for (const lugar of respuesta.datos) {
          estado.lugares.set(lugar.id, lugar);
          select.append(new Option(lugar.nombre, lugar.id));
        }
        puntosDisponibles = respuesta.datos.length > 0;
      }
    }
    select.hidden = !puntosDisponibles;
    el('meeting-place-label').hidden = !puntosDisponibles;
    select.disabled = !puntosDisponibles || estado.accionOcupada;
    const formulario = el('meeting-place-form');
    if (formulario.dataset.reservaId !== reserva.id || formulario.dataset.version !== String(reserva.version)) {
      select.value = punto.lugarId || '';
      el('meeting-place-custom').value = punto.nombre || '';
      el('meeting-place-reference').value = punto.referencia || '';
      el('meeting-place-date').value = fechaCampoLima(reserva.entregaProgramadaEn);
      formulario.dataset.reservaId = reserva.id;
      formulario.dataset.version = String(reserva.version);
    }
    el('meeting-place-submit').textContent = punto.estado === 'propuesto'
      ? propio ? 'Modificar propuesta' : 'Enviar contrapropuesta' : 'Enviar propuesta';
    el('meeting-place-submit').disabled = estado.accionOcupada;
    formulario.hidden = false;
  }

  function botonAccion(etiqueta, accion, callback) {
    const boton = crear('button', 'button button-outline reservation-action', etiqueta);
    boton.type = 'button'; boton.disabled = estado.accionOcupada;
    boton.addEventListener('click', callback);
    el('reservation-actions').append(boton);
    return boton;
  }

  function renderAccionesReserva(reserva, capturada) {
    const esVendedor = reserva.vendedorId === capturada.id;
    const esParticipante = esVendedor || reserva.compradorId === capturada.id;
    if (!esParticipante) return;
    if (reserva.estado === 'pendiente') {
      if (esVendedor) {
        botonAccion('Rechazar solicitud', 'rechazar', () => void gestionarReserva(reserva, 'rechazar'));
      }
      botonAccion('Cancelar reserva', 'cancelar', () => void gestionarReserva(reserva, 'cancelar'));
    } else if (reserva.estado === 'confirmada' && !reserva.confirmadaCompraEn && !reserva.confirmadaVentaEn) {
      botonAccion('Cancelar reserva', 'cancelar', () => void gestionarReserva(reserva, 'cancelar'));
    }
    if (reserva.estado === 'confirmada') {
      const yaConfirmo = esVendedor ? Boolean(reserva.confirmadaVentaEn) : Boolean(reserva.confirmadaCompraEn);
      if (!yaConfirmo) botonAccion(esVendedor ? 'Confirmar entrega' : 'Confirmar recepción', 'confirmar_intercambio',
        () => void gestionarReserva(reserva, 'confirmar_intercambio'));
      else if (reserva.confirmadaCompraEn && reserva.confirmadaVentaEn) {
        el('reservation-action-status').textContent = 'Ambas partes confirmaron el intercambio.';
      } else el('reservation-action-status').textContent = 'Tu confirmación está registrada; falta la de la otra parte.';
    }
  }

  function renderCalificacion(reserva, capturada) {
    const listo = reserva.estado === 'completada' && Boolean(reserva.confirmadaCompraEn) && Boolean(reserva.confirmadaVentaEn);
    if (!listo) return;
    if (!estado.evaluacionesDisponibles) {
      el('reservation-action-status').textContent = 'No se pudo comprobar si ya calificaste; vuelve a cargar antes de enviar una calificación.';
      return;
    }
    const yaCalifico = estado.evaluaciones.some(item => item.reservaId === reserva.id && item.autorId === capturada.id);
    if (yaCalifico) {
      el('reservation-action-status').textContent = 'Calificación enviada.';
      return;
    }
    el('rating-form').hidden = false;
  }

  async function refrescarDatosReserva(id, capturada) {
    const conversacionSeleccionada = estado.conversacionId;
    const reservaSeleccionada = estado.reservaId;
    const [reservas, evaluaciones] = await Promise.all([
      consultarMisReservas(), consultarMisEvaluaciones({ limite: 50 }),
    ]);
    if (!await comprobarIdentidadActual(capturada) || !vigente(capturada)) return false;
    if (!reservas?.ok) return false;
    estado.reservas = reservas.datos;
    if (evaluaciones?.ok && Array.isArray(evaluaciones.datos)) {
      estado.evaluacionesDisponibles = true; estado.evaluaciones = evaluaciones.datos;
    }
    if (estado.conversacionId === conversacionSeleccionada && estado.reservaId === reservaSeleccionada) {
      const conversacion = estado.conversaciones.find(item => item.id === estado.conversacionId);
      if (conversacion) estado.reservaId = reservaDeInteraccion(conversacion)?.id || null;
    }
    const actualizada = estado.reservas.find(item => item.id === id);
    if (actualizada) {
      try {
        const articulo = await consultarArticuloPorId(actualizada.articuloId);
        if (vigente(capturada) && articulo?.ok) {
          estado.articulos.set(actualizada.articuloId, articulo.datos);
          estado.erroresArticulos.delete(actualizada.articuloId);
        }
      } catch { /* El dato anterior sigue visible hasta una consulta satisfactoria. */ }
    }
    if (!vigente(capturada) || !await comprobarIdentidadActual(capturada)) return false;
    renderListas();
    if (estado.conversacionId === conversacionSeleccionada
      && (estado.reservaId === reservaSeleccionada || estado.reservaId === id)) await renderDetalle();
    return true;
  }

  async function gestionarReserva(reserva, accion) {
    if (estado.accionOcupada || !estado.identidad) return;
    const capturada = estado.identidad;
    const conversacionSeleccionada = estado.conversacionId;
    const seleccionVigente = () => vigente(capturada) && estado.conversacionId === conversacionSeleccionada
      && (estado.reservaId === reserva.id || estado.reservas.some(item => item.id === reserva.id && item.conversacionId === conversacionSeleccionada));
    estado.accionOcupada = true; el('reservation-action-status').textContent = 'Actualizando la reserva…';
    for (const boton of el('reservation-actions').querySelectorAll('button')) boton.disabled = true;
    try {
      if (!await comprobarIdentidadActual(capturada)) return;
      const respuesta = await gestionarMiReserva({ id: reserva.id, versionEsperada: reserva.version, accion }, { actorEsperado: capturada.id });
      if (!vigente(capturada)) return;
      if (!await comprobarIdentidadActual(capturada)) return;
      if (!respuesta?.ok) {
        const mensaje = resultadoError(respuesta, 'No se pudo actualizar la reserva.');
        await refrescarDatosReserva(reserva.id, capturada);
        if (seleccionVigente()) el('reservation-action-status').textContent = mensaje;
        return;
      }
      const recargado = await refrescarDatosReserva(reserva.id, capturada);
      if (recargado && seleccionVigente()) el('reservation-action-status').textContent = 'Reserva actualizada.';
      else if (seleccionVigente()) el('reservation-action-status').textContent = 'El cambio se confirmó; estamos recuperando el estado actual.';
    } catch { if (seleccionVigente()) el('reservation-action-status').textContent = 'No se pudo actualizar la reserva. Consulta el estado antes de reintentar.'; }
    finally {
      estado.accionOcupada = false;
      if (seleccionVigente()) {
        const mensaje = el('reservation-action-status').textContent;
        await renderDetalle();
        if (seleccionVigente()) el('reservation-action-status').textContent = mensaje;
      }
      if (estado.reconciliacionPendiente && vigente(capturada)) void reconciliarInteracciones();
    }
  }

  async function actualizarLugar(reserva, { lugarId = null, lugarNombre = null, referencia = null, entregaEn = null, accion = 'proponer' } = {}) {
    if (estado.accionOcupada || !estado.identidad) return;
    const capturada = estado.identidad;
    const conversacionSeleccionada = estado.conversacionId;
    const seleccionVigente = () => vigente(capturada) && estado.conversacionId === conversacionSeleccionada
      && estado.reservaId === reserva.id;
    estado.accionOcupada = true;
    for (const boton of el('reservation-actions').querySelectorAll('button')) boton.disabled = true;
    el('meeting-place-submit').disabled = true;
    el('meeting-place-status').textContent = 'Actualizando la propuesta…';
    try {
      if (!await comprobarIdentidadActual(capturada)) return;
      const respuesta = await acordarEntregaMiReserva({ id: reserva.id, versionEsperada: reserva.version,
        lugarId, lugarNombre, referencia, entregaEn, accion }, { actorEsperado: capturada.id });
      if (!vigente(capturada) || !await comprobarIdentidadActual(capturada)) return;
      if (!respuesta?.ok) {
        const mensaje = resultadoError(respuesta, 'No se pudo actualizar la propuesta.');
        await refrescarDatosReserva(reserva.id, capturada);
        if (seleccionVigente()) el('meeting-place-status').textContent = mensaje;
        return;
      }
      await refrescarDatosReserva(reserva.id, capturada);
      if (seleccionVigente()) el('meeting-place-status').textContent = ({
        propuesta: 'Propuesta enviada. Esperando respuesta.', modificada: 'Propuesta modificada. Esperando respuesta.',
        contrapropuesta: 'Contrapropuesta enviada. Esperando respuesta.', aceptada: 'Entrega acordada.',
        rechazada: 'Propuesta rechazada. Pueden enviar otra.', retirada: 'Propuesta retirada. Pueden enviar otra.',
      })[respuesta.datos.accion] || 'Propuesta actualizada.';
    } catch { if (seleccionVigente()) el('meeting-place-status').textContent = 'No se pudo actualizar la propuesta.'; }
    finally {
      estado.accionOcupada = false;
      if (seleccionVigente()) {
        const mensaje = el('meeting-place-status').textContent;
        await renderDetalle();
        if (seleccionVigente()) el('meeting-place-status').textContent = mensaje;
      }
      if (estado.reconciliacionPendiente && vigente(capturada)) void reconciliarInteracciones();
    }
  }

  async function crearReservaDesdeConversacion(articulo, conversacion) {
    if (estado.accionOcupada || !estado.identidad || conversacion.compradorId !== estado.identidad.id
      || conversacion.vendedorId === estado.identidad.id || articulo.estado !== 'disponible') return;
    const capturada = estado.identidad;
    const seleccionVigente = () => vigente(capturada) && estado.conversacionId === conversacion.id;
    estado.accionOcupada = true; el('reservation-action-status').textContent = 'Solicitando reserva al servicio…';
    for (const boton of el('reservation-actions').querySelectorAll('button')) boton.disabled = true;
    try {
      if (!await comprobarIdentidadActual(capturada)) return;
      const respuesta = await crearMiReserva({ articuloId: articulo.id, versionArticulo: articulo.version }, { actorEsperado: capturada.id });
      if (!vigente(capturada) || !await comprobarIdentidadActual(capturada)) return;
      const reserva = respuesta?.datos;
      if (!respuesta?.ok || !esId(reserva?.id) || !esId(reserva?.conversacionId)
        || reserva.conversacionId.toLowerCase() !== conversacion.id.toLowerCase()
        || !esId(reserva?.articuloId)
        || !esId(reserva?.compradorId) || !esId(reserva?.vendedorId)
        || reserva.articuloId.toLowerCase() !== articulo.id.toLowerCase()
        || reserva.compradorId.toLowerCase() !== capturada.id.toLowerCase()
        || reserva.vendedorId.toLowerCase() !== conversacion.vendedorId.toLowerCase()
        || reserva.estado !== 'pendiente' || reserva.version !== 1) {
        const mensaje = resultadoError(respuesta, 'No se confirmó la reserva.');
        if (respuesta?.error?.codigo === 'CONFLICTO') {
          await refrescarDatosReserva(null, capturada);
          const actualizado = await consultarArticuloPorId(articulo.id);
          if (seleccionVigente() && actualizado?.ok) estado.articulos.set(articulo.id, actualizado.datos);
          if (seleccionVigente()) await renderDetalle();
        }
        if (seleccionVigente()) el('reservation-action-status').textContent = mensaje;
        return;
      }
      estado.reservas.unshift(respuesta.datos);
      estado.reservaId = respuesta.datos.id;
      await cargarMetadatos(capturada, [], [respuesta.datos]);
      const recargada = await refrescarDatosReserva(respuesta.datos.id, capturada);
      if (!recargada) { renderListas(); await renderDetalle(); }
      if (seleccionVigente()) el('reservation-action-status').textContent = recargada
        ? 'Solicitud de reserva registrada. Pendiente de respuesta del vendedor.'
        : 'Solicitud de reserva registrada. Pendiente de respuesta del vendedor. No se pudo actualizar la vista; vuelve a consultar antes de repetirla.';
      setModo('chat', { reservaId: respuesta.datos.id, conversacionId: conversacion.id });
    } catch { if (vigente(capturada)) el('reservation-action-status').textContent = 'No se pudo confirmar la reserva. Consulta tus reservas antes de intentarlo otra vez.'; }
    finally {
      estado.accionOcupada = false;
      if (seleccionVigente()) {
        const mensaje = el('reservation-action-status').textContent;
        await renderDetalle();
        if (seleccionVigente()) el('reservation-action-status').textContent = mensaje;
      }
      if (estado.reconciliacionPendiente && vigente(capturada)) void reconciliarInteracciones();
    }
  }

  async function abrirConversacionRelacionada(id) {
    if (!esId(id) || !estado.identidad) return;
    if (!await comprobarIdentidadActual(estado.identidad)) return;
    if (estado.conversacionId === id.toLowerCase() && !el('chat-content').hidden) {
      setModo('chat', { conversacionId: id.toLowerCase(), reservaId: estado.reservaId });
      return;
    }
    const conversacion = await buscarConversacion(id.toLowerCase(), estado.identidad);
    if (!conversacion) { el('reservation-action-status').textContent = 'La conversación asociada no aparece en tus conversaciones autorizadas.'; return; }
    await seleccionarConversacion(conversacion.id);
  }

  async function enviarCalificacion(evento) {
    evento.preventDefault();
    const reserva = estado.reservas.find(item => item.id === estado.reservaId), capturada = estado.identidad;
    if (!reserva || !capturada || estado.accionOcupada || !estado.evaluacionesDisponibles
      || reserva.estado !== 'completada' || !reserva.confirmadaCompraEn || !reserva.confirmadaVentaEn) return;
    const estrellas = Number(el('rating-stars').value);
    const comentario = el('rating-comment').value.trim() || null;
    if (!Number.isInteger(estrellas) || estrellas < 1 || estrellas > 5) {
      el('reservation-action-status').textContent = 'Selecciona una calificación de 1 a 5 estrellas.'; return;
    }
    if (estado.evaluaciones.some(item => item.reservaId === reserva.id && item.autorId === capturada.id)) {
      el('reservation-action-status').textContent = 'Ya existe una calificación tuya para este intercambio.'; return;
    }
    estado.accionOcupada = true; el('rating-submit').disabled = true;
    el('reservation-action-status').textContent = 'Enviando calificación…';
    try {
      if (!await comprobarIdentidadActual(capturada)) return;
      const respuesta = await calificarMiIntercambio({ reservaId: reserva.id, estrellas, comentario }, { actorEsperado: capturada.id });
      if (!vigente(capturada) || !await comprobarIdentidadActual(capturada)) return;
      if (!respuesta?.ok) {
        const mensaje = resultadoError(respuesta, 'No se pudo guardar la calificación.');
        if (respuesta?.error?.codigo === 'CONFLICTO') await refrescarDatosReserva(reserva.id, capturada);
        if (vigente(capturada)) el('reservation-action-status').textContent = mensaje;
        return;
      }
      await refrescarDatosReserva(reserva.id, capturada);
      if (vigente(capturada)) el('reservation-action-status').textContent = 'El servicio confirmó tu calificación.';
    } catch { if (vigente(capturada)) el('reservation-action-status').textContent = 'No se pudo confirmar la calificación.'; }
    finally { estado.accionOcupada = false; el('rating-submit').disabled = false; }
  }

  async function seleccionarReserva(id, { push = true, modo = 'detalle' } = {}) {
    if (!esId(id) || !estado.identidad) return;
    const reserva = estado.reservas.find(item => item.id === id.toLowerCase());
    if (!reserva) return;
    estado.reservaId = reserva.id;
    let conversacionId = null;
    if (reserva.conversacionId) {
      const encontrada = await buscarConversacion(reserva.conversacionId, estado.identidad);
      if (encontrada) conversacionId = encontrada.id;
    }
    if (conversacionId) await seleccionarConversacion(conversacionId, { push: false, modo });
    else {
      desmontarChat(); estado.conversacionId = null; estado.reservaId = reserva.id;
      el('chat-empty').hidden = false; el('chat-content').hidden = true;
      el('chat-empty').querySelector('p').textContent = reserva.conversacionId
        ? 'No se pudo cargar la conversación vinculada desde tus interacciones.'
        : 'Esta reserva no tiene una conversación vinculada.';
      if (push) setModo(modo, { reservaId: reserva.id, conversacionId: null });
      else setModo(modo, { push: false, replace: true, reservaId: reserva.id, conversacionId: null });
    }
    renderListas(); await renderDetalle();
  }

  el('conversation-more').addEventListener('click', async () => {
    const button = el('conversation-more'); button.disabled = true;
    const capturada = estado.identidad;
    try { await fetchPaginaConversaciones(capturada); }
    catch { mostrarErrorGlobal('No se pudieron cargar más conversaciones.'); }
    finally { button.disabled = false; }
  });
  el('reservation-retry').addEventListener('click', () => { if (estado.identidad) void cargarListas(); else void aplicarIdentidad(); });
  el('messages-older').addEventListener('click', () => void cargarMensajesAnteriores());
  el('message-form').addEventListener('submit', event => { event.preventDefault(); void enviarMensaje(false); });
  el('message-retry').addEventListener('click', () => void enviarMensaje(true));
  el('meeting-place-form').addEventListener('submit', event => {
    event.preventDefault();
    const reserva = estado.reservas.find(item => item.id === estado.reservaId);
    const lugarId = el('meeting-place-select').value || null;
    const lugarNombre = el('meeting-place-custom').value.trim() || null;
    const referencia = el('meeting-place-reference').value.trim() || null;
    const fechaLocal = el('meeting-place-date').value;
    const fecha = new Date(`${fechaLocal}:00-05:00`);
    if (!reserva || !Number.isFinite(fecha.getTime()) || (lugarId && (lugarNombre || referencia))
      || (!lugarId && (!lugarNombre || !referencia))) {
      el('meeting-place-status').textContent = 'Indica fecha, lugar y referencia de una zona pública.';
      return;
    }
    void actualizarLugar(reserva, { lugarId, lugarNombre, referencia, entregaEn: fecha.toISOString(),
      accion: reserva.puntoEncuentro?.estado === 'propuesto'
        ? reserva.puntoEncuentro.propuestoPor === estado.identidad?.id ? 'modificar' : 'contraproponer'
        : 'proponer' });
  });
  el('rating-form').addEventListener('submit', enviarCalificacion);
  el('chat-back').addEventListener('click', () => {
    if (history.state?.campusloopReservas && history.state.pushed) history.back();
    else { estado.conversacionId = null; desmontarChat(); setModo('list', { push: false, replace: true, conversacionId: null, reservaId: null }); }
  });
  el('chat-view-reservation').addEventListener('click', () => {
    if (!estado.conversacionId) return;
    setModo('detalle');
  });
  el('detail-back').addEventListener('click', () => {
    if (history.state?.campusloopReservas && history.state.pushed && history.state.anterior === 'chat') history.back();
    else if (estado.conversacionId) setModo('chat', { push: false, replace: true });
    else setModo('list', { push: false, replace: true });
  });

  async function restaurarHistorial(entry) {
    if (!entry?.campusloopReservas) return;
    const capturada = estado.identidad;
    if (!capturada) return;
    if (entry.conversacionId && esId(entry.conversacionId)) {
      const conversacion = await buscarConversacion(entry.conversacionId, capturada);
      if (conversacion && vigente(capturada)) await seleccionarConversacion(conversacion.id, { push: false, modo: entry.modo || 'chat' });
      return;
    }
    if (entry.reservaId && esId(entry.reservaId)) {
      await seleccionarReserva(entry.reservaId, { push: false, modo: entry.modo || 'detalle' }); return;
    }
    estado.conversacionId = null; estado.reservaId = null; desmontarChat();
    el('chat-empty').hidden = false; el('chat-content').hidden = true;
    el('chat-empty').querySelector('p').textContent = 'Selecciona una conversación para consultar sus mensajes.';
    el('reservation-detail-empty').hidden = false; el('reservation-detail-content').hidden = true;
    renderListas(); setModo(entry.modo || 'list', { push: false, replace: true, conversacionId: null, reservaId: null });
    el('reservation-list-title').focus();
  }

  window.addEventListener('popstate', event => { void restaurarHistorial(event.state); });
  window.addEventListener('pagehide', () => {
    estado.cerrada = true; invalidaOperaciones(); limpiarPrivado(); estado.cancelarAuth?.(); estado.cancelarAuth = null;
  });
  window.addEventListener('pageshow', evento => {
    if (!evento.persisted) return;
    estado.cerrada = false; estado.cancelarAuth = escucharCambiosAuth(() => { void aplicarIdentidad(); });
    void aplicarIdentidad(undefined, true);
  });

  history.replaceState({ campusloopReservas: true, pushed: false, modo: 'list', conversacionId: null, reservaId: null }, '', location.href);
  estado.cancelarAuth = escucharCambiosAuth(() => { void aplicarIdentidad(); });
  void aplicarIdentidad();
}
