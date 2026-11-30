import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { consultarMiPerfil, actualizarMiPerfil } from './perfiles.js';
import { consultarUniversidades, consultarCampus, consultarCampusPorId } from './directorios.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const panel = document.getElementById('cuenta-edicion');

if (panel) {
  const form = document.getElementById('cuenta-edicion-form');
  const nombre = document.getElementById('cuenta-edicion-nombre');
  const universidad = document.getElementById('cuenta-edicion-universidad');
  const campus = document.getElementById('cuenta-edicion-campus');
  const estado = document.getElementById('cuenta-edicion-estado');
  let actor = null;
  let perfil = null;
  let turno = 0;
  let turnoCampus = 0;
  let ocupado = false;
  let activo = true;

  const igual = (a, b) => a?.id === b?.id && a?.sesionId === b?.sesionId;
  async function identidad() {
    const r = await obtenerUsuarioActual({ verificarSesionMemoria: true });
    const u = r?.datos;
    return r?.ok && typeof u?.id === 'string' && UUID.test(u.id)
      && typeof u?.sesionId === 'string' && UUID.test(u.sesionId)
      ? { id: u.id.toLowerCase(), sesionId: u.sesionId.toLowerCase() } : null;
  }
  function opciones(select, filas, inicial) {
    select.replaceChildren();
    const vacia = new Option(inicial, '');
    select.append(vacia);
    for (const fila of filas) select.append(new Option(fila.nombre, fila.id));
  }
  async function cargarCampus(universidadId, seleccion = '') {
    const secuencia = ++turnoCampus;
    opciones(campus, [], 'Cargando campus…');
    campus.disabled = true;
    if (!UUID.test(universidadId)) {
      opciones(campus, [], 'Selecciona una universidad primero');
      return;
    }
    const r = await consultarCampus(universidadId);
    if (!activo || secuencia !== turnoCampus || universidad.value !== universidadId) return;
    if (!r?.ok || !Array.isArray(r.datos)) {
      estado.textContent = 'No se pudieron cargar los campus. Selecciona la universidad otra vez.';
      opciones(campus, [], 'Campus no disponibles');
      return;
    }
    opciones(campus, r.datos, 'Selecciona un campus');
    campus.disabled = r.datos.length === 0;
    if (r.datos.some(item => item.id === seleccion)) campus.value = seleccion;
  }
  async function cargar() {
    const secuencia = ++turno;
    panel.hidden = true;
    panel.open = false;
    actor = null;
    perfil = null;
    const actual = await identidad();
    if (!activo || secuencia !== turno || !actual) return;
    const [p, universidades] = await Promise.all([consultarMiPerfil(), consultarUniversidades()]);
    const vigente = await identidad();
    if (!activo || secuencia !== turno || !igual(actual, vigente)) return;
    if (!p?.ok || p.datos?.id !== actual.id || !Number.isSafeInteger(p.datos.version)
      || !universidades?.ok || !Array.isArray(universidades.datos)) return;
    actor = actual;
    perfil = p.datos;
    nombre.value = perfil.nombreVisible || '';
    opciones(universidad, universidades.datos, 'Selecciona una universidad');
    panel.hidden = false;
    estado.textContent = perfil.campusId
      ? '' : 'Completa tu nombre y campus para solicitar el perfil vendedor.';
    if (perfil.campusId) {
      const campusActual = await consultarCampusPorId(perfil.campusId);
      const posterior = await identidad();
      if (!activo || secuencia !== turno || !igual(actual, posterior)) return;
      const fila = campusActual?.ok ? campusActual.datos?.[0] : null;
      if (fila && universidades.datos.some(item => item.id === fila.universidadId)) {
        universidad.value = fila.universidadId;
        await cargarCampus(fila.universidadId, perfil.campusId);
      }
    }
  }
  universidad.addEventListener('change', () => { void cargarCampus(universidad.value); });
  form.addEventListener('submit', async evento => {
    evento.preventDefault();
    if (ocupado || !actor || !perfil) return;
    const capturada = actor;
    const secuencia = turno;
    const nombreNuevo = nombre.value.trim();
    const universidadId = universidad.value;
    const campusId = campus.value;
    if (nombreNuevo.length < 2 || nombreNuevo.length > 100 || !UUID.test(universidadId)
      || !UUID.test(campusId) || campus.disabled) {
      estado.textContent = 'Revisa el nombre, la universidad y el campus.';
      return;
    }
    if (!igual(capturada, await identidad())) { void cargar(); return; }
    ocupado = true;
    const boton = form.querySelector('button[type="submit"]');
    boton.disabled = true;
    estado.textContent = 'Guardando perfil…';
    try {
      const resultado = await actualizarMiPerfil({ nombreVisible: nombreNuevo, universidadId, campusId,
        versionEsperada: perfil.version }, { actorEsperado: capturada.id });
      if (!activo || secuencia !== turno || !igual(capturada, await identidad())) return;
      if (!resultado?.ok || resultado.error !== null || resultado.datos?.id !== capturada.id) {
        estado.textContent = resultado?.error?.codigo === 'CONFLICTO'
          ? 'El perfil cambió. Recarga Mi cuenta antes de guardar otra vez.'
          : 'No se pudo guardar el perfil. Comprueba tu sesión y los datos.';
        return;
      }
      perfil = resultado.datos;
      document.getElementById('account-name').textContent = perfil.nombreVisible;
      const seleccion = campus.selectedOptions[0]?.textContent || '';
      const institucion = universidad.selectedOptions[0]?.textContent || '';
      document.getElementById('cuenta-universidad').textContent = [institucion, seleccion].filter(Boolean).join(' · ');
      estado.textContent = 'Perfil guardado por el servicio.';
      document.dispatchEvent(new Event('campusloop:perfil-actualizado'));
    } catch { if (activo && secuencia === turno) estado.textContent = 'No se pudo guardar el perfil. Inténtalo de nuevo.'; }
    finally { ocupado = false; if (activo && secuencia === turno) boton.disabled = false; }
  });
  let detenerAuth = null;
  function conectar() {
    detenerAuth = escucharCambiosAuth(() => {
      queueMicrotask(async () => {
        const actual = await identidad();
        if (activo && !igual(actual, actor)) void cargar();
      });
    });
    void cargar();
  }
  window.addEventListener('pagehide', () => {
    activo = false;
    turno++;
    turnoCampus++;
    actor = null;
    perfil = null;
    panel.hidden = true;
    nombre.value = '';
    detenerAuth?.();
    detenerAuth = null;
  });
  window.addEventListener('pageshow', evento => {
    if (evento.persisted) { activo = true; conectar(); }
  });
  conectar();
}
