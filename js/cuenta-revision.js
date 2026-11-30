import { obtenerUsuarioActual, requerirAutenticacion, escucharCambiosAuth } from './auth.js';
import { consultarSolicitudesRevision, decidirSolicitudVendedor } from './operaciones-tb4.js';
import { CONFIGURACION_PUBLICA } from './config-publica.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sesionIgual = (a, b) => a?.id === b?.id && a?.sesionId === b?.sesionId;
const $ = id => document.getElementById(id);
const nodo = (tag, texto = '') => { const e = document.createElement(tag); e.textContent = texto; return e; };

async function identidad() {
  const r = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  if (!r?.ok || typeof r.datos?.id !== 'string' || !UUID.test(r.datos.id)
    || typeof r.datos?.sesionId !== 'string' || !UUID.test(r.datos.sesionId)) return null;
  const correoR = await requerirAutenticacion();
  const vigente = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  if (!correoR?.ok || correoR.datos?.estado !== 'AUTENTICADO'
    || correoR.datos.usuario?.id !== r.datos.id || !vigente?.ok
    || vigente.datos?.id !== r.datos.id || vigente.datos?.sesionId !== r.datos.sesionId) return null;
  return { id: r.datos.id.toLowerCase(), sesionId: r.datos.sesionId.toLowerCase(),
    correo: typeof correoR.datos.usuario.correo === 'string' ? correoR.datos.usuario.correo.trim().toLowerCase() : '' };
}

function solicitudValida(s) {
  return s && typeof s === 'object' && !Array.isArray(s) && typeof s.id === 'string' && UUID.test(s.id)
    && (s.solicitanteId === undefined || (typeof s.solicitanteId === 'string' && UUID.test(s.solicitanteId)))
    && (s.nombreSolicitante === undefined || s.nombreSolicitante === null || typeof s.nombreSolicitante === 'string')
    && (s.correoSolicitante === undefined || s.correoSolicitante === null || (typeof s.correoSolicitante === 'string'
      && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.correoSolicitante)))
    && s.estado === 'pendiente' && Number.isSafeInteger(s.version) && s.version > 0
    && typeof s.tieneExperiencia === 'boolean' && typeof s.normasVersion === 'string'
    && typeof s.enviadaEn === 'string' && Number.isFinite(Date.parse(s.enviadaEn))
    && typeof s.responderAntesDe === 'string' && Number.isFinite(Date.parse(s.responderAntesDe))
    && (s.motivoDecision === null || typeof s.motivoDecision === 'string')
    && (s.campusIdAlEnviar === null || (typeof s.campusIdAlEnviar === 'string' && UUID.test(s.campusIdAlEnviar)));
}

function montar() {
  const panel = $('cuenta-revision');
  const lista = $('cuenta-revision-lista');
  const estado = $('cuenta-revision-estado');
  const aviso = $('cuenta-revision-aviso');
  const contador = $('cuenta-revision-contador');
  const actualizar = $('cuenta-revision-actualizar');
  const mas = $('cuenta-revision-mas');
  if (!panel || !lista || !estado || !aviso || !contador || !actualizar || !mas) return;

  let actor = null, turno = 0, revisionAuth = 0, epocaDecision = 0;
  let cursor = null, paginas = 0, consultando = false, decidiendo = false, refrescoPendiente = false;
  let activo = true, detenerAuth = null, temporizador = null;
  const tarjetas = new Map();
  const fecha = valor => new Date(valor).toLocaleString('es-PE');
  const iniciales = nombre => {
    const palabras = (nombre || '').trim().split(/\s+/).filter(Boolean);
    return palabras.length ? (palabras[0][0] + (palabras.length > 1 ? palabras.at(-1)[0] : '')).toUpperCase() : '?';
  };
  const actualizarContador = () => {
    const cantidad = tarjetas.size;
    const texto = cantidad + (cursor ? ' pendientes mostradas' : cantidad === 1 ? ' pendiente' : ' pendientes');
    const mensaje = cantidad ? '' : 'No hay solicitudes pendientes.';
    if (contador.textContent !== texto) contador.textContent = texto;
    if (estado.textContent !== mensaje) estado.textContent = mensaje;
  };
  const limpiar = () => {
    turno++;
    actor = null; cursor = null; paginas = 0; consultando = false; decidiendo = false; refrescoPendiente = false;
    tarjetas.clear(); lista.replaceChildren(); mas.hidden = true; panel.hidden = true;
    contador.textContent = '0 pendientes'; estado.textContent = ''; aviso.textContent = '';
  };
  const vigente = async (capturada, idTurno) => {
    if (!activo || idTurno !== turno) return false;
    const actual = await identidad();
    return activo && idTurno === turno && sesionIgual(capturada, actual);
  };

  function actualizarTarjeta(registro, solicitud) {
    if (JSON.stringify(registro.solicitud) === JSON.stringify(solicitud)) return;
    if (registro.bloqueada && solicitud.version !== registro.solicitud.version) {
      registro.bloqueada = false;
      registro.botones.forEach(b => { b.disabled = false; });
      registro.avisoTarjeta.textContent = 'La solicitud cambió. Revisa sus datos antes de decidir.';
    }
    registro.solicitud = solicitud;
    const nombre = solicitud.nombreSolicitante?.trim() || 'Nombre no disponible en el perfil';
    registro.nombre.textContent = nombre;
    registro.avatar.textContent = iniciales(solicitud.nombreSolicitante);
    registro.correo.textContent = solicitud.correoSolicitante || '';
    registro.correo.hidden = !solicitud.correoSolicitante;
    registro.experiencia.textContent = solicitud.tieneExperiencia ? 'Sí' : 'No';
    registro.normas.textContent = solicitud.normasVersion;
    registro.enviada.textContent = fecha(solicitud.enviadaEn);
    registro.plazo.textContent = fecha(solicitud.responderAntesDe);
  }

  function crearTarjeta(solicitud, capturada, idTurno) {
    const item = nodo('article'); item.className = 'account-review-request';
    const cabecera = nodo('div'); cabecera.className = 'account-review-request-header';
    const avatar = nodo('span', iniciales(solicitud.nombreSolicitante));
    avatar.className = 'account-review-avatar'; avatar.setAttribute('aria-hidden', 'true');
    const identidadVisible = nodo('div'); identidadVisible.className = 'account-review-person';
    const nombre = nodo('h3', solicitud.nombreSolicitante?.trim() || 'Nombre no disponible en el perfil');
    const correo = nodo('p', solicitud.correoSolicitante || ''); correo.hidden = !solicitud.correoSolicitante;
    identidadVisible.append(nombre, correo);
    const etiqueta = nodo('span', 'Pendiente'); etiqueta.className = 'account-review-badge';
    cabecera.append(avatar, identidadVisible, etiqueta);
    const datos = nodo('dl'); datos.className = 'account-review-data';
    const campo = (titulo, valor) => {
      const fila = nodo('div'); fila.append(nodo('dt', titulo), nodo('dd', valor)); datos.append(fila);
      return fila.lastElementChild;
    };
    const experiencia = campo('Experiencia vendiendo', solicitud.tieneExperiencia ? 'Sí' : 'No');
    const normas = campo('Normas aceptadas', solicitud.normasVersion);
    const enviada = campo('Fecha de envío', fecha(solicitud.enviadaEn));
    const plazo = campo('Fecha límite de revisión', fecha(solicitud.responderAntesDe));
    const etiquetaMotivo = nodo('label', 'Motivo de la decisión');
    const motivo = document.createElement('textarea');
    motivo.id = 'motivo-revision-' + solicitud.id;
    motivo.maxLength = 1000; motivo.rows = 4;
    motivo.placeholder = 'Escribe el motivo de la aprobación o rechazo...';
    etiquetaMotivo.htmlFor = motivo.id;
    const caracteres = nodo('p', '0/1000'); caracteres.className = 'account-review-counter';
    motivo.addEventListener('input', () => { caracteres.textContent = motivo.value.length + '/1000'; });
    const avisoTarjeta = nodo('p'); avisoTarjeta.className = 'account-review-feedback';
    avisoTarjeta.setAttribute('role', 'status'); avisoTarjeta.setAttribute('aria-live', 'polite');
    const acciones = nodo('div'); acciones.className = 'account-review-actions';
    const botones = [];
    for (const decision of ['aprobado', 'rechazado']) {
      const boton = nodo('button');
      boton.type = 'button';
      boton.className = decision === 'aprobado'
        ? 'button account-review-approve' : 'button account-review-reject';
      const icono = nodo('span', decision === 'aprobado' ? '✓' : '×');
      icono.setAttribute('aria-hidden', 'true');
      boton.append(icono, nodo('span', decision === 'aprobado' ? 'Aprobar solicitud' : 'Rechazar solicitud'));
      boton.addEventListener('click', () => { void decidir(registro, decision, capturada, idTurno); });
      botones.push(boton); acciones.append(boton);
    }
    item.append(cabecera, datos, etiquetaMotivo, motivo, caracteres, acciones, avisoTarjeta);
    const registro = { solicitud, item, avatar, nombre, correo, experiencia, normas, enviada, plazo,
      motivo, avisoTarjeta, botones, bloqueada: false };
    return registro;
  }

  function reconciliar(filas, capturada, idTurno, ampliar) {
    const presentes = new Set(filas.map(s => s.id));
    if (!ampliar) {
      let retiradas = 0;
      for (const [id, registro] of tarjetas) {
        if (presentes.has(id)) continue;
        if (registro.item.contains(document.activeElement)) actualizar.focus();
        registro.item.remove(); tarjetas.delete(id); retiradas++;
      }
      if (retiradas) aviso.textContent = retiradas === 1
        ? 'Una solicitud ya no está pendiente; se retiró de la lista.'
        : 'Algunas solicitudes ya no están pendientes; se retiraron de la lista.';
    }
    for (let i = 0; i < filas.length; i++) {
      const solicitud = filas[i];
      const existente = tarjetas.get(solicitud.id);
      if (existente) { actualizarTarjeta(existente, solicitud); continue; }
      const registro = crearTarjeta(solicitud, capturada, idTurno);
      tarjetas.set(solicitud.id, registro);
      const siguiente = filas.slice(i + 1).map(s => tarjetas.get(s.id)?.item).find(Boolean);
      lista.insertBefore(registro.item, siguiente || null);
    }
  }

  async function cargar({ ampliar = false, periodica = false } = {}) {
    if (!activo || decidiendo || (ampliar && !cursor)) return;
    if (consultando) { if (!periodica) refrescoPendiente = true; return; }
    const idTurno = turno;
    const epoca = epocaDecision;
    consultando = true;
    if (!periodica) { actualizar.disabled = true; mas.disabled = true; }
    if (!actor) estado.textContent = 'Consultando solicitudes…';
    try {
      const capturada = await identidad();
      if (!activo || idTurno !== turno) return;
      if (!capturada || (CONFIGURACION_PUBLICA.demoAcademica && CONFIGURACION_PUBLICA.demoRevisorEmail
        && capturada.correo !== CONFIGURACION_PUBLICA.demoRevisorEmail)) { limpiar(); return; }
      if (actor && !sesionIgual(actor, capturada)) { limpiar(); return; }
      const cantidadPaginas = ampliar ? 1 : Math.max(1, paginas);
      let siguiente = ampliar ? cursor : null;
      const filas = [];
      let consultadas = 0;
      for (let i = 0; i < cantidadPaginas; i++) {
        const r = await consultarSolicitudesRevision({ limite: 20, cursor: siguiente });
        if (!activo || idTurno !== turno || epoca !== epocaDecision || decidiendo) return;
        if (!r?.ok || r.error !== null || !Array.isArray(r.datos)
          || r.datos.some(s => !solicitudValida(s))) throw new Error('CONSULTA');
        filas.push(...r.datos);
        consultadas++;
        const ultima = r.datos.at(-1);
        siguiente = r.datos.length === 20 && ultima
          ? { responderAntesDe: ultima.responderAntesDe, id: ultima.id } : null;
        if (!siguiente) break;
      }
      if (!await vigente(capturada, idTurno)) { limpiar(); return; }
      if (epoca !== epocaDecision || decidiendo) return;
      actor = capturada; panel.hidden = false;
      reconciliar(filas, capturada, idTurno, ampliar);
      paginas = ampliar ? paginas + 1 : consultadas;
      cursor = siguiente;
      if (mas.hidden !== !cursor) mas.hidden = !cursor;
      actualizarContador();
      if (aviso.dataset.tipo === 'consulta') { aviso.textContent = ''; delete aviso.dataset.tipo; }
    } catch {
      if (activo && idTurno === turno && actor) {
        aviso.textContent = 'No se pudo actualizar la lista. Las solicitudes visibles se conservan.';
        aviso.dataset.tipo = 'consulta';
      }
    } finally {
      if (idTurno === turno) {
        consultando = false; actualizar.disabled = false; mas.disabled = false;
        if (refrescoPendiente && !decidiendo) { refrescoPendiente = false; void cargar(); }
      }
    }
  }

  async function decidir(registro, decision, capturada, idTurno) {
    if (!activo || decidiendo || registro.bloqueada || tarjetas.get(registro.solicitud.id) !== registro) return;
    const texto = registro.motivo.value.trim();
    if (!texto || texto.length > 1000) {
      registro.avisoTarjeta.textContent = 'Escribe el motivo de la decisión (máximo 1000 caracteres).';
      registro.motivo.focus(); return;
    }
    decidiendo = true; epocaDecision++;
    registro.botones.forEach(b => { b.disabled = true; });
    registro.avisoTarjeta.textContent = 'Guardando decisión…';
    try {
      if (!await vigente(capturada, idTurno)) { limpiar(); return; }
      const s = registro.solicitud;
      const r = await decidirSolicitudVendedor(
        { solicitudId: s.id, versionEsperada: s.version, decision, motivo: texto },
        { actorEsperado: capturada.id },
      );
      if (!await vigente(capturada, idTurno)) { limpiar(); return; }
      if (r?.ok && r.error === null && r.datos?.estado === decision && r.datos?.id === s.id
        && Number.isSafeInteger(r.datos.version) && r.datos.version > s.version) {
        tarjetas.delete(s.id); registro.item.remove(); actualizar.focus(); actualizarContador();
        aviso.textContent = decision === 'aprobado' ? 'Solicitud aprobada por el servicio.' : 'Solicitud rechazada por el servicio.';
        delete aviso.dataset.tipo;
        refrescoPendiente = true;
      } else if (r?.error?.codigo === 'CONFLICTO' || r?.error?.codigo === 'SOLICITUD_PENDIENTE') {
        registro.bloqueada = true;
        registro.avisoTarjeta.textContent = 'Esta solicitud ya no está pendiente o cambió. Actualiza la lista antes de decidir.';
        refrescoPendiente = true;
      } else {
        registro.avisoTarjeta.textContent = 'No se pudo confirmar la decisión. El motivo se conserva para reintentar.';
      }
    } catch {
      if (activo && idTurno === turno) registro.avisoTarjeta.textContent =
        'No se pudo confirmar la decisión. El motivo se conserva para reintentar.';
    } finally {
      if (activo && idTurno === turno) {
        decidiendo = false;
        registro.botones.forEach(b => { b.disabled = registro.bloqueada || !registro.item.isConnected; });
        if (refrescoPendiente && !consultando) { refrescoPendiente = false; void cargar(); }
      }
    }
  }

  const onAuth = () => {
    const revision = ++revisionAuth;
    queueMicrotask(async () => {
      try {
        const actual = await identidad();
        if (!activo || revision !== revisionAuth || sesionIgual(actor, actual)) return;
        limpiar();
        if (actual) void cargar();
      } catch {
        if (activo && revision === revisionAuth) limpiar();
      }
    });
  };
  const activar = () => {
    if (!detenerAuth) {
      try { detenerAuth = escucharCambiosAuth(onAuth); } catch { detenerAuth = null; }
    }
    if (temporizador === null) temporizador = window.setInterval(() => {
      if (activo && document.visibilityState !== 'hidden') void cargar({ periodica: true });
    }, 10000);
    void cargar();
  };
  const desactivar = () => {
    activo = false; revisionAuth++;
    detenerAuth?.(); detenerAuth = null;
    if (temporizador !== null) window.clearInterval(temporizador);
    temporizador = null; limpiar();
  };
  actualizar.addEventListener('click', () => { void cargar(); });
  mas.addEventListener('click', () => { void cargar({ ampliar: true }); });
  window.addEventListener('pagehide', desactivar);
  window.addEventListener('pageshow', evento => { if (evento.persisted) { activo = true; activar(); } });
  activar();
}

montar();
