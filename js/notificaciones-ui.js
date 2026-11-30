import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { consultarMiPerfil } from './perfiles.js';
import { obtenerClienteSupabase } from './supabase-cliente.js';
import { consultarMisNotificaciones, marcarNotificacionLeida } from './operaciones-tb4.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const boton = document.querySelector('.home-notifications');

if (boton) {
  let avatarTurno = 0;
  let avatarActorId = null;
  const enlaceCuenta = document.querySelector('.home-account-link');
  const inicialesDe = nombre => typeof nombre === 'string' && nombre.trim()
    ? nombre.trim().split(/\s+/).slice(0, 2).map(parte => parte[0]).join('').toUpperCase() : '';
  function mostrarIniciales(iniciales) {
    const avatar = enlaceCuenta?.querySelector('.avatar');
    if (avatar) avatar.textContent = iniciales;
  }
  function limpiarAvatar() {
    avatarTurno++;
    avatarActorId = null;
    mostrarIniciales('');
  }
  // getSession lee la sesión gestionada por el SDK; esto solo pinta el avatar.
  // Las operaciones y los datos privados siguen verificándose con Auth.
  async function mostrarAvatarDeSesion() {
    const secuencia = ++avatarTurno;
    try {
      const cliente = await obtenerClienteSupabase();
      if (!cliente?.ok || !activo || secuencia !== avatarTurno) return;
      const { data, error } = await cliente.datos.auth.getSession();
      if (!activo || secuencia !== avatarTurno) return;
      const usuario = data?.session?.user;
      if (error || !usuario || usuario.is_anonymous === true || !UUID.test(usuario.id)) {
        limpiarAvatar(); return;
      }
      avatarActorId = usuario.id.toLowerCase();
      let anteriores = '';
      try { anteriores = window.sessionStorage.getItem(`campusloop.avatar-iniciales.v1.${usuario.id.toLowerCase()}`) || ''; }
      catch { /* La caché visual es opcional. */ }
      mostrarIniciales(/^[\p{L}]{1,2}$/u.test(anteriores)
        ? anteriores : inicialesDe(usuario.user_metadata?.campusloop_nombre_visible));
    } catch { if (activo && secuencia === avatarTurno) limpiarAvatar(); }
  }
  const panel = document.createElement('section');
  panel.className = 'home-notifications-panel panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Notificaciones de vendedor');
  const titulo = document.createElement('h2');
  titulo.textContent = 'Notificaciones';
  const estado = document.createElement('p');
  estado.setAttribute('role', 'status');
  estado.setAttribute('aria-live', 'polite');
  const lista = document.createElement('ul');
  panel.append(titulo, estado, lista);
  boton.after(panel);
  boton.disabled = false;
  boton.removeAttribute('aria-disabled');
  boton.removeAttribute('aria-describedby');
  boton.setAttribute('aria-label', 'Abrir notificaciones');
  boton.setAttribute('aria-expanded', 'false');
  let turno = 0;
  let identidadMostrada = null;
  let desuscribir = null;
  let activo = true;
  let temporizador = null;
  let cargando = false;
  let refrescoUrgente = false;
  let firmaLista = null;
  let perfilConsultadoPara = null;
  let marcando = false;

  async function identidad() {
    const r = await obtenerUsuarioActual({ verificarSesionMemoria: true });
    if (r?.error?.codigo === 'NO_AUTORIZADO') return null;
    if (r?.ok !== true) throw new Error('No se pudo verificar la identidad.');
    const u = r?.datos;
    return u === null ? null : typeof u?.id === 'string' && UUID.test(u.id)
      && typeof u?.sesionId === 'string' && UUID.test(u.sesionId)
      ? { id: u.id.toLowerCase(), sesionId: u.sesionId.toLowerCase() } : null;
  }
  const igual = (a, b) => a?.id === b?.id && a?.sesionId === b?.sesionId;
  function limpiar({ conservarAvatar = false } = {}) {
    turno++;
    cargando = false;
    refrescoUrgente = false;
    marcando = false;
    if (!conservarAvatar) limpiarAvatar();
    identidadMostrada = null;
    firmaLista = null;
    perfilConsultadoPara = null;
    lista.replaceChildren();
    panel.hidden = true;
    boton.setAttribute('aria-expanded', 'false');
    boton.removeAttribute('data-pendientes');
  }
  function actualizarIndicador(cantidad) {
    if (cantidad > 0) boton.dataset.pendientes = '1';
    else boton.removeAttribute('data-pendientes');
    boton.setAttribute('aria-label', cantidad > 0
      ? 'Abrir notificaciones; hay avisos sin leer' : 'Abrir notificaciones');
  }
  async function cargar({ urgente = false } = {}) {
    if (!activo || document.visibilityState === 'hidden' || marcando) return;
    if (cargando) { if (urgente) refrescoUrgente = true; return; }
    cargando = true;
    const actual = turno;
    if (!identidadMostrada && !panel.hidden) estado.textContent = 'Consultando notificaciones…';
    try {
    const actor = await identidad();
    if (!activo || actual !== turno) return;
    if (!actor) { limpiar(); return; }
    const claveActor = actor.id + ':' + actor.sesionId;
    const consultarPerfil = perfilConsultadoPara !== claveActor;
    if (consultarPerfil) perfilConsultadoPara = claveActor;
    const [respuesta, sinLeer, perfil] = await Promise.all([
      consultarMisNotificaciones({ limite: 20 }),
      consultarMisNotificaciones({ limite: 1, soloNoLeidas: true }),
      consultarPerfil ? consultarMiPerfil() : Promise.resolve(null),
    ]);
    const vigente = await identidad();
    if (!activo || actual !== turno) return;
    if (!igual(actor, vigente)) { limpiar(); return; }
    if (perfil?.ok && perfil.datos.id === actor.id) {
      avatarTurno++;
      avatarActorId = actor.id;
      const iniciales = inicialesDe(perfil.datos.nombreVisible || 'Estudiante');
      mostrarIniciales(iniciales);
      try { window.sessionStorage.setItem(`campusloop.avatar-iniciales.v1.${actor.id}`, iniciales); }
      catch { /* La caché visual es opcional. */ }
    }
    if (!respuesta?.ok || respuesta.error !== null || !Array.isArray(respuesta.datos)) {
      if (!panel.hidden) estado.textContent = 'No se pudieron actualizar las notificaciones. Se conserva el último estado.';
      return;
    }
    identidadMostrada = actor;
    const firmaNueva = JSON.stringify(respuesta.datos);
    if (sinLeer?.ok && sinLeer.error === null && Array.isArray(sinLeer.datos)) {
      actualizarIndicador(sinLeer.datos.length > 0 ? 1 : 0);
    }
    if (firmaNueva === firmaLista) {
      if (estado.textContent.startsWith('No se pudieron actualizar')) {
        estado.textContent = lista.children.length ? '' : 'Todavía no tienes notificaciones.';
      }
      return;
    }
    firmaLista = firmaNueva;
    lista.replaceChildren();
    for (const aviso of respuesta.datos) {
      if (typeof aviso?.id !== 'string' || !UUID.test(aviso.id)
        || !['aprobado', 'rechazado'].includes(aviso.tipo)
        || typeof aviso.mensaje !== 'string' || aviso.mensaje.length > 300
        || typeof aviso.creadaEn !== 'string' || !Number.isFinite(Date.parse(aviso.creadaEn))) continue;
      const fila = document.createElement('li');
      const encabezado = document.createElement('strong');
      encabezado.textContent = aviso.tipo === 'aprobado'
        ? '¡Tu perfil vendedor ha sido aprobado!' : 'Actualización de tu solicitud de vendedor';
      const texto = document.createElement('p');
      texto.textContent = aviso.tipo === 'aprobado'
        ? 'Tu solicitud fue aprobada. Ya puedes publicar artículos en CampusLoop.' : aviso.mensaje;
      const fecha = document.createElement('small');
      fecha.textContent = new Date(aviso.creadaEn).toLocaleString('es-PE');
      fila.append(encabezado, texto, fecha);
      if (aviso.leidaEn === null) {
        const leer = document.createElement('button');
        leer.type = 'button';
        leer.className = 'button button-outline';
        leer.textContent = 'Marcar como leída';
        leer.addEventListener('click', async () => {
          if (leer.disabled || marcando || !activo || !igual(actor, identidadMostrada)) return;
          marcando = true;
          turno++;
          cargando = false;
          leer.disabled = true;
          const inicio = turno;
          try {
            const antes = await identidad();
            if (!activo || inicio !== turno) return;
            if (!igual(actor, antes)) { limpiar(); return; }
            const r = await marcarNotificacionLeida(aviso.id, { actorEsperado: actor.id });
            const despues = await identidad();
            if (!activo || inicio !== turno) return;
            if (!igual(actor, despues)) { limpiar(); return; }
            if (r?.ok && r.error === null && typeof r.datos === 'string') {
              leer.remove();
              estado.textContent = 'Notificación marcada como leída.';
              firmaLista = null;
            } else {
              leer.disabled = false;
              estado.textContent = 'No se pudo marcar como leída. Reintenta.';
            }
          } catch {
            leer.disabled = false;
            estado.textContent = 'No se pudo marcar como leída. Reintenta.';
          } finally {
            if (inicio === turno) {
              marcando = false;
              void cargar({ urgente: true });
            }
          }
        });
        fila.append(leer);
      }
      lista.append(fila);
    }
    estado.textContent = lista.children.length ? '' : 'Todavía no tienes notificaciones.';
    } catch {
      if (activo && actual === turno && !panel.hidden) estado.textContent =
        'No se pudieron actualizar las notificaciones. Se conserva el último estado.';
    } finally {
      if (actual === turno) {
        cargando = false;
        if (refrescoUrgente && activo) { refrescoUrgente = false; void cargar(); }
      }
    }
  }
  boton.addEventListener('click', () => {
    if (!panel.hidden) { panel.hidden = true; boton.setAttribute('aria-expanded', 'false'); return; }
    panel.hidden = false;
    boton.setAttribute('aria-expanded', 'true');
    void cargar({ urgente: true });
  });
  document.addEventListener('keydown', evento => {
    if (evento.key === 'Escape' && !panel.hidden) {
      panel.hidden = true; boton.setAttribute('aria-expanded', 'false'); boton.focus();
    }
  });
  function conectar() {
    void mostrarAvatarDeSesion();
    desuscribir?.();
    desuscribir = escucharCambiosAuth(() => {
      queueMicrotask(async () => {
        let actual;
        try { actual = await identidad(); }
        catch { return; }
        if (!activo || igual(identidadMostrada, actual)) return;
        limpiar({ conservarAvatar: actual?.id === avatarActorId });
        if (actual) { void mostrarAvatarDeSesion(); void cargar(); }
      });
    });
    if (temporizador === null) temporizador = window.setInterval(() => {
      if (activo && document.visibilityState !== 'hidden') void cargar();
    }, 5000);
    void cargar();
  }
  window.addEventListener('pagehide', () => {
    activo = false; desuscribir?.(); desuscribir = null;
    if (temporizador !== null) window.clearInterval(temporizador);
    temporizador = null; limpiar();
  });
  window.addEventListener('pageshow', evento => {
    if (evento.persisted) { activo = true; conectar(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (activo && document.visibilityState === 'visible') void cargar({ urgente: true });
  });
  window.addEventListener('focus', () => { if (activo) void cargar({ urgente: true }); });
  conectar();
}
