import { consultarArticulosVendedor } from './articulos.js';
import { consultarPerfilVendedor } from './perfiles.js';
import { consultarReputacion } from './reservas.js';
import { iniciarMiConversacion } from './mensajeria.js';
import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { cargarPresentacionMarketplace, crearTarjetaMarketplace, textoCampus, UUID_MARKETPLACE } from './marketplace-presentacion.js';

const MENSAJES = Object.freeze({
  VALIDACION: 'El identificador del vendedor no es válido.', NO_AUTORIZADO: 'Inicia sesión con una cuenta registrada para ver perfiles.',
  NO_ENCONTRADO: 'No encontramos un perfil de vendedor activo.', RED: 'No se pudo conectar con el servicio. Puedes reintentar.',
  LIMITE: 'El servicio alcanzó su límite. Inténtalo más tarde.', SERVIDOR: 'No se pudo cargar el perfil. Puedes reintentar.',
});

if (typeof document !== 'undefined') {
  const pagina = document.querySelector('.seller-page');
  if (pagina) {
    const el = id => document.getElementById(id);
    const estado = el('seller-status'), error = el('seller-error'), retry = el('seller-retry');
    const perfilVista = el('seller-profile'), listaEstado = el('seller-listings-status'), productos = el('seller-products');
    const contacto = el('seller-contact'), accionEstado = el('seller-action-status');
    const vendedorId = new URLSearchParams(location.search).get('id');
    let secuencia = 0, actual = null, perfil = null, actor = null, actorClave = '', articulos = [], ocupada = false;
    let cancelarAuth = null, cerrada = false;

    async function leerIdentidad() {
      const respuesta = await obtenerUsuarioActual({ verificarSesionMemoria: true });
      const id = respuesta?.ok ? respuesta.datos?.id : null;
      const sesionId = respuesta?.ok ? respuesta.datos?.sesionId : null;
      return typeof id === 'string' && UUID_MARKETPLACE.test(id) && typeof sesionId === 'string' && UUID_MARKETPLACE.test(sesionId)
        ? { id: id.toLowerCase(), sesionId: sesionId.toLowerCase() } : null;
    }
    function limpiar() {
      perfil = null; articulos = []; perfilVista.hidden = true; productos.replaceChildren(); retry.hidden = true;
      contacto.disabled = true; accionEstado.hidden = true; accionEstado.textContent = ''; ocupada = false;
      listaEstado.textContent = '';
    }
    function fallo(codigo) {
      estado.hidden = true; error.hidden = false;
      error.textContent = Object.hasOwn(MENSAJES, codigo) ? MENSAJES[codigo] : MENSAJES.SERVIDOR;
      retry.hidden = codigo === 'VALIDACION' || codigo === 'NO_AUTORIZADO' || codigo === 'NO_ENCONTRADO';
      listaEstado.textContent = '';
    }
    async function cargar() {
      const turno = ++secuencia;
      actual?.abort(); actual = new AbortController();
      limpiar(); error.hidden = true; estado.hidden = false; estado.textContent = 'Cargando perfil…';
      if (!UUID_MARKETPLACE.test(vendedorId || '')) { fallo('VALIDACION'); return; }
      const identidad = await leerIdentidad();
      if (cerrada || turno !== secuencia) return;
      if (!identidad) { actor = null; actorClave = ''; fallo('NO_AUTORIZADO'); return; }
      actor = identidad; actorClave = `${identidad.id}:${identidad.sesionId}`;
      const [perfilR, contexto] = await Promise.all([consultarPerfilVendedor(vendedorId), cargarPresentacionMarketplace()]);
      if (cerrada || turno !== secuencia || actual.signal.aborted) return;
      if (!perfilR?.ok) { fallo(perfilR?.error?.codigo || 'SERVIDOR'); return; }
      if (perfilR.datos.id !== vendedorId.toLowerCase() || !perfilR.datos.vendedorActivado) { fallo('SERVIDOR'); return; }
      const [articulosR, reputacionR] = await Promise.all([
        consultarArticulosVendedor(vendedorId, { signal: actual.signal }), consultarReputacion(vendedorId),
      ]);
      if (cerrada || turno !== secuencia || actual.signal.aborted) return;
      const vigente = await leerIdentidad();
      if (!vigente || vigente.id !== identidad.id || vigente.sesionId !== identidad.sesionId) { void reconciliarIdentidad(); return; }
      perfil = perfilR.datos;
      el('seller-name').textContent = perfil.nombreVisible;
      el('seller-campus').textContent = textoCampus(perfil.campusId, contexto);
      const reputacion = reputacionR?.ok ? reputacionR.datos.vendedor : null;
      el('seller-reputation').textContent = reputacion
        ? (reputacion.cantidad ? `${reputacion.promedio} de 5 · ${reputacion.cantidad} calificaciones como vendedor` : 'Sin calificaciones como vendedor')
        : 'Reputación no disponible.';
      perfilVista.hidden = false;
      if (!articulosR?.ok) {
        listaEstado.textContent = Object.hasOwn(MENSAJES, articulosR?.error?.codigo)
          ? MENSAJES[articulosR.error.codigo] : MENSAJES.SERVIDOR;
      } else {
        articulos = articulosR.datos;
        const tarjetas = await Promise.all(articulos.map(item => crearTarjetaMarketplace(document, item, contexto,
          { clase: 'seller-product-card', vendedorTexto: perfil.nombreVisible }, actual.signal)));
        if (cerrada || turno !== secuencia || actual.signal.aborted) return;
        productos.replaceChildren(...tarjetas);
        listaEstado.textContent = articulos.length
          ? `${articulos.length} publicaciones activas en esta consulta${articulos.length === 24 ? ' (máximo actual: 24)' : ''}.`
          : 'Este vendedor todavía no tiene publicaciones disponibles.';
      }
      const propio = identidad.id === perfil.id;
      const tienePublicacionDisponible = articulos.some(item => item.estado === 'disponible');
      contacto.disabled = propio || !tienePublicacionDisponible;
      accionEstado.hidden = false;
      accionEstado.textContent = propio ? 'Este es tu perfil. No puedes iniciar una conversación contigo.'
        : tienePublicacionDisponible ? 'Contactar inicia una conversación sobre una de tus publicaciones disponibles.'
          : 'No hay una publicación disponible para iniciar una conversación.';
      estado.hidden = true; retry.hidden = true; error.hidden = true;
    }
    async function reconciliarIdentidad() {
      const vigente = await leerIdentidad();
      if (cerrada) return;
      const clave = vigente ? `${vigente.id}:${vigente.sesionId}` : '';
      if (clave === actorClave) return;
      actor = vigente; actorClave = clave; secuencia++; actual?.abort(); limpiar();
      if (vigente) solicitarCarga();
      else { estado.hidden = true; fallo('NO_AUTORIZADO'); }
    }
    function solicitarCarga() {
      void cargar().catch(() => {
        if (!cerrada) { estado.hidden = true; fallo('SERVIDOR'); }
      });
    }
    async function contactarVendedor() {
      if (ocupada || !perfil || !actor) return;
      const publicacion = articulos.find(item => item.estado === 'disponible');
      if (!publicacion || perfil.id === actor.id) return;
      ocupada = true; contacto.disabled = true; accionEstado.hidden = false; accionEstado.textContent = 'Iniciando conversación…';
      const turno = secuencia, identidad = actor;
      try {
        const antes = await leerIdentidad();
        if (!antes || antes.id !== identidad.id || antes.sesionId !== identidad.sesionId) { await reconciliarIdentidad(); return; }
        const resultado = await iniciarMiConversacion(publicacion.id, { actorEsperado: identidad.id });
        const despues = await leerIdentidad();
        if (cerrada || turno !== secuencia) return;
        if (!despues || despues.id !== identidad.id || despues.sesionId !== identidad.sesionId) { await reconciliarIdentidad(); return; }
        if (!resultado?.ok) {
          accionEstado.textContent = Object.hasOwn(MENSAJES, resultado?.error?.codigo) ? MENSAJES[resultado.error.codigo] : MENSAJES.SERVIDOR;
          return;
        }
        const conversacion = resultado.datos;
        if (conversacion?.articuloId !== publicacion.id || conversacion.compradorId !== identidad.id
          || conversacion.vendedorId !== perfil.id || !UUID_MARKETPLACE.test(conversacion.id)) {
          accionEstado.textContent = MENSAJES.SERVIDOR; return;
        }
        const destino = new URL('/pages/reservas/reservas.html', location.origin);
        destino.searchParams.set('conversacionId', conversacion.id); location.assign(destino.href);
      } catch { accionEstado.textContent = MENSAJES.SERVIDOR; }
      finally {
        if (turno === secuencia && !cerrada) {
          ocupada = false;
          contacto.disabled = actor?.id === perfil?.id || !articulos.some(item => item.estado === 'disponible');
        }
      }
    }
    retry.addEventListener('click', solicitarCarga);
    contacto.addEventListener('click', () => { void contactarVendedor(); });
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
