import { consultarCatalogo } from './articulos.js';
import { consultarMiPerfil } from './perfiles.js';
import { consultarMisReservas } from './reservas.js';
import { consultarMisMensajesNoLeidos } from './mensajeria.js';
import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';
import { cargarPresentacionMarketplace, crearTarjetaMarketplace, UUID_MARKETPLACE } from './marketplace-presentacion.js';

const MENSAJES = Object.freeze({
  VALIDACION: 'No se pudo validar la consulta.', NO_AUTORIZADO: 'Inicia sesión con una cuenta registrada para consultar tu actividad y el catálogo.',
  RED: 'No se pudo conectar con CampusLoop. Puedes reintentar.', LIMITE: 'El servicio alcanzó su límite. Inténtalo más tarde.',
  CONFIGURACION: 'El catálogo no está configurado para este despliegue.',
  SERVIDOR: 'No se pudo completar la consulta. Puedes reintentar.', RESPUESTA_INVALIDA: 'El servicio devolvió datos incompatibles.',
});
const FILTROS_RECIENTES = Object.freeze({ busqueda: '', categorias: [], universidad: '', campus: '', estados: [], condiciones: [],
  precioMinimoCentimos: null, precioMaximoCentimos: null, orden: 'recientes' });

if (typeof document !== 'undefined') {
  const raiz = document.querySelector('[data-inicio]');
  if (raiz) {
    const el = id => document.getElementById(id);
    const estadoCatalogo = el('home-catalog-status'), resultadoCatalogo = el('home-catalog-results');
    const productos = el('home-live-products'), contador = el('home-catalog-count'), reintentar = el('home-retry');
    const reservasEstado = el('home-reservations-status'), titulo = el('home-title');
    let secuencia = 0, actual = null, identidadClave = '', identidad = null, cancelarAuth = null, cerrada = false;

    async function leerIdentidad() {
      const respuesta = await obtenerUsuarioActual({ verificarSesionMemoria: true });
      const id = respuesta?.ok ? respuesta.datos?.id : null;
      const sesionId = respuesta?.ok ? respuesta.datos?.sesionId : null;
      return typeof id === 'string' && UUID_MARKETPLACE.test(id) && typeof sesionId === 'string' && UUID_MARKETPLACE.test(sesionId)
        ? { id: id.toLowerCase(), sesionId: sesionId.toLowerCase() } : null;
    }
    function limpiar() {
      for (const id of ['home-active', 'home-unread', 'home-completed']) el(id).textContent = '—';
      productos.replaceChildren(); productos.hidden = true; contador.textContent = '';
      estadoCatalogo.hidden = true; estadoCatalogo.textContent = '';
      resultadoCatalogo.setAttribute('aria-busy', 'false'); reintentar.hidden = true;
      titulo.textContent = 'Hola'; reservasEstado.textContent = ''; identidad = null;
    }
    function mostrarError(respuesta) {
      const codigo = respuesta?.error?.codigo;
      estadoCatalogo.textContent = Object.hasOwn(MENSAJES, codigo) ? MENSAJES[codigo] : MENSAJES.SERVIDOR;
      estadoCatalogo.hidden = false;
      reintentar.hidden = codigo === 'VALIDACION' || codigo === 'NO_AUTORIZADO' || codigo === 'CONFIGURACION';
      productos.replaceChildren(); productos.hidden = true; contador.textContent = 'No hay resultados para mostrar.';
      resultadoCatalogo.setAttribute('aria-busy', 'false');
    }
    async function cargar() {
      const turno = ++secuencia;
      actual?.abort(); actual = new AbortController();
      const signal = actual.signal;
      limpiar();
      estadoCatalogo.textContent = 'Consultando publicaciones…'; resultadoCatalogo.setAttribute('aria-busy', 'true');
      estadoCatalogo.hidden = false;
      reservasEstado.textContent = 'Consultando tus reservas…';
      const actor = await leerIdentidad();
      if (cerrada || turno !== secuencia) return;
      if (!actor) {
        identidad = null; identidadClave = '';
        mostrarError({ error: { codigo: 'NO_AUTORIZADO' } });
        reservasEstado.textContent = 'Inicia sesión con una cuenta registrada para consultar tus reservas.';
        return;
      }
      identidad = actor; identidadClave = `${actor.id}:${actor.sesionId}`;
      const [contexto, perfilR, reservasR, catalogoR, noLeidos] = await Promise.all([
        cargarPresentacionMarketplace(), consultarMiPerfil(), consultarMisReservas({ signal }), consultarCatalogo(FILTROS_RECIENTES, { signal }),
        consultarMisMensajesNoLeidos({ signal }),
      ]);
      if (cerrada || turno !== secuencia || signal.aborted) return;
      const vigente = await leerIdentidad();
      if (!vigente || vigente.id !== actor.id || vigente.sesionId !== actor.sesionId) { void reconciliarIdentidad(); return; }
      if (perfilR?.ok && perfilR.datos.id === actor.id && typeof perfilR.datos.nombreVisible === 'string') {
        titulo.textContent = `¡Hola, ${perfilR.datos.nombreVisible}!`;
      }
      if (noLeidos?.ok) el('home-unread').textContent = String(noLeidos.datos.reduce((n, fila) => n + fila.cantidad, 0)) + (noLeidos.datos.length === 100 ? '+' : '');
      const accion = document.querySelector('.home-welcome-actions .button-outline');
      if (perfilR?.ok && accion) {
        accion.textContent = perfilR.datos.vendedorActivado ? 'Publicar artículo' : 'Activar perfil vendedor';
        accion.href = perfilR.datos.vendedorActivado ? '/pages/marketplace/publicar.html' : '/pages/vendedor/activar-vendedor.html';
      }
      if (reservasR?.ok && Array.isArray(reservasR.datos)) {
        const sufijo = reservasR.datos.length === 50 ? '+' : '';
        el('home-active').textContent = reservasR.datos.filter(r => ['pendiente', 'confirmada'].includes(r.estado)).length + sufijo;
        el('home-completed').textContent = reservasR.datos.filter(r => r.estado === 'completada' && r.compradorId === actor.id).length + sufijo;
        if (reservasR.datos.length === 50) { el('home-active').textContent = '—'; el('home-completed').textContent = '—'; }
        reservasEstado.textContent = reservasR.datos.length
          ? 'Tienes actividad reciente. Abre Reservas para consultar tus operaciones.'
          : '¡Bienvenido a CampusLoop! Explora artículos y empieza a conectar con tu comunidad.';
      } else {
        const codigo = reservasR?.error?.codigo;
        reservasEstado.textContent = Object.hasOwn(MENSAJES, codigo)
          ? `No se pudieron consultar las reservas: ${MENSAJES[codigo]}` : 'No se pudieron consultar tus reservas.';
      }
      if (!catalogoR?.ok || !Array.isArray(catalogoR.datos)) { mostrarError(catalogoR); return; }
      try {
        const tarjetas = await Promise.all(catalogoR.datos.map(articulo => crearTarjetaMarketplace(document, articulo, contexto,
          { clase: 'home-product' }, signal)));
        if (cerrada || turno !== secuencia || signal.aborted) return;
        productos.replaceChildren(...tarjetas); productos.hidden = tarjetas.length === 0;
        estadoCatalogo.textContent = tarjetas.length ? '' : 'Todavía no hay publicaciones disponibles.';
        estadoCatalogo.hidden = tarjetas.length > 0;
        contador.textContent = '';
        reintentar.hidden = true; resultadoCatalogo.setAttribute('aria-busy', 'false');
      } catch (error) {
        if (error?.name === 'AbortError' || signal.aborted || turno !== secuencia) return;
        mostrarError({ error: { codigo: 'RESPUESTA_INVALIDA' } });
      }
    }
    async function reconciliarIdentidad() {
      const vigente = await leerIdentidad();
      if (cerrada) return;
      const clave = vigente ? `${vigente.id}:${vigente.sesionId}` : '';
      if (clave === identidadClave) return;
      identidadClave = clave; identidad = vigente; secuencia++; actual?.abort(); limpiar();
      if (vigente) solicitarCarga();
      else {
        mostrarError({ error: { codigo: 'NO_AUTORIZADO' } });
        reservasEstado.textContent = 'Inicia sesión con una cuenta registrada para consultar tus reservas.';
      }
    }
    function solicitarCarga() {
      void cargar().catch(() => {
        if (!cerrada) {
          mostrarError({ error: { codigo: 'SERVIDOR' } });
          reservasEstado.textContent = 'No se pudieron consultar tus reservas.';
        }
      });
    }
    reintentar.addEventListener('click', solicitarCarga);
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
