import { montarAgente, desmontarAgente } from './agente-ui.js';
import { conectarMemoriaAgente } from './agente-memoria-conexion.js';

import { escucharSeleccionCatalogo } from './catalogo.js';
import { crearProductorContextoCatalogo } from './agente-contexto-catalogo.js';
import { POLITICA_PROVISIONAL_MEMORIA } from './agente-memoria.js';
import { conectarClienteWidget } from './agente-integracion-widget.js';
import { clasificarIntencionAgente, continuarBusquedaAgente,
  descartarPreparacionGuardadaAgente } from './agente-herramientas.js';
import { crearClienteAgente } from './agente-cliente.js';
import { obtenerUsuarioActual } from './auth.js';
import { obtenerClienteSupabase } from './supabase-cliente.js';
import { CONFIGURACION_PUBLICA } from './config-publica.js';
import { consultarMiPerfil } from './perfiles.js';
import { consultarEstadoVendedor } from './operaciones-tb4.js';
import { consultarMisPublicaciones } from './mis-publicaciones.js';
import { consultarMisReservas } from './reservas.js';

/* Datos: una conexión de ciclo de página por Window, incluso si se reinicia. */
const conexiones = new WeakMap();

/* Funciones */
export function iniciarAgente(documento = globalThis.document, opciones = {}) {
  const ventana = documento?.defaultView;
  if (!ventana || !documento.body) throw new TypeError('Se requiere una página cargada.');
  if (conexiones.has(ventana)) {
    const anterior = conexiones.get(ventana); anterior.mostrar(); return anterior.desconectar;
  }
  let memoria = null, clienteWidget = null, widgetAnterior = null, activa = true;
  let cicloIntegracion = 0;
  let dejarSeleccion = () => {};
  const alOcultar = () => {
    cicloIntegracion++;
    dejarSeleccion(); clienteWidget?.desmontar(); clienteWidget = null;
    memoria?.desmontar(); memoria = null; desmontarAgente(documento);
  };
  const alMostrar = () => {
    const widget = montarAgente({ documento });
    if (/^(?:\/|\/index\.html|\/pages\/(?:auth|legal)\/[^/]+\.html)$/.test(ventana.location.pathname)
      && !widget.raiz.querySelector('[data-acceso-publico]')) {
      const acceso = documento.createElement('a'); acceso.dataset.accesoPublico = '';
      acceso.href = '/pages/auth/login.html'; acceso.textContent = 'Inicia sesión para consultar tu cuenta y preparar publicaciones.';
      widget.raiz.querySelector('[role="dialog"]')?.append(acceso);
    }
    if (widget !== widgetAnterior) { memoria?.desmontar(); memoria = null; widgetAnterior = widget; }
    if (!memoria) {
      dejarSeleccion();
      let seleccion = null;
      const categoriasPermitidas = opciones.memoria?.categoriasPermitidas ?? [];
      const producirContexto = crearProductorContextoCatalogo({ obtenerSeleccion: () => seleccion, categoriasPermitidas });
      memoria = conectarMemoriaAgente({ politica: POLITICA_PROVISIONAL_MEMORIA, producirContexto,
        obtenerStorageSesion: () => ventana.sessionStorage, ...opciones.memoria, widget });
      dejarSeleccion = escucharSeleccionCatalogo(documento.querySelector('[data-catalogo]'), filtros => {
        seleccion = filtros;
        void memoria.actualizar().finally(() => {
          if (seleccion === filtros) seleccion = null;
        });
      });
      opciones.alMontar?.(widget, memoria);
      // Sin esta dependencia explícita, el montaje normal sigue siendo local.
      if (opciones.integracion?.habilitada === true && opciones.integracion?.cliente) {
        try { clienteWidget = conectarClienteWidget({ ...opciones.integracion, widget }); }
        catch { widget.finalizarSolicitud('El agente no está disponible. Intenta más tarde.'); }
      } else if (CONFIGURACION_PUBLICA.agenteHabilitado === true && !clienteWidget) {
        widget.establecerDisponibilidad?.('Conectando');
        const ciclo = ++cicloIntegracion;
        void habilitarAgenteProductivo(widget, () => activa && ciclo === cicloIntegracion, ventana).then(conexion => {
          if (!conexion) return;
          if (ciclo !== cicloIntegracion || !widget.raiz?.isConnected) conexion.desmontar();
          else clienteWidget = conexion;
        });
      }
    }
  };
  const desconectar = () => {
    if (!activa) return;
    activa = false;
    ventana.removeEventListener('pagehide', alOcultar); ventana.removeEventListener('pageshow', alMostrar);
    alOcultar(); conexiones.delete(ventana);
  };
  conexiones.set(ventana, { mostrar: alMostrar, desconectar });
  ventana.addEventListener('pagehide', alOcultar); ventana.addEventListener('pageshow', alMostrar);
  alMostrar(); return desconectar;
}

const UUID_AGENTE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const borradorAgenteValido = b => b && typeof b === 'object' && !Array.isArray(b)
  && Object.keys(b).sort().join(',') === 'campusId,campusNombre,categoriaId,categoriaNombre,condicion,descripcion,precioCentimos,titulo'
  && typeof b.titulo === 'string' && !!b.titulo.trim() && Array.from(b.titulo).length <= 100
  && typeof b.descripcion === 'string' && !!b.descripcion.trim() && Array.from(b.descripcion).length <= 1000
  && UUID_AGENTE.test(b.categoriaId) && UUID_AGENTE.test(b.campusId)
  && typeof b.categoriaNombre === 'string' && !!b.categoriaNombre.trim() && Array.from(b.categoriaNombre).length <= 150
  && typeof b.campusNombre === 'string' && !!b.campusNombre.trim() && Array.from(b.campusNombre).length <= 150
  && Number.isSafeInteger(b.precioCentimos) && b.precioCentimos > 0
  && ['nuevo', 'como_nuevo', 'buen_estado', 'usado'].includes(b.condicion);
const mismaIdentidadAgente = (a, b) => a?.id === b?.id && a?.sesionId === b?.sesionId;

async function identidadVerificadaAgente() {
  const r = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  const d = r?.datos;
  return r?.ok && UUID_AGENTE.test(d?.id ?? '') && UUID_AGENTE.test(d?.sesionId ?? '')
    ? { id: d.id.toLowerCase(), sesionId: d.sesionId.toLowerCase() } : null;
}

async function habilitarAgenteProductivo(widget, vigente, ventana) {
  const obtenerToken = async ({ signal } = {}) => {
    if (signal?.aborted) return null;
    const antes = await identidadVerificadaAgente();
    if (!antes || signal?.aborted) return null;
    const cliente = await obtenerClienteSupabase();
    if (!cliente?.ok || signal?.aborted) return null;
    let sesion;
    try { sesion = await cliente.datos.auth.getSession(); } catch { return null; }
    const token = sesion?.data?.session?.access_token;
    if (sesion?.error || typeof token !== 'string' || !token.trim()
      || sesion.data.session.user?.id?.toLowerCase() !== antes.id || signal?.aborted) return null;
    const despues = await identidadVerificadaAgente();
    return mismaIdentidadAgente(antes, despues) ? token : null;
  };
  const cliente = crearClienteAgente({ obtenerToken });
  const identidad = await identidadVerificadaAgente().catch(() => null);
  if (!vigente() || !widget.raiz?.isConnected) return null;
  const enPublicar = ventana.location.pathname === '/pages/marketplace/publicar.html';
  let capturaFormulario = null, borradorCapturado = null;
  const capturarCampos = () => ventana.CampusLoopPublicarBorrador?.capturar?.()
    ?? ['input-titulo', 'input-descripcion', 'input-categoria', 'input-condicion', 'input-precio', 'input-campus']
      .map(id => ventana.document.getElementById(id)?.value ?? '');
  const clavePreparacion = 'campusloop.agente.preparacion.v1';
  const claveBusqueda = 'campusloop.agente.busqueda.v1';
  let preparacion = null, preparacionPausada = false;
  let busquedaActiva = [];
  if (identidad) try {
    const guardada = JSON.parse(ventana.sessionStorage.getItem(claveBusqueda) || 'null');
    if (guardada?.actor === identidad.id && guardada?.sesion === identidad.sesionId
      && Number.isSafeInteger(guardada.vence) && guardada.vence > Date.now()
      && Array.isArray(guardada.consultas) && guardada.consultas.length > 0 && guardada.consultas.length <= 5
      && guardada.consultas.every(x => typeof x === 'string' && x.trim() && x.length <= 500)) {
      busquedaActiva = guardada.consultas;
    } else if (guardada) ventana.sessionStorage.removeItem(claveBusqueda);
  } catch { /* El contexto de búsqueda es opcional. */ }
  const borrarBusqueda = () => {
    busquedaActiva = [];
    try { ventana.sessionStorage.removeItem(claveBusqueda); } catch { /* Opcional. */ }
  };
  const persistirBusqueda = () => {
    if (!identidad || !busquedaActiva.length) return;
    try { ventana.sessionStorage.setItem(claveBusqueda, JSON.stringify({ actor: identidad.id,
      sesion: identidad.sesionId, vence: Date.now() + 2 * 60 * 60 * 1000, consultas: busquedaActiva })); }
    catch { /* Opcional. */ }
  };
  if (identidad) try {
    const guardada = JSON.parse(ventana.sessionStorage.getItem(clavePreparacion) || 'null');
    const clavesParciales = ['producto', 'titulo', 'descripcion', 'categoria', 'categoriaId',
      'condicion', 'precioCentimos', 'campusId'];
    const datosValidos = guardada?.datos && typeof guardada.datos === 'object'
      && !Array.isArray(guardada.datos) && Object.keys(guardada.datos).every(clave => clavesParciales.includes(clave))
      && clavesParciales.every(clave => guardada.datos[clave] == null
        || (clave === 'precioCentimos' ? Number.isSafeInteger(guardada.datos[clave]) && guardada.datos[clave] > 0
          : typeof guardada.datos[clave] === 'string' && guardada.datos[clave].length <= 1000));
    if (guardada?.actor === identidad.id && guardada?.sesion === identidad.sesionId
      && Number.isSafeInteger(guardada.vence) && guardada.vence > Date.now()
      && datosValidos) { preparacion = guardada.datos; preparacionPausada = guardada.pausada === true; }
    else if (guardada) ventana.sessionStorage.removeItem(clavePreparacion);
  } catch { /* El estado parcial es opcional. */ }
  const persistirPreparacion = () => {
    if (!identidad || !preparacion) return;
    try { ventana.sessionStorage.setItem(clavePreparacion, JSON.stringify({ actor: identidad.id,
      sesion: identidad.sesionId, vence: Date.now() + 2 * 60 * 60 * 1000, pausada: preparacionPausada, datos: preparacion })); }
    catch { /* El estado parcial es opcional. */ }
  };
  let campusConsultado = false;
  const completarCampusPropio = () => {
    if (campusConsultado || !identidad) return;
    campusConsultado = true;
    void consultarMiPerfil().then(async perfil => {
      if (!vigente() || !preparacion || !UUID_AGENTE.test(perfil?.datos?.campusId ?? '')
        || !mismaIdentidadAgente(identidad, await identidadVerificadaAgente())) return;
      if (!preparacion.campusId) preparacion.campusId = perfil.datos.campusId;
      persistirPreparacion();
    }).catch(() => {});
  };
  if (preparacion) completarCampusPropio();
  const borrarPreparacion = () => {
    preparacion = null; preparacionPausada = false;
    if (identidad) descartarPreparacionGuardadaAgente(ventana.sessionStorage, identidad.id, identidad.sesionId);
  };
  const normalizar = texto => texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const precioACentimos = valor => {
    if (typeof valor !== 'string' || !/^\d{1,12}(?:[.,]\d{1,2})?$/.test(valor.trim())) return null;
    const [entero, fraccion = ''] = valor.trim().split(/[.,]/);
    const total = Number(entero) * 100 + Number(fraccion.padEnd(2, '0'));
    return Number.isSafeInteger(total) && total > 0 ? total : null;
  };
  const textoSeguro = valor => typeof valor === 'string'
    && !/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|\bwww\.|\b(?:eyJ[A-Za-z0-9_-]{20,}|sb_(?:secret|publishable)_[A-Za-z0-9_-]{12,})|\b(?:contraseña|contrasena|password|token|tarjeta bancaria)\s*[:=]|\+\d[\d\s().-]{7,}\d|\b9\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/i.test(valor);
  const etiquetaSeleccionada = id => {
    const select = ventana.document.getElementById(id);
    const opcion = select?.selectedOptions?.[0];
    return UUID_AGENTE.test(select?.value ?? '') && opcion?.value === select?.value && textoSeguro(opcion?.textContent)
      ? opcion.textContent.trim().slice(0, 150) : '';
  };
  const prepararMensaje = mensaje => {
    const intencion = clasificarIntencionAgente(mensaje, { preparacionActiva: !!preparacion,
      pausada: preparacionPausada, enPublicar, busquedaActiva: busquedaActiva.length > 0 });
    if (intencion === 'busqueda') {
      if (!textoSeguro(mensaje)) { borrarBusqueda(); return mensaje; }
      busquedaActiva = continuarBusquedaAgente(busquedaActiva, mensaje);
      persistirBusqueda();
      if (preparacion) { preparacionPausada = true; persistirPreparacion(); }
      return busquedaActiva.join(' ');
    }
    borrarBusqueda();
    if (intencion === 'cancelar_publicacion') {
      borrarPreparacion(); widget.descartarBorrador?.();
      capturaFormulario = null; borradorCapturado = null;
      try {
        const traslado = JSON.parse(ventana.sessionStorage.getItem('campusloop.agente.borrador-publicacion.v1') || 'null');
        if (traslado?.actor === identidad?.id && traslado?.sesion === identidad?.sesionId)
          ventana.sessionStorage.removeItem('campusloop.agente.borrador-publicacion.v1');
      } catch { /* El formulario manual permanece intacto. */ }
      return mensaje;
    }
    if (intencion === 'pausar_publicacion') {
      if (preparacion) { preparacionPausada = true; persistirPreparacion(); }
      return mensaje;
    }
    if (intencion === 'retomar_publicacion' && preparacion) preparacionPausada = false;
    if (!['publicacion', 'retomar_publicacion'].includes(intencion)) return mensaje;
    const textoNormal = normalizar(mensaje);
    const inicia = intencion === 'publicacion' && (/\b(?:vender|publicar|preparar (?:una? )?publicacion|mejorar? (?:el )?(?:titulo|descripcion))\b|\bdescripcion de mi publicacion\b/.test(textoNormal)
      || enPublicar && /\b(?:sugiereme|sugerir|sugiere|estimar)\s+(?:un\s+)?precio\b|\b(?:cuanto pedir|cuanto cobrar)\b/.test(textoNormal));
    if (inicia && !preparacion) preparacion = { producto: null, titulo: null, descripcion: null,
      categoria: null, categoriaId: null, condicion: null, precioCentimos: null,
      campusId: null };
    if (preparacion) preparacionPausada = false;
    if (preparacion) completarCampusPropio();
    if (preparacion) {
      const producto = /\b(?:vender|publicar)\s+(?:una?\s+)?(.{3,100})/i.exec(mensaje)?.[1];
      if (producto && !preparacion.producto) preparacion.producto = producto.trim().replace(/[.!?]+$/, '');
      const categoriaExplicita = /\bcategor[ií]a\s*[:=]\s*([^.,;\n]{2,80})/i.exec(mensaje)?.[1];
      if (categoriaExplicita) preparacion.categoria = categoriaExplicita.trim();
      const precio = /(?:\bprecio\s*(?::|de|es)?\s*|\bs\/\s*)(\d{1,6}(?:[.,]\d{1,2})?)(?![\w-])|\b(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:soles|pen)\b/i.exec(textoNormal);
      const centimos = precioACentimos(precio?.[1] ?? precio?.[2]);
      if (centimos) preparacion.precioCentimos = centimos;
      if (/\bcomo nuevo\b/.test(textoNormal)) preparacion.condicion = 'como_nuevo';
      else if (/\bbuen estado\b/.test(textoNormal)) preparacion.condicion = 'buen_estado';
      else if (/\bnuevo\b/.test(textoNormal)) preparacion.condicion = 'nuevo';
      else if (/\busad[oa]\b/.test(textoNormal)) preparacion.condicion = 'usado';
    }
    if (!preparacion && !(enPublicar && /(mejor|redact|suger|vend|public|borrador)/i.test(mensaje))) return mensaje;
    const campo = id => ventana.document.getElementById(id)?.value?.trim() || '';
    const titulo = campo('input-titulo');
    const descripcion = campo('input-descripcion');
    if (preparacion) {
      if (titulo) preparacion.titulo = titulo.slice(0, 100);
      if (descripcion) preparacion.descripcion = descripcion.slice(0, 1000);
      if (UUID_AGENTE.test(campo('input-categoria'))) preparacion.categoriaId = campo('input-categoria');
      if (etiquetaSeleccionada('input-categoria')) preparacion.categoria = etiquetaSeleccionada('input-categoria');
      if (UUID_AGENTE.test(campo('input-campus'))) preparacion.campusId = campo('input-campus');
      if (campo('input-condicion')) preparacion.condicion = campo('input-condicion');
      if (campo('input-precio')) preparacion.precioCentimos = precioACentimos(campo('input-precio')) ?? preparacion.precioCentimos;
      persistirPreparacion();
    }
    const datos = [
      titulo && textoSeguro(titulo) && 'Título escrito por la persona: ' + titulo.slice(0, 100),
      descripcion && textoSeguro(descripcion) && 'Descripción escrita por la persona: ' + descripcion.slice(0, 1000),
      etiquetaSeleccionada('input-categoria') && 'Categoría seleccionada: ' + etiquetaSeleccionada('input-categoria'),
      precioACentimos(campo('input-precio')) && 'Precio indicado en soles: ' + campo('input-precio').slice(0, 18),
      ['nuevo', 'como_nuevo', 'buen_estado', 'usado'].includes(campo('input-condicion'))
        && 'Condición seleccionada: ' + campo('input-condicion'),
      etiquetaSeleccionada('input-campus') && 'Campus seleccionado: ' + etiquetaSeleccionada('input-campus'),
      ventana.document.getElementById('input-fotografia')?.files?.length && 'Fotografía seleccionada: sí; su contenido no se envió ni analizó.',
    ].filter(Boolean).join('\n');
    const resumen = preparacion ? Object.entries(preparacion).filter(([clave, valor]) => !clave.endsWith('Id')
      && valor !== null && valor !== '' && textoSeguro(String(valor)))
      .map(([clave, valor]) => `${clave}: ${String(valor).slice(0, 1000)}`).join('\n') : '';
    if (!datos && !resumen && !preparacion) return mensaje;
    return (mensaje + (preparacion ? '\nPreparar publicación en curso.' : '')
      + '\nDatos actuales del formulario, aportados por la persona:\n' + datos
      + (resumen ? '\nDatos parciales aportados durante esta sesión:\n' + resumen : '')
      + '\nLa fotografía seleccionada no se envió al modelo; no afirmes que la analizaste. No inventes características.').slice(0, 2000);
  };
  const guardar = identidad ? estado => {
    try {
      const conversacion = { historial: Array.isArray(estado?.historial) ? estado.historial.slice(-8) : [],
        visual: Array.isArray(estado?.visual) ? estado.visual.slice(-20) : [],
        borrador: borradorAgenteValido(estado?.borrador) ? estado.borrador : null,
        abierta: estado?.abierta === true };
      const valor = JSON.stringify({ version: 1, actor: identidad.id, sesion: identidad.sesionId,
        vence: Date.now() + 2 * 60 * 60 * 1000, conversacion });
      if (valor.length <= 24000) ventana.sessionStorage.setItem('campusloop.agente.conversacion.v1', valor);
    } catch { /* El almacenamiento local de contexto es opcional. */ }
  } : null;
  const eliminarEstado = () => {
    if (!identidad) return;
    try {
      const guardado = JSON.parse(ventana.sessionStorage.getItem('campusloop.agente.conversacion.v1') || 'null');
      if (guardado?.actor === identidad.id && guardado?.sesion === identidad.sesionId) {
        ventana.sessionStorage.removeItem('campusloop.agente.conversacion.v1');
      }
      const parcial = JSON.parse(ventana.sessionStorage.getItem(clavePreparacion) || 'null');
      if (parcial?.actor === identidad.id && parcial?.sesion === identidad.sesionId)
        ventana.sessionStorage.removeItem(clavePreparacion);
      const busqueda = JSON.parse(ventana.sessionStorage.getItem(claveBusqueda) || 'null');
      if (busqueda?.actor === identidad.id && busqueda?.sesion === identidad.sesionId)
        ventana.sessionStorage.removeItem(claveBusqueda);
    } catch { /* Nada que restaurar. */ }
  };
  // conectarClienteWidget ya revalida Auth y la generación de sesión justo
  // antes de invocar este puerto local. Debe ser síncrono: el puente rechaza
  // Promises porque no equivalen a que el formulario haya aceptado el borrador.
  const aplicarBorrador = borrador => {
    if (!identidad || !vigente() || !widget.raiz?.isConnected
      || !borradorAgenteValido(borrador)) return false;
    if (enPublicar) {
      if (!capturaFormulario) capturaFormulario = capturarCampos();
      const aplicado = ventana.CampusLoopPublicarBorrador?.aplicar?.(borrador, capturaFormulario) === true;
      if (!aplicado) return false;
      capturaFormulario = null;
      borrarPreparacion();
      return true;
    }
    try {
      ventana.sessionStorage.setItem('campusloop.agente.borrador-publicacion.v1', JSON.stringify({
        version: 1, actor: identidad.id, sesion: identidad.sesionId,
        vence: Date.now() + 15 * 60 * 1000, borrador,
      }));
      borrarPreparacion();
      ventana.location.assign('/pages/marketplace/publicar.html');
      return true;
    } catch { return false; }
  };

  let recuperaciones = Promise.resolve();
  const consultasRestauradas = new Map();
  const recuperarConsulta = tipo => {
    if (consultasRestauradas.has(tipo)) return consultasRestauradas.get(tipo);
    const tarea = recuperaciones.catch(() => null).then(async () => {
    if (!identidad || !['cuenta_propietaria', 'estado_vendedor', 'publicaciones_propias', 'resultado_titular'].includes(tipo)
      || !vigente()) return null;
    const antes = await identidadVerificadaAgente();
    if (!mismaIdentidadAgente(identidad, antes)) return null;
    let salida = null;
    if (tipo === 'estado_vendedor') {
      const r = await consultarEstadoVendedor();
      if (r?.ok) salida = { tipo, estado: r.datos.estado, vendedorActivado: r.datos.estado === 'APROBADO' };
    } else if (tipo === 'resultado_titular') {
      const r = await consultarMisReservas();
      if (r?.ok) {
        const reservas = r.datos.slice(0, 24);
        const sdk = await obtenerClienteSupabase();
        const ids = [...new Set(reservas.map(item => item.articuloId))];
        const consulta = sdk?.ok && ids.length
          ? await sdk.datos.from('articulos').select('id,titulo,precio_centimos').in('id', ids)
          : sdk?.ok ? { data: [], error: null } : null;
        if (consulta && !consulta.error && Array.isArray(consulta.data)) {
          const articulos = new Map(consulta.data.map(item => [item.id, item]));
          salida = { tipo, datos: { destino: 'titular', reservas: reservas.map(item => {
            const articulo = articulos.get(item.articuloId);
            return { id: item.id, titulo: articulo?.titulo ?? null,
              precioCentimos: articulo ? Number(articulo.precio_centimos) : null,
              estado: item.estado, rol: item.compradorId === identidad.id ? 'comprador' : 'vendedor',
              fecha: item.actualizadoEn, enlace: `/pages/reservas/reservas.html?reservaId=${item.id}` };
          }) } };
        }
      }
    } else if (tipo === 'publicaciones_propias') {
      const r = await consultarMisPublicaciones();
      if (r?.ok) salida = { tipo, articulos: r.datos.filas.map(item => ({ id: item.id, titulo: item.titulo,
        precioCentimos: item.precioCentimos, moneda: 'PEN', estado: item.estado })) };
    } else {
      const [p, e] = await Promise.all([consultarMiPerfil(), consultarEstadoVendedor()]);
      if (p?.ok && e?.ok) {
        let campus = null, universidad = null;
        if (p.datos.campusId) {
          const sdk = await obtenerClienteSupabase();
          const c = sdk?.ok ? await sdk.datos.from('campus').select('nombre,universidad_id').eq('id', p.datos.campusId).maybeSingle() : null;
          if (c?.data && !c.error) {
            campus = c.data.nombre;
            const u = await sdk.datos.from('universidades').select('nombre').eq('id', c.data.universidad_id).maybeSingle();
            if (!u.error) universidad = u.data?.nombre ?? null;
          }
        }
        salida = { tipo, cuenta: { nombre: p.datos.nombreVisible, universidad, campus, estadoVendedor: e.datos.estado } };
      }
    }
    const despues = await identidadVerificadaAgente();
    return vigente() && mismaIdentidadAgente(identidad, despues) ? salida : null;
    });
    recuperaciones = tarea;
    consultasRestauradas.set(tipo, tarea);
    return tarea;
  };
  const aplicarBorradorRestaurado = async borrador => {
    if (!identidad || !vigente() || !mismaIdentidadAgente(identidad, await identidadVerificadaAgente())) return false;
    return aplicarBorrador(borrador);
  };

  if (identidad) {
    try {
      const guardado = JSON.parse(ventana.sessionStorage.getItem('campusloop.agente.conversacion.v1') || 'null');
      if (guardado?.version === 1 && guardado.actor === identidad.id && guardado.sesion === identidad.sesionId
        && Number.isSafeInteger(guardado.vence) && guardado.vence > Date.now()
        && guardado.conversacion && typeof widget.restaurarEstadoConversacion === 'function') {
        if (!widget.restaurarEstadoConversacion(guardado.conversacion, aplicarBorradorRestaurado, recuperarConsulta)) {
          ventana.sessionStorage.removeItem('campusloop.agente.conversacion.v1');
        } else if (borradorAgenteValido(guardado.conversacion.borrador)) {
          if (enPublicar) capturaFormulario = capturarCampos();
          borradorCapturado = JSON.stringify(guardado.conversacion.borrador);
        }
      } else if (guardado) ventana.sessionStorage.removeItem('campusloop.agente.conversacion.v1');
    } catch { try { ventana.sessionStorage.removeItem('campusloop.agente.conversacion.v1'); } catch { /* Opcional. */ } }
  }

  try {
    const conexion = conectarClienteWidget({ widget, cliente, identidadInicial: identidad, prepararMensaje,
      alCambiarEstado: estado => {
        if (!borradorAgenteValido(estado?.borrador)) return;
        const firmaBorrador = JSON.stringify(estado.borrador);
        if (firmaBorrador === borradorCapturado) return;
        if (enPublicar && firmaBorrador !== borradorCapturado) capturaFormulario = capturarCampos();
        borradorCapturado = firmaBorrador;
        preparacionPausada = false;
        preparacion = { producto: preparacion?.producto ?? estado.borrador.titulo,
          titulo: estado.borrador.titulo, descripcion: estado.borrador.descripcion,
          categoria: estado.borrador.categoriaNombre, categoriaId: estado.borrador.categoriaId,
          condicion: estado.borrador.condicion,
          precioCentimos: estado.borrador.precioCentimos, campusId: estado.borrador.campusId };
        persistirPreparacion();
      },
      obtenerContexto: mensajeActual => {
        const intencion = clasificarIntencionAgente(mensajeActual, { preparacionActiva: !!preparacion,
          pausada: preparacionPausada, busquedaActiva: busquedaActiva.length > 0 });
        if (intencion !== 'general') return [];
        const historial = widget.obtenerHistorial();
        let corte = -1;
        historial.forEach((item, indice) => {
          if (item.rol === 'usuario' && clasificarIntencionAgente(item.texto) !== 'general') corte = indice;
        });
        const contexto = historial.slice(corte + 1).filter(item => textoSeguro(item.texto))
          .map(item => ({
          role: item.rol === 'usuario' ? 'user' : 'assistant', content: item.texto,
        }));
        const ultimo = contexto.at(-1);
        if (ultimo?.role === 'user' && ultimo.content === mensajeActual) contexto.pop();
        return contexto.slice(-8);
      },
      aplicarBorrador: identidad ? aplicarBorrador : undefined,
      alLimpiarEstado: eliminarEstado,
    });
    widget.establecerDisponibilidad?.(identidad ? 'Conectando' : 'Inicia sesión para utilizar el agente');
    let dejarPersistencia = () => {};
    if (guardar) {
      const escuchar = widget.escucharCambiosConversacion;
      dejarPersistencia = typeof escuchar === 'function' ? escuchar(guardar) : () => {};
      guardar(widget.obtenerEstadoConversacion());
    }
    return { desmontar() { dejarPersistencia(); conexion.desmontar(); } };
  } catch { widget.finalizarSolicitud('El agente no está disponible. Puedes seguir utilizando el marketplace.'); return null; }
}

/* Eventos: módulos ES diferidos; no suscripciones Auth ni llamadas de red hasta habilitar el montaje. */
if (typeof document !== 'undefined') iniciarAgente(document);
