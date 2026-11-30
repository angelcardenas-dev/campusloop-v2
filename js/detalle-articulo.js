import { consultarArticuloPorId } from './articulos.js';
import { consultarCategorias } from './directorios.js';
import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { consultarPerfilVendedor } from './perfiles.js';
import { consultarReputacion, crearMiReserva } from './reservas.js';
import { iniciarMiConversacion } from './mensajeria.js';
import { resolverFotoPrivada } from './operaciones-tb4.js';
import { cargarPresentacionMarketplace, textoCampus, UUID_MARKETPLACE } from './marketplace-presentacion.js';

const MENSAJES = Object.freeze({
  VALIDACION: 'No pudimos validar esta solicitud.', NO_AUTORIZADO: 'Inicia sesión con una cuenta registrada para continuar.',
  NO_ENCONTRADO: 'El artículo no existe, fue retirado o ya no está visible.',
  CONFLICTO: 'El artículo cambió o ya no está disponible. Actualiza la página para revisar su estado.',
  RED: 'No se pudo conectar con el servicio. Puedes reintentar.', LIMITE: 'El servicio alcanzó su límite. Inténtalo más tarde.',
  SERVIDOR: 'No se pudo completar la operación. Puedes reintentar.',
});
const etiquetaEstado = Object.freeze({ disponible: 'Disponible', reservado: 'Reservado', vendido: 'Vendido' });
const etiquetaCondicion = Object.freeze({ nuevo: 'Nuevo', como_nuevo: 'Como nuevo', buen_estado: 'Buen estado', usado: 'Usado' });

if (typeof document !== 'undefined') {
  const pagina = document.querySelector('.detail-page');
  if (pagina) {
    const el = id => document.getElementById(id);
    const estado = el('detail-status'), error = el('detail-error'), retry = el('detail-retry'), producto = el('detail-product');
    const accionEstado = el('detail-action-status'), reservar = el('detail-reserve'), contactar = el('detail-contact');
    const articuloId = new URLSearchParams(location.search).get('id');
    let secuencia = 0, actual = null, identidad = null, identidadClave = '', articulo = null, ocupada = false;
    let cancelarAuth = null, cerrada = false;

    async function leerIdentidad() {
      const respuesta = await obtenerUsuarioActual({ verificarSesionMemoria: true });
      const id = respuesta?.ok ? respuesta.datos?.id : null;
      const sesionId = respuesta?.ok ? respuesta.datos?.sesionId : null;
      return typeof id === 'string' && UUID_MARKETPLACE.test(id) && typeof sesionId === 'string' && UUID_MARKETPLACE.test(sesionId)
        ? { id: id.toLowerCase(), sesionId: sesionId.toLowerCase() } : null;
    }
    function limpiarVista() {
      articulo = null; producto.hidden = true; retry.hidden = true; error.hidden = true;
      el('detail-seller-avatar').textContent = ''; el('detail-seller-avatar').hidden = true;
      el('detail-photo').removeAttribute('src'); el('detail-photo').hidden = true; el('detail-photo-empty').hidden = false;
      for (const id of ['detail-title', 'detail-category', 'detail-price', 'detail-condition', 'detail-campus',
        'detail-description', 'detail-seller-name', 'detail-seller-campus', 'detail-rating']) el(id).textContent = '';
      el('detail-seller-state').hidden = true; el('detail-seller-link').removeAttribute('href');
      el('detail-seller-profile').removeAttribute('href'); reservar.disabled = true; contactar.disabled = true;
      accionEstado.hidden = true; accionEstado.textContent = ''; ocupada = false;
    }
    function mostrarError(codigo, { permitirReintento = true } = {}) {
      estado.hidden = true; error.hidden = false;
      error.textContent = Object.hasOwn(MENSAJES, codigo) ? MENSAJES[codigo] : MENSAJES.SERVIDOR;
      retry.hidden = !permitirReintento;
    }
    async function cargar() {
      const turno = ++secuencia;
      actual?.abort(); actual = new AbortController();
      limpiarVista(); estado.hidden = false; estado.textContent = 'Cargando artículo…';
      if (!UUID_MARKETPLACE.test(articuloId || '')) {
        mostrarError('VALIDACION', { permitirReintento: false }); return;
      }
      const actor = await leerIdentidad();
      if (cerrada || turno !== secuencia) return;
      if (!actor) { identidad = null; identidadClave = ''; mostrarError('NO_AUTORIZADO', { permitirReintento: false }); return; }
      identidad = actor; identidadClave = `${actor.id}:${actor.sesionId}`;
      const resultado = await consultarArticuloPorId(articuloId, { signal: actual.signal });
      if (cerrada || turno !== secuencia || actual.signal.aborted) return;
      if (!resultado?.ok) { mostrarError(resultado?.error?.codigo || 'SERVIDOR'); return; }
      const dto = resultado.datos;
      const fotoPendiente = dto.imagen.acceso === 'privado'
        ? resolverFotoPrivada(dto.id, { signal: actual.signal, versionFoto: dto.imagen.ruta }).catch(() => null) : null;
      const [contexto, perfil, reputacion] = await Promise.all([
        cargarPresentacionMarketplace(), consultarPerfilVendedor(dto.vendedorId), consultarReputacion(dto.vendedorId),
      ]);
      const vigente = await leerIdentidad();
      if (cerrada || turno !== secuencia || actual.signal.aborted) return;
      if (!vigente || vigente.id !== actor.id || vigente.sesionId !== actor.sesionId) {
        void reconciliarIdentidad(); return;
      }
      articulo = dto;
      el('detail-title').textContent = dto.titulo;
      el('detail-category').textContent = contexto.mapaCategorias.get(dto.categoriaId) || 'Categoría no disponible';
      el('detail-price').textContent = `S/ ${(dto.precioCentimos / 100).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const estadoArticulo = el('detail-state'); estadoArticulo.textContent = etiquetaEstado[dto.estado];
      estadoArticulo.className = `status ${dto.estado === 'disponible' ? 'status-available' : dto.estado === 'reservado' ? 'status-reserved' : ''}`;
      el('detail-condition').textContent = `Condición: ${etiquetaCondicion[dto.condicion]}`;
      el('detail-campus').textContent = textoCampus(dto.campusId, contexto);
      el('detail-description').textContent = dto.descripcion;
      const fecha = new Date(dto.creadoEn);
      el('detail-date').dateTime = dto.creadoEn;
      el('detail-date').textContent = Number.isNaN(fecha.getTime()) ? 'fecha no disponible'
        : new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium' }).format(fecha);

      const mostrarFoto = foto => {
        if (typeof foto !== 'string' || cerrada || turno !== secuencia || actual.signal.aborted) return;
        const imagen = el('detail-photo'); imagen.src = foto; imagen.alt = dto.titulo; imagen.hidden = false;
        el('detail-photo-empty').hidden = true;
        imagen.addEventListener('error', () => { imagen.removeAttribute('src'); imagen.hidden = true; el('detail-photo-empty').hidden = false; }, { once: true });
      };
      if (!fotoPendiente) mostrarFoto(dto.imagen.url);
      else void fotoPendiente.then(firma => { if (firma?.ok) mostrarFoto(firma.datos.url); }).catch(() => {});

      const sellerUrl = `/pages/vendedor/perfil-vendedor.html?id=${encodeURIComponent(dto.vendedorId)}`;
      el('detail-seller-link').href = sellerUrl; el('detail-seller-profile').href = sellerUrl;
      if (perfil?.ok && perfil.datos.id === dto.vendedorId) {
        const nombre = perfil.datos.nombreVisible.trim();
        const partes = nombre.split(/\s+/).filter(Boolean);
        const iniciales = (partes.length > 1 ? partes[0][0] + partes.at(-1)[0] : partes[0]?.slice(0, 2) || '').toLocaleUpperCase('es-PE');
        el('detail-seller-avatar').textContent = iniciales;
        el('detail-seller-avatar').hidden = false;
        el('detail-seller-name').textContent = nombre;
        el('detail-seller-state').hidden = false;
        el('detail-seller-campus').textContent = textoCampus(perfil.datos.campusId, contexto);
      } else {
        el('detail-seller-name').textContent = 'Perfil del vendedor';
        el('detail-seller-campus').textContent = 'Información pública no disponible.';
      }
      if (reputacion?.ok) {
        const sellerRating = reputacion.datos.vendedor;
        el('detail-rating').textContent = sellerRating.cantidad
          ? `${sellerRating.promedio} de 5 · ${sellerRating.cantidad} calificaciones como vendedor`
          : 'Sin calificaciones como vendedor';
      } else el('detail-rating').textContent = 'Reputación no disponible.';

      const propio = actor.id === dto.vendedorId;
      reservar.disabled = propio || dto.estado !== 'disponible';
      contactar.disabled = propio;
      if (propio) { accionEstado.hidden = false; accionEstado.textContent = 'Esta es tu publicación. No puedes reservarla ni iniciar una conversación contigo.'; }
      else if (dto.estado !== 'disponible') { accionEstado.hidden = false; accionEstado.textContent = 'El artículo no está disponible para reservar.'; }
      producto.hidden = false; estado.hidden = true; error.hidden = true; retry.hidden = true;
    }
    async function reconciliarIdentidad() {
      const vigente = await leerIdentidad();
      if (cerrada) return;
      const clave = vigente ? `${vigente.id}:${vigente.sesionId}` : '';
      if (clave === identidadClave) return;
      identidad = vigente; identidadClave = clave; secuencia++; actual?.abort(); limpiarVista();
      if (vigente) solicitarCarga();
      else { estado.hidden = true; mostrarError('NO_AUTORIZADO', { permitirReintento: false }); }
    }
    function solicitarCarga() {
      void cargar().catch(() => { if (!cerrada) mostrarError('SERVIDOR'); });
    }
    function errorAccion(resultado, fallback) {
      accionEstado.hidden = false;
      accionEstado.textContent = Object.hasOwn(MENSAJES, resultado?.error?.codigo)
        ? MENSAJES[resultado.error.codigo] : fallback;
    }
    async function ejecutarAccion(tipo) {
      if (ocupada || !articulo || !identidad || (tipo === 'reservar' && articulo.estado !== 'disponible')) return;
      ocupada = true; reservar.disabled = true; contactar.disabled = true; accionEstado.hidden = false;
      accionEstado.textContent = tipo === 'reservar' ? 'Registrando la reserva…' : 'Iniciando conversación…';
      const turno = secuencia, actor = identidad, dto = articulo;
      try {
        const actual = await leerIdentidad();
        if (!actual || actual.id !== actor.id || actual.sesionId !== actor.sesionId) { await reconciliarIdentidad(); return; }
        const resultado = tipo === 'reservar'
          ? await crearMiReserva({ articuloId: dto.id, versionArticulo: dto.version }, { actorEsperado: actor.id })
          : await iniciarMiConversacion(dto.id, { actorEsperado: actor.id });
        const posterior = await leerIdentidad();
        if (cerrada || turno !== secuencia) return;
        if (!posterior || posterior.id !== actor.id || posterior.sesionId !== actor.sesionId) { await reconciliarIdentidad(); return; }
        if (!resultado?.ok) { errorAccion(resultado, MENSAJES.SERVIDOR); return; }
        if (tipo === 'reservar') {
          if (!UUID_MARKETPLACE.test(resultado.datos?.conversacionId || '')
            || resultado.datos?.articuloId !== dto.id || resultado.datos?.compradorId !== actor.id
            || resultado.datos?.vendedorId !== dto.vendedorId || resultado.datos?.estado !== 'pendiente') {
            errorAccion(null, MENSAJES.SERVIDOR); return;
          }
          accionEstado.textContent = 'Solicitud de reserva registrada. Pendiente de respuesta.';
          const verReserva = document.createElement('a');
          verReserva.className = 'button button-outline';
          verReserva.href = `/pages/reservas/reservas.html?conversacionId=${encodeURIComponent(resultado.datos.conversacionId)}`;
          verReserva.textContent = 'Ver reserva en Reservas';
          accionEstado.append(document.createTextNode(' '), verReserva);
          reservar.textContent = 'Reserva registrada';
          articulo = { ...articulo, estado: 'reservado' };
          const estadoArticulo = el('detail-state'); estadoArticulo.textContent = etiquetaEstado.reservado;
          estadoArticulo.className = 'status status-reserved';
        } else {
          const conversacion = resultado.datos;
          if (conversacion?.articuloId !== dto.id || conversacion.compradorId !== actor.id
            || conversacion.vendedorId !== dto.vendedorId || !UUID_MARKETPLACE.test(conversacion.id)) {
            errorAccion(null, MENSAJES.SERVIDOR); return;
          }
          const destino = new URL('/pages/reservas/reservas.html', location.origin);
          destino.searchParams.set('conversacionId', conversacion.id);
          location.assign(destino.href);
        }
      } catch (error) {
        if (error?.name === 'AbortError' || cerrada || turno !== secuencia) return;
        errorAccion(null, MENSAJES.SERVIDOR);
      } finally {
        if (!cerrada && turno === secuencia && articulo) {
          ocupada = false;
          reservar.disabled = identidad?.id === articulo.vendedorId || articulo.estado !== 'disponible';
          contactar.disabled = identidad?.id === articulo.vendedorId;
        }
      }
    }
    reservar.addEventListener('click', () => { void ejecutarAccion('reservar'); });
    contactar.addEventListener('click', () => { void ejecutarAccion('contactar'); });
    retry.addEventListener('click', solicitarCarga);
    cancelarAuth = escucharCambiosAuth(() => { void reconciliarIdentidad(); });
    document.defaultView.addEventListener('pagehide', () => {
      cerrada = true; secuencia++; actual?.abort(); cancelarAuth?.(); cancelarAuth = null;
    });
    document.defaultView.addEventListener('pageshow', evento => {
      if (evento.persisted) { cerrada = false; cancelarAuth = escucharCambiosAuth(() => { void reconciliarIdentidad(); }); solicitarCarga(); }
    });
    solicitarCarga();
  }
}
