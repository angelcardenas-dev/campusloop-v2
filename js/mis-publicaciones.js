import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { obtenerClienteSupabase } from './supabase-cliente.js';
import { consultarCategorias } from './directorios.js';
import { editarMiArticulo, retirarMiArticulo, reemplazarMiFoto, resolverFotoPrivada } from './operaciones-tb4.js';
import { crearIntegracionFotografias } from './fotografias-storage.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FECHA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const CAMPOS = 'id,vendedor_id,titulo,descripcion,categoria_id,condicion,precio_centimos,moneda,estado,creado_en,actualizado_en,eliminado_en,version,imagen_bucket,imagen_ruta';
const TAMANO = 12;
const exito = datos => ({ ok: true, datos, error: null });
const fallo = codigo => ({ ok: false, datos: null, error: { codigo } });
const idValido = valor => typeof valor === 'string' && UUID.test(valor);
const sesionIgual = (a, b) => a?.id === b?.id && a?.sesionId === b?.sesionId;

async function identidad() {
  const r = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  if (!r?.ok || !idValido(r.datos?.id) || !idValido(r.datos?.sesionId)) return null;
  return { id: r.datos.id.toLowerCase(), sesionId: r.datos.sesionId.toLowerCase() };
}

// El filtro de vendedor y la política RLS se aplican juntos. Ningún actor
// proviene de argumentos del navegador; la segunda verificación descarta
// respuestas obtenidas durante un cambio de sesión.
export async function consultarMisPublicaciones({ cursor = null, signal } = {}) {
  if (cursor !== null && (!idValido(cursor?.id) || typeof cursor?.creadoEn !== 'string'
    || !FECHA.test(cursor.creadoEn) || !Number.isFinite(Date.parse(cursor.creadoEn)))) return fallo('VALIDACION');
  if (signal?.aborted) return fallo('CANCELADA');
  try {
    const actor = await identidad();
    if (!actor) return fallo('NO_AUTORIZADO');
    const cliente = await obtenerClienteSupabase();
    if (!cliente?.ok || signal?.aborted) return fallo(signal?.aborted ? 'CANCELADA' : 'SERVIDOR');
    let consulta = cliente.datos.from('articulos').select(CAMPOS)
      .eq('vendedor_id', actor.id).order('creado_en', { ascending: false })
      .order('id', { ascending: false }).limit(TAMANO + 1);
    if (cursor) consulta = consulta.or(`creado_en.lt.${cursor.creadoEn},and(creado_en.eq.${cursor.creadoEn},id.lt.${cursor.id})`);
    if (signal) consulta = consulta.abortSignal(signal);
    const { data, error, status } = await consulta;
    if (signal?.aborted) return fallo('CANCELADA');
    if (error) return fallo(status === 401 || status === 403 || error.code === '42501'
      ? 'NO_AUTORIZADO' : 'SERVIDOR');
    if (!Array.isArray(data) || data.some(f => !idValido(f?.id) || f.vendedor_id?.toLowerCase() !== actor.id
      || !idValido(f.categoria_id) || typeof f.titulo !== 'string' || typeof f.descripcion !== 'string'
      || !Number.isSafeInteger(Number(f.precio_centimos)) || Number(f.precio_centimos) < 1
      || !Number.isSafeInteger(f.version) || f.version < 1 || !FECHA.test(f.creado_en)
      || !Number.isFinite(Date.parse(f.creado_en)) || !FECHA.test(f.actualizado_en)
      || !Number.isFinite(Date.parse(f.actualizado_en))
      || (f.eliminado_en !== null && (!FECHA.test(f.eliminado_en)
        || !Number.isFinite(Date.parse(f.eliminado_en))))
      || !['nuevo', 'como_nuevo', 'buen_estado', 'usado'].includes(f.condicion)
      || !['disponible', 'reservado', 'vendido'].includes(f.estado)
      || f.moneda !== 'PEN' || f.imagen_bucket !== 'articulos'
      || typeof f.imagen_ruta !== 'string' || !f.imagen_ruta.startsWith(actor.id + '/'))) return fallo('SERVIDOR');
    if (!sesionIgual(actor, await identidad())) return fallo('NO_AUTORIZADO');
    const filas = data.slice(0, TAMANO).map(f => ({
      id: f.id, titulo: f.titulo, descripcion: f.descripcion, categoriaId: f.categoria_id,
      condicion: f.condicion, precioCentimos: Number(f.precio_centimos), estado: f.estado,
      creadoEn: f.creado_en, actualizadoEn: f.actualizado_en, eliminadoEn: f.eliminado_en,
      version: f.version,
    }));
    const ultima = data[TAMANO - 1];
    return exito({ filas, actor, cursor: data.length > TAMANO && ultima
      ? { id: ultima.id, creadoEn: ultima.creado_en } : null });
  } catch {
    return fallo(signal?.aborted ? 'CANCELADA' : 'SERVIDOR');
  }
}

const $ = id => document.getElementById(id);
const crear = (etiqueta, texto = '', clase = '') => {
  const nodo = document.createElement(etiqueta);
  nodo.textContent = texto;
  if (clase) nodo.className = clase;
  return nodo;
};
const precio = centimos => new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(centimos / 100);
const fecha = valor => new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium' }).format(new Date(valor));
const condicionTexto = Object.freeze({ nuevo: 'Nuevo', como_nuevo: 'Como nuevo', buen_estado: 'Buen estado', usado: 'Usado' });
const mensajeError = codigo => ({
  NO_AUTORIZADO: 'La sesión no permite acceder a tus publicaciones. Inicia sesión de nuevo.',
  CANCELADA: 'Se canceló la consulta.',
  VALIDACION: 'Revisa los datos de la publicación.',
  CONFLICTO: 'La publicación cambió. Actualiza la lista antes de intentarlo de nuevo.',
  NO_ENCONTRADO: 'La publicación ya no está disponible. Actualiza la lista.',
  RED: 'No pudimos conectar con el servicio. Inténtalo de nuevo.',
})[codigo] || 'No pudimos completar la operación. Inténtalo de nuevo.';

export function montarMisPublicaciones() {
  const lista = $('publicaciones-lista'), estado = $('publicaciones-estado');
  const mas = $('publicaciones-mas'), reintentar = $('publicaciones-reintentar');
  if (!lista || !estado || !mas || !reintentar) return () => {};
  let generacion = 0, consultaTurno = 0, control = null, actor = null, identidadConsulta = null, cursor = null, ocupado = false, desmontado = false;
  const fotosActivas = new Set();
  const integracionFotografias = crearIntegracionFotografias({ obtenerIdentidad: identidad });
  const limpiar = () => { generacion++; consultaTurno++; control?.abort(); control = null;
    for (const fotoControl of fotosActivas) fotoControl.abort();
    fotosActivas.clear(); actor = null; identidadConsulta = null; cursor = null;
    lista.replaceChildren(); mas.hidden = true; reintentar.hidden = true; ocupado = false; };
  const vigente = (turno, identidadActual) => !desmontado && turno === generacion && sesionIgual(actor, identidadActual);
  const perderSesion = () => { limpiar(); estado.textContent = mensajeError('NO_AUTORIZADO'); };

  async function foto(img, id, turno, identidadActual) {
    const fotoControl = new AbortController();
    fotosActivas.add(fotoControl);
    try {
      const r = await resolverFotoPrivada(id, { signal: fotoControl.signal });
      if (vigente(turno, identidadActual) && r?.ok && !fotoControl.signal.aborted
        && sesionIgual(identidadActual, await identidad())) {
        img.src = r.datos.url;
        img.hidden = false;
        if (img.previousElementSibling) img.previousElementSibling.hidden = true;
      }
    } catch { /* La tarjeta conserva el espacio de imagen sin exponer detalles. */ }
    finally { fotosActivas.delete(fotoControl); }
  }

  function tarjeta(f, turno, identidadActual) {
    const articulo = crear('article', '', 'mis-publicaciones-tarjeta');
    const media = crear('div', '', 'mis-publicaciones-media');
    const marcador = crear('span', f.eliminadoEn ? 'Publicación retirada' : 'Fotografía no disponible', 'mis-publicaciones-sin-foto');
    const imagen = crear('img'); imagen.alt = `Fotografía de ${f.titulo}`; imagen.hidden = true;
    imagen.addEventListener('error', () => { imagen.hidden = true; marcador.hidden = false; });
    media.append(marcador, imagen); articulo.append(media);
    if (!f.eliminadoEn) void foto(imagen, f.id, turno, identidadActual);
    const contenido = crear('div'); articulo.append(contenido);
    contenido.append(crear('h2', f.titulo), crear('p', precio(f.precioCentimos), 'mis-publicaciones-precio'));
    const estadoActual = f.eliminadoEn ? 'Retirada' : ({ disponible: 'Disponible', reservado: 'Reservada', vendido: 'Vendida' })[f.estado];
    contenido.append(crear('p', estadoActual, f.eliminadoEn || f.estado !== 'disponible' ? 'estado-no-disponible' : 'estado-disponible'));
    contenido.append(crear('p', `Publicada el ${fecha(f.creadoEn)}`));
    const detalle = crear('details'); const resumen = crear('summary', 'Ver detalle'); detalle.append(resumen,
      crear('p', f.descripcion), crear('p', `Condición: ${condicionTexto[f.condicion]}`),
      crear('p', `Actualizada el ${fecha(f.actualizadoEn)}`));
    contenido.append(detalle);
    if (!f.eliminadoEn && f.estado === 'disponible') {
      const editar = crear('button', 'Editar', 'button button-outline'); editar.type = 'button';
      editar.hidden = f.estado !== 'disponible';
      const retirar = crear('button', 'Retirar', 'button mis-publicaciones-retirar'); retirar.type = 'button';
      contenido.append(editar, retirar);
      editar.addEventListener('click', async () => {
        if (ocupado || !vigente(turno, identidadActual)) return;
        ocupado = true;
        editar.disabled = true;
        let categorias;
        try { categorias = await consultarCategorias(); }
        catch { categorias = null; }
        if (vigente(turno, identidadActual)) ocupado = false;
        editar.disabled = false;
        if (!vigente(turno, identidadActual)) return;
        const sesionEdicion = await identidad();
        if (!vigente(turno, identidadActual)) return;
        if (!sesionIgual(identidadActual, sesionEdicion)) { perderSesion(); return; }
        if (!categorias?.ok || !Array.isArray(categorias.datos)
          || !categorias.datos.some(c => c.id === f.categoriaId)) {
          estado.textContent = 'No se pudo cargar la categoría para editar.'; return;
        }
        const form = crear('form', '', 'mis-publicaciones-form');
        function campo(etiqueta, valor, maximo) {
          const label = crear('label', etiqueta); const input = crear('input');
          input.value = valor; input.required = true; input.maxLength = maximo; label.append(input); form.append(label); return input;
        }
        const titulo = campo('Nombre', f.titulo, 100);
        const descripcionLabel = crear('label', 'Descripción'); const descripcion = crear('textarea');
        descripcion.value = f.descripcion; descripcion.required = true; descripcion.maxLength = 1000;
        descripcionLabel.append(descripcion); form.append(descripcionLabel);
        const categoriaLabel = crear('label', 'Categoría'); const categoria = crear('select');
        for (const c of categorias.datos) { const option = crear('option', c.nombre); option.value = c.id; categoria.append(option); }
        categoria.value = f.categoriaId; categoriaLabel.append(categoria); form.append(categoriaLabel);
        const condicionLabel = crear('label', 'Condición'); const condicion = crear('select');
        for (const c of ['nuevo', 'como_nuevo', 'buen_estado', 'usado']) {
          const option = crear('option', condicionTexto[c]); option.value = c; condicion.append(option);
        }
        condicion.value = f.condicion; condicionLabel.append(condicion); form.append(condicionLabel);
        const importe = campo('Precio en soles', (f.precioCentimos / 100).toFixed(2), 17);
        const fotoControles = crear('div', '', 'mis-publicaciones-foto-controles');
        const fotoLabel = crear('label', 'Sustituir fotografía (opcional)');
        const fotoInput = crear('input'); fotoInput.type = 'file'; fotoInput.accept = 'image/jpeg,image/png,image/webp';
        fotoLabel.append(fotoInput);
        const fotoEstado = crear('p'); fotoEstado.setAttribute('role', 'status'); fotoEstado.setAttribute('aria-live', 'polite');
        const fotoBoton = crear('button', 'Sustituir fotografía', 'button button-outline');
        fotoBoton.type = 'button'; fotoBoton.disabled = true;
        fotoControles.append(fotoLabel, fotoEstado, fotoBoton);
        form.append(fotoControles);
        const guardar = crear('button', 'Guardar cambios', 'button button-primary'); guardar.type = 'submit'; form.append(guardar);
        const cancelar = crear('button', 'Cancelar edición', 'button button-outline');
        cancelar.type = 'button'; form.append(cancelar);
        let seleccionFoto = null, claveFoto = null, turnoFoto = 0;
        editar.replaceWith(form); titulo.focus();
        fotoInput.addEventListener('change', async () => {
          const turno = ++turnoFoto;
          seleccionFoto = null; claveFoto = null; fotoBoton.disabled = true;
          const archivo = fotoInput.files?.[0];
          if (!archivo) { fotoEstado.textContent = ''; return; }
          const validador = globalThis.CampusLoopImagenes?.validarArchivo;
          if (typeof validador !== 'function') { fotoEstado.textContent = 'No está disponible la validación de fotografías.'; return; }
          const validacion = await validador(archivo);
          if (turno !== turnoFoto || !vigente(turno, identidadActual)) return;
          if (!validacion?.ok || !validacion.datos) {
            fotoInput.value = '';
            fotoEstado.textContent = 'Selecciona una foto JPEG, PNG o WebP válida de hasta 2 MiB.';
            return;
          }
          const uuid = globalThis.crypto?.randomUUID?.();
          if (!uuid) { fotoEstado.textContent = 'No se pudo preparar una clave segura para el reemplazo.'; return; }
          seleccionFoto = { token: Object.freeze({}), datos: validacion.datos };
          claveFoto = uuid; fotoBoton.disabled = false;
          fotoEstado.textContent = `Fotografía seleccionada: ${archivo.name}. La anterior se conserva hasta confirmar el reemplazo.`;
        });
        fotoBoton.addEventListener('click', async () => {
          if (ocupado || !seleccionFoto || !claveFoto || !vigente(turno, identidadActual)) return;
          const capturadaFoto = seleccionFoto, claveCapturada = claveFoto;
          ocupado = true; fotoBoton.disabled = true; guardar.disabled = true; cancelar.disabled = true;
          fotoInput.disabled = true;
          const fotoControl = new AbortController(); fotosActivas.add(fotoControl);
          let recargar = false;
          try {
            const antes = await identidad();
            if (!vigente(turno, identidadActual)) return;
            if (!sesionIgual(identidadActual, antes)) { perderSesion(); return; }
            const contexto = await integracionFotografias.resolverContextoStorage({ signal: fotoControl.signal });
            if (!vigente(turno, identidadActual)) return;
            if (!contexto?.ok) {
              fotoEstado.textContent = contexto?.error?.codigo === 'CONFIGURACION'
                ? 'La sustitución de fotografías no está habilitada en el servicio. La imagen actual sigue vinculada.'
                : 'No se pudo verificar el servicio de fotografías. La imagen actual sigue vinculada.';
              return;
            }
            const subida = await integracionFotografias.subirFotografia(capturadaFoto.datos, {
              signal: fotoControl.signal, contextoStorage: contexto.datos, seleccion: capturadaFoto.token,
            });
            if (!vigente(turno, identidadActual)) return;
            if (!subida?.ok || !globalThis.CampusLoopImagenes?.validarReferencia?.(
              subida.datos?.referencia, contexto.datos, capturadaFoto.datos)) {
              fotoEstado.textContent = 'No se pudo verificar la fotografía nueva. La anterior sigue vinculada.';
              return;
            }
            const antesDeRpc = await identidad();
            if (!vigente(turno, identidadActual)) return;
            if (!sesionIgual(identidadActual, antesDeRpc)) { perderSesion(); return; }
            const r = await reemplazarMiFoto({ id: f.id, versionEsperada: f.version,
              claveIdempotencia: claveCapturada, ruta: subida.datos.referencia.ruta }, { actorEsperado: identidadActual.id });
            if (!vigente(turno, identidadActual)) return;
            const despues = await identidad();
            if (!vigente(turno, identidadActual)) return;
            if (!sesionIgual(identidadActual, despues)) { perderSesion(); return; }
            if (r?.ok && r.error === null && r.datos?.id === f.id
              && r.datos?.ruta === subida.datos.referencia.ruta
              && Number.isSafeInteger(r.datos?.version) && r.datos.version > f.version) {
              recargar = true;
            } else {
              fotoEstado.textContent = r?.error?.codigo === 'CONFLICTO'
                ? 'La publicación cambió. Actualiza la lista; la fotografía anterior se conserva.'
                : 'No se pudo confirmar el reemplazo. Puedes volver a comprobarlo con la misma fotografía seleccionada.';
            }
          } catch {
            if (vigente(turno, identidadActual)) fotoEstado.textContent = 'No se pudo confirmar el reemplazo. La imagen anterior sigue vinculada; puedes reintentar la misma operación.';
          } finally {
            fotosActivas.delete(fotoControl);
            if (vigente(turno, identidadActual)) {
              ocupado = false; fotoInput.disabled = false; fotoBoton.disabled = !seleccionFoto; guardar.disabled = false; cancelar.disabled = false;
              if (recargar) void cargar(true);
            }
          }
        });
        cancelar.addEventListener('click', () => { if (vigente(turno, identidadActual)) form.replaceWith(editar); });
        form.addEventListener('submit', async evento => {
          evento.preventDefault();
          if (ocupado || !vigente(turno, identidadActual)) return;
          const valor = importe.value.trim();
          if (!/^\d{1,14}(?:[.,]\d{1,2})?$/.test(valor)) { estado.textContent = 'Revisa el precio.'; return; }
          const centimos = Math.round(Number(valor.replace(',', '.')) * 100);
          if (!Number.isSafeInteger(centimos) || centimos < 1 || !titulo.value.trim() || !descripcion.value.trim()) return;
          ocupado = true; guardar.disabled = true; cancelar.disabled = true; let recargar = false;
          try {
            if (!vigente(turno, identidadActual)) return;
            const sesionAntes = await identidad();
            if (!vigente(turno, identidadActual)) return;
            if (!sesionIgual(identidadActual, sesionAntes)) { perderSesion(); return; }
            const r = await editarMiArticulo({ id: f.id, versionEsperada: f.version, titulo: titulo.value,
              descripcion: descripcion.value, categoriaId: categoria.value, condicion: condicion.value,
              precioCentimos: centimos }, { actorEsperado: identidadActual.id });
            if (!vigente(turno, identidadActual)) return;
            const sesionDespues = await identidad();
            if (!vigente(turno, identidadActual)) return;
            if (!sesionIgual(identidadActual, sesionDespues)) { perderSesion(); return; }
            if (!r.ok) {
              if (r.error?.codigo === 'NO_AUTORIZADO') perderSesion();
              else estado.textContent = mensajeError(r.error?.codigo);
              return;
            }
            recargar = true;
          } catch {
            if (vigente(turno, identidadActual)) estado.textContent = 'No pudimos guardar los cambios. Inténtalo de nuevo.';
          } finally {
            if (vigente(turno, identidadActual)) {
              ocupado = false; guardar.disabled = false; cancelar.disabled = false;
              if (recargar) void cargar(true);
            }
          }
        });
      });
      retirar.addEventListener('click', async () => {
        if (ocupado || !vigente(turno, identidadActual) || !window.confirm(`¿Retirar «${f.titulo}»? Dejará de estar disponible en el catálogo y no podrás reactivarla desde esta página. La fotografía y el historial no se eliminan.`)) return;
        ocupado = true; retirar.disabled = true; let recargar = false;
        try {
          if (!vigente(turno, identidadActual)) return;
          const sesionAntes = await identidad();
          if (!vigente(turno, identidadActual)) return;
          if (!sesionIgual(identidadActual, sesionAntes)) { perderSesion(); return; }
          const r = await retirarMiArticulo({ id: f.id, versionEsperada: f.version }, { actorEsperado: identidadActual.id });
          if (!vigente(turno, identidadActual)) return;
          const sesionDespues = await identidad();
          if (!vigente(turno, identidadActual)) return;
          if (!sesionIgual(identidadActual, sesionDespues)) { perderSesion(); return; }
          if (r.ok) recargar = true;
          else if (r.error?.codigo === 'NO_AUTORIZADO') perderSesion();
          else estado.textContent = mensajeError(r.error?.codigo);
        } catch {
          if (vigente(turno, identidadActual)) estado.textContent = 'No pudimos retirar la publicación. Inténtalo de nuevo.';
        }
        finally { if (vigente(turno, identidadActual)) { ocupado = false; retirar.disabled = false; if (recargar) void cargar(true); } }
      });
    }
    return articulo;
  }

  async function cargar(inicio = false) {
    if (desmontado || ocupado) return;
    if (inicio) limpiar();
    control?.abort(); control = new AbortController();
    const turno = generacion, solicitud = ++consultaTurno, signal = control.signal;
    ocupado = true; mas.disabled = true; reintentar.hidden = true;
    estado.textContent = 'Cargando publicaciones…';
    try {
      const actual = await identidad();
      if (solicitud !== consultaTurno || desmontado) return;
      if (!actual || (actor && !sesionIgual(actor, actual))) { perderSesion(); return; }
      identidadConsulta = actual;
      const r = await consultarMisPublicaciones({ cursor, signal });
      if (solicitud !== consultaTurno || desmontado) return;
      if (!r.ok) {
        const actualError = actor ? await identidad() : null;
        if (solicitud !== consultaTurno || desmontado) return;
        if (r.error?.codigo === 'NO_AUTORIZADO'
          || (actor && !sesionIgual(actor, actualError))) {
          perderSesion();
        } else {
          estado.textContent = mensajeError(r.error?.codigo);
        }
        reintentar.hidden = false;
        return;
      }
      if (!sesionIgual(actual, r.datos.actor) || (actor && !sesionIgual(actor, r.datos.actor))) {
        limpiar(); estado.textContent = 'La sesión cambió. Actualiza la lista.'; return;
      }
      actor = r.datos.actor; cursor = r.datos.cursor;
      for (const f of r.datos.filas) lista.append(tarjeta(f, turno, actor));
      mas.hidden = !cursor;
      estado.textContent = lista.childElementCount ? `${lista.childElementCount} ${lista.childElementCount === 1 ? 'publicación cargada' : 'publicaciones cargadas'}.`
        : 'Todavía no tienes publicaciones.';
    } catch {
      if (solicitud === consultaTurno) {
        perderSesion();
        estado.textContent = 'No pudimos verificar la sesión. Inténtalo de nuevo.';
        reintentar.hidden = false;
      }
    }
    finally { if (solicitud === consultaTurno) { ocupado = false; mas.disabled = false; } }
  }
  const onMas = () => void cargar(); const onReintentar = () => void cargar(true);
  mas.addEventListener('click', onMas); reintentar.addEventListener('click', onReintentar);
  const dejarAuth = escucharCambiosAuth(() => {
    void (async () => {
      const actual = await identidad();
      if (desmontado) return;
      const referencia = actor || identidadConsulta;
      if (referencia && sesionIgual(referencia, actual)) return;
      limpiar();
      if (actual) void cargar(true);
      else estado.textContent = mensajeError('NO_AUTORIZADO');
    })();
  });
  const desmontar = () => { desmontado = true; limpiar(); dejarAuth();
    mas.removeEventListener('click', onMas); reintentar.removeEventListener('click', onReintentar); };
  window.addEventListener('pagehide', desmontar, { once: true });
  window.addEventListener('pageshow', evento => { if (evento.persisted) window.location.reload(); });
  void cargar(true);
  return desmontar;
}

if (typeof document !== 'undefined' && $('publicaciones-lista')) montarMisPublicaciones();
