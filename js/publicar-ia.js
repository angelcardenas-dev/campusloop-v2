import { CONFIGURACION_PUBLICA } from './config-publica.js';
import { crearServicioAsistente } from './asistente.js';
import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const boton = document.getElementById('mejorar-descripcion-ia');

if (boton) {
  const titulo = document.getElementById('input-titulo');
  const descripcion = document.getElementById('input-descripcion');
  const categoria = document.getElementById('input-categoria');
  const condicion = document.getElementById('input-condicion');
  const estado = document.getElementById('estado-descripcion-ia');
  const panel = document.getElementById('propuesta-descripcion-ia');
  const propuestaTexto = document.getElementById('texto-descripcion-ia');
  const aceptar = document.getElementById('aceptar-descripcion-ia');
  const descartar = document.getElementById('descartar-descripcion-ia');
  if ([titulo, descripcion, categoria, condicion, estado, panel, propuestaTexto, aceptar, descartar].every(Boolean)) {
    const solicitar = crearServicioAsistente({ habilitada: CONFIGURACION_PUBLICA.iaSugerenciasHabilitadas === true });
    boton.disabled = CONFIGURACION_PUBLICA.iaSugerenciasHabilitadas !== true;
    if (!boton.disabled) estado.textContent = 'Escribe el título, la condición y la descripción antes de pedir una sugerencia.';
    let revision = 0;
    let pendiente = null;
    let pendienteActor = null;
    let propuesta = null;
    let ocupado = false;
    let cerrado = false;

    async function sesion() {
      const r = await obtenerUsuarioActual({ verificarSesionMemoria: true });
      const u = r?.datos;
      return r?.ok && typeof u?.id === 'string' && UUID.test(u.id)
        && typeof u?.sesionId === 'string' && UUID.test(u.sesionId)
        ? `${u.id.toLowerCase()}:${u.sesionId.toLowerCase()}` : null;
    }
    function invalidar() {
      revision++;
      pendiente?.abort();
      pendiente = null;
      pendienteActor = null;
      propuesta = null;
      panel.hidden = true;
      propuestaTexto.value = '';
      ocupado = false;
      aceptar.disabled = false;
      if (!cerrado && CONFIGURACION_PUBLICA.iaSugerenciasHabilitadas) boton.disabled = false;
    }
    for (const campo of [titulo, descripcion, categoria, condicion]) {
      campo.addEventListener('input', () => {
        if (propuesta || pendiente) { invalidar(); estado.textContent = 'El formulario cambió. Puedes pedir otra sugerencia.'; }
        else revision++;
      });
    }
    boton.addEventListener('click', async () => {
      if (cerrado || boton.disabled || pendiente || ocupado) return;
      const actor = await sesion();
      if (cerrado || !actor) { estado.textContent = 'Inicia sesión para pedir una sugerencia.'; return; }
      const tituloActual = titulo.value.trim();
      const descripcionActual = descripcion.value.trim();
      const condicionActual = condicion.value;
      if (!tituloActual || !descripcionActual || !condicionActual) {
        estado.textContent = 'Completa título, condición y descripción para pedir una sugerencia.';
        return;
      }
      const solicitudId = globalThis.crypto?.randomUUID?.();
      if (!solicitudId) { estado.textContent = 'No se pudo crear la solicitud.'; return; }
      const turno = revision;
      const actual = new AbortController();
      pendiente = actual;
      pendienteActor = actor;
      boton.disabled = true;
      estado.textContent = 'Solicitando una sugerencia al servicio de IA…';
      const resultado = await solicitar({
        schemaVersion: 1, solicitudId, revisionFormulario: turno,
        operacion: 'proponer_publicacion',
        articulo: { tituloActual, descripcionActual, categoriaId: categoria.value || null,
          condicion: condicionActual, caracteristicas: [] },
      }, { signal: actual.signal });
      if (cerrado || actual.signal.aborted || pendiente !== actual || turno !== revision) return;
      pendiente = null;
      pendienteActor = null;
      boton.disabled = false;
      if (actor !== await sesion() || titulo.value.trim() !== tituloActual
        || descripcion.value.trim() !== descripcionActual || condicion.value !== condicionActual) {
        invalidar();
        estado.textContent = 'Cambió la sesión o el formulario. La sugerencia se descartó.';
        return;
      }
      if (!resultado?.ok || resultado.error !== null) {
        estado.textContent = typeof resultado?.error?.mensaje === 'string'
          ? resultado.error.mensaje : 'No se pudo obtener una sugerencia. Conserva tu texto.';
        return;
      }
      const texto = resultado.datos?.sugerencias?.descripcion;
      if (resultado.datos?.solicitudId !== solicitudId || typeof texto !== 'string'
        || !texto.trim() || texto.length > 1000) {
        estado.textContent = 'La sugerencia no cumple el formato permitido.';
        return;
      }
      propuesta = { actor, turno, descripcionActual };
      propuestaTexto.value = texto;
      panel.hidden = false;
      estado.textContent = 'Revisa la sugerencia. Puedes editarla, aceptarla o descartarla.';
      propuestaTexto.focus();
    });
    aceptar.addEventListener('click', async () => {
      if (cerrado || ocupado || !propuesta) return;
      const referencia = propuesta;
      const texto = propuestaTexto.value.trim();
      if (!texto || texto.length > 1000) {
        estado.textContent = 'La descripción revisada debe tener entre 1 y 1000 caracteres.';
        propuestaTexto.focus();
        return;
      }
      ocupado = true;
      aceptar.disabled = true;
      const actor = await sesion();
      if (cerrado || propuesta !== referencia || revision !== referencia.turno
        || actor !== referencia.actor || descripcion.value.trim() !== referencia.descripcionActual) {
        invalidar();
        estado.textContent = 'La sesión o el formulario cambió. La propuesta ya no está vigente.';
        return;
      }
      descripcion.value = texto;
      descripcion.dispatchEvent(new Event('input', { bubbles: true }));
      invalidar();
      estado.textContent = 'Descripción aplicada al formulario. Revísala antes de publicar.';
      descripcion.focus();
    });
    descartar.addEventListener('click', () => {
      invalidar();
      estado.textContent = 'Sugerencia descartada. Tu descripción original se conserva.';
      boton.focus();
    });
    let detenerAuth = null;
    function conectarAuth() {
      detenerAuth = escucharCambiosAuth(() => {
        queueMicrotask(async () => {
          const actual = await sesion();
          if (!cerrado && ((propuesta && actual !== propuesta.actor)
            || (pendiente && actual !== pendienteActor))) {
            invalidar();
            estado.textContent = 'La sesión cambió. Se descartó la sugerencia pendiente.';
          }
        });
      });
    }
    conectarAuth();
    window.addEventListener('pagehide', () => {
      cerrado = true;
      invalidar();
      detenerAuth?.();
      detenerAuth = null;
    });
    window.addEventListener('pageshow', evento => {
      if (evento.persisted) {
        cerrado = false;
        boton.disabled = CONFIGURACION_PUBLICA.iaSugerenciasHabilitadas !== true;
        conectarAuth();
      }
    });
  }
}
