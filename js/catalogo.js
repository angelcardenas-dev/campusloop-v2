import { consultarCatalogo } from './articulos.js';
import { consultarCategorias, consultarUniversidades, consultarCampus } from './directorios.js';
import { resolverFotoPrivada } from './operaciones-tb4.js';
import { CONFIGURACION_PUBLICA, validarConfiguracionPublica } from './config-publica.js';
import { obtenerUsuarioActual, escucharCambiosAuth } from './auth.js';

/* Datos */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ORDENES_UI = ['recientes', 'precio-menor', 'precio-mayor'];
const CAMPOS_FILTROS = ['busqueda', 'categorias', 'universidad', 'campus', 'estados', 'condiciones',
  'precioMinimoCentimos', 'precioMaximoCentimos', 'orden'];
const ESTADOS_ARTICULO = Object.freeze({ disponible: { texto: 'Disponible', tono: 'positivo' },
  reservado: { texto: 'Reservado', tono: 'aviso' }, vendido: { texto: 'Vendido', tono: 'neutral' } });
const CONDICIONES_ARTICULO = ['nuevo', 'como_nuevo', 'buen_estado', 'usado'];
const ETIQUETAS_CONDICION = Object.freeze({ nuevo: 'Nuevo', como_nuevo: 'Como nuevo', buen_estado: 'Buen estado', usado: 'Usado' });
const MENSAJES = Object.freeze({
  PENDIENTE: 'Preparando la consulta del catálogo…',
  VALIDACION: 'Revisa la búsqueda, las opciones y los precios. Usa importes no negativos con hasta dos decimales.',
  RED: 'No se pudo consultar el catálogo. Conservamos tus filtros; puedes reintentar.',
  LIMITE: 'El servicio alcanzó su límite. Espera antes de reintentar.',
  NO_AUTORIZADO: 'El servicio necesita un acceso autorizado. No se consultaron datos privados.',
  CONFIGURACION: 'El catálogo no está configurado. Revisa la configuración pública del servicio.',
  RESPUESTA_INVALIDA: 'La respuesta no cumple el contrato de presentación. No se muestran artículos inventados.',
  TIEMPO_AGOTADO: 'La consulta tardó demasiado. Conservamos tus filtros; puedes reintentar.',
  SERVIDOR: 'No se pudo completar la consulta. Conservamos tus filtros; puedes reintentar.',
});
const montajes = new WeakMap();
const copia = valor => JSON.parse(JSON.stringify(valor));
const texto = (valor, maximo) => typeof valor === 'string' && valor.trim().length > 0
  && Array.from(valor).length <= maximo && !/[\u0000-\u001f\u007f]/.test(valor);
const esId = valor => typeof valor === 'string' && UUID.test(valor);
const mensajeError = codigo => Object.hasOwn(MENSAJES, codigo) ? MENSAJES[codigo] : MENSAJES.SERVIDOR;

/* Funciones: estado de filtros de UI, no parámetros SQL ni REST */
export function filtrosIniciales() {
  return { busqueda: '', categorias: [], universidad: '', campus: '', estados: [], condiciones: [],
    precioMinimo: '', precioMaximo: '', orden: 'recientes' };
}
export function precioACentimos(valor) {
  if (typeof valor !== 'string') throw new TypeError('Importe inválido');
  const limpio = valor.trim();
  if (!limpio) return null;
  if (!/^\d{1,16}(?:[.,]\d{1,2})?$/.test(limpio)) throw new TypeError('Importe inválido');
  const [entero, fraccion = ''] = limpio.split(/[.,]/);
  const centimos = Number(entero) * 100 + Number(fraccion.padEnd(2, '0'));
  if (!Number.isSafeInteger(centimos)) throw new TypeError('Importe inválido');
  return centimos;
}
export function opcionesDePresentacion(opciones = {}) {
  const resultado = {};
  for (const grupo of ['categorias', 'universidades', 'campus', 'estados', 'condiciones']) {
    const lista = opciones[grupo] ?? [];
    if (!Array.isArray(lista) || lista.length > 200) throw new TypeError('Opciones de catálogo inválidas');
    const valores = new Set();
    resultado[grupo] = Array.from(lista, item => {
      const valor = grupo === 'estados' || grupo === 'condiciones' ? item?.valor : item?.id;
      if (!texto(item?.etiqueta, 100) || !texto(valor, 100) || valores.has(valor)
        || (!['estados', 'condiciones'].includes(grupo) && !esId(valor))) throw new TypeError('Opciones de catálogo inválidas');
      valores.add(valor);
      if (grupo === 'campus' && !esId(item.universidadId)) throw new TypeError('Relación de campus inválida');
      return grupo === 'campus' ? { id: valor, etiqueta: item.etiqueta, universidadId: item.universidadId }
        : ['estados', 'condiciones'].includes(grupo) ? { valor, etiqueta: item.etiqueta } : { id: valor, etiqueta: item.etiqueta };
    });
  }
  if (resultado.campus.some(c => !resultado.universidades.some(u => u.id === c.universidadId))) throw new TypeError('Universidad de campus desconocida');
  return resultado;
}
function validarFiltros(entrada, opciones) {
  const iniciales = filtrosIniciales();
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)
    || Object.keys(entrada).some(clave => !Object.hasOwn(iniciales, clave))) throw new TypeError('Filtros inválidos');
  const f = { ...iniciales, ...entrada };
  if (typeof f.busqueda !== 'string' || Array.from(f.busqueda).length > 120
    || /[\u0000-\u001f\u007f]/.test(f.busqueda) || !ORDENES_UI.includes(f.orden)) throw new TypeError('Filtros inválidos');
  for (const grupo of ['categorias', 'estados', 'condiciones']) {
    if (!Array.isArray(f[grupo]) || f[grupo].length > 200 || new Set(f[grupo]).size !== f[grupo].length
      || !Array.from(f[grupo]).every(v => opciones[grupo].some(o => (o.id ?? o.valor) === v))) throw new TypeError('Selección inválida');
  }
  if (typeof f.universidad !== 'string' || typeof f.campus !== 'string'
    || (f.universidad && !opciones.universidades.some(u => u.id === f.universidad))
    || (f.campus && !opciones.campus.some(c => c.id === f.campus && c.universidadId === f.universidad))) throw new TypeError('Campus inválido');
  const minimo = precioACentimos(f.precioMinimo), maximo = precioACentimos(f.precioMaximo);
  if (minimo !== null && maximo !== null && minimo > maximo) throw new TypeError('Rango inválido');
  return { busqueda: f.busqueda.trim(), categorias: [...f.categorias], universidad: f.universidad,
    campus: f.campus, estados: [...f.estados], condiciones: [...f.condiciones],
    precioMinimoCentimos: minimo, precioMaximoCentimos: maximo, orden: f.orden };
}
export function crearRutaDetalle(id, parametro) {
  if (!esId(id) || typeof parametro !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(parametro)) return null;
  return `/pages/marketplace/detalle.html?${new URLSearchParams({ [parametro]: id })}`;
}
function origenesImagenValidos(origenes) {
  return Array.isArray(origenes) && origenes.every(origen => {
    try { const url = new URL(origen); return url.protocol === 'https:' && url.origin === origen; } catch { return false; }
  });
}
function fotoSegura(foto, origenes, fotoFirmada = false) {
  if (!foto || !texto(foto.alt, 300) || typeof foto.url !== 'string') return null;
  if (/^assets\/images\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)$/i.test(foto.url)) return { url: foto.url, alt: foto.alt };
  try {
    const url = new URL(foto.url);
    if (url.protocol !== 'https:' || !origenes.includes(url.origin) || url.username || url.password || url.hash) return null;
    if (fotoFirmada) {
      const tokens = url.searchParams.getAll('token');
      if (!/^\/storage\/v1\/object\/sign\/articulos\/[0-9a-f-]+\/[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)$/.test(url.pathname)
        || tokens.length !== 1 || !tokens[0] || [...url.searchParams.keys()].length !== 1) return null;
      return { url: url.href, alt: foto.alt };
    }
    if (!url.search) return { url: url.href, alt: foto.alt };
  } catch { /* Una foto insegura se sustituye, sin intentar cargarla. */ }
  return null;
}
function validarVista(vista, origenes, detalle, fotoRemotaObligatoria = false, fotoFirmada = false) {
  if (!vista || !esId(vista.id) || !texto(vista.titulo, 100) || vista.moneda !== 'PEN'
    || !Number.isSafeInteger(vista.precioCentimos) || vista.precioCentimos < 0) throw new TypeError('Vista inválida');
  for (const clave of ['categoriaTexto', 'ubicacionTexto', 'vendedorTexto', 'estadoTexto', 'condicionTexto']) {
    if (vista[clave] != null && !texto(vista[clave], 200)) throw new TypeError('Texto de vista inválido');
  }
  if (vista.tono != null && !['neutral', 'positivo', 'aviso'].includes(vista.tono)) throw new TypeError('Tono de vista inválido');
  const foto = fotoSegura(vista.foto, origenes, fotoFirmada);
  // El DTO real exige fotografía HTTPS; conservar el fallback de las vistas de prueba.
  if (fotoRemotaObligatoria && (!foto || !foto.url.startsWith('https://'))) throw new TypeError('Fotografía no permitida');
  return { id: vista.id, titulo: vista.titulo, moneda: 'PEN', precioCentimos: vista.precioCentimos,
    categoriaTexto: vista.categoriaTexto ?? null, condicionTexto: vista.condicionTexto ?? null, ubicacionTexto: vista.ubicacionTexto ?? null,
    vendedorTexto: vista.vendedorTexto ?? null, estadoTexto: vista.estadoTexto ?? null, tono: vista.tono ?? 'neutral',
    foto, detalle: detalle.habilitado === true ? crearRutaDetalle(vista.id, detalle.parametro) : null };
}

/* Funciones: adaptadores del contrato de catálogo, sin construir consultas ni URLs REST. */
export function adaptarFiltros(seleccion) {
  if (!seleccion || typeof seleccion !== 'object' || Array.isArray(seleccion)
    || Object.keys(seleccion).length !== CAMPOS_FILTROS.length
    || !CAMPOS_FILTROS.every(campo => Object.hasOwn(seleccion, campo))) throw new TypeError('Filtros normalizados incompatibles');
  if (typeof seleccion.busqueda !== 'string' || Array.from(seleccion.busqueda).length > 120
    || /[\u0000-\u001f\u007f]/.test(seleccion.busqueda) || !ORDENES_UI.includes(seleccion.orden)) throw new TypeError('Filtros incompatibles');
  for (const grupo of ['categorias', 'estados', 'condiciones']) {
    const lista = seleccion[grupo];
    if (!Array.isArray(lista) || lista.length > 200 || new Set(lista).size !== lista.length
      || !Array.from(lista).every(valor => grupo === 'categorias' ? esId(valor)
        : typeof valor === 'string' && (grupo === 'estados' ? Object.hasOwn(ESTADOS_ARTICULO, valor)
          : CONDICIONES_ARTICULO.includes(valor)))) throw new TypeError('Selección incompatible');
  }
  for (const campo of ['universidad', 'campus']) {
    if (seleccion[campo] !== '' && !esId(seleccion[campo])) throw new TypeError('Identificador incompatible');
  }
  for (const campo of ['precioMinimoCentimos', 'precioMaximoCentimos']) {
    const valor = seleccion[campo];
    if (valor !== null && (!Number.isSafeInteger(valor) || valor < 0)) throw new TypeError('Precio incompatible');
  }
  if (seleccion.precioMinimoCentimos !== null && seleccion.precioMaximoCentimos !== null
    && seleccion.precioMinimoCentimos > seleccion.precioMaximoCentimos) throw new TypeError('Rango incompatible');
  // Copiar todos los campos; rechazar extensiones desconocidas en lugar de omitir filtros.
  return Object.fromEntries(CAMPOS_FILTROS.map(campo => [campo,
    Array.isArray(seleccion[campo]) ? [...seleccion[campo]] : seleccion[campo]]));
}

export function adaptarArticulo(dto, { origenesImagen = [], presentacionPrivada } = {}) {
  if (!origenesImagenValidos(origenesImagen) || !dto || typeof dto !== 'object' || Array.isArray(dto)
    || typeof dto.estado !== 'string' || !Object.hasOwn(ESTADOS_ARTICULO, dto.estado)
    || !dto.imagen || typeof dto.imagen !== 'object' || Array.isArray(dto.imagen)
    || dto.imagen.proveedor !== 'supabase' || (typeof dto.imagen.url !== 'string' && dto.imagen.acceso !== 'privado')) throw new TypeError('DTO incompatible');
  const estado = ESTADOS_ARTICULO[dto.estado];
  const privada = dto.imagen.acceso === 'privado';
  let foto = privada ? null : { url: dto.imagen.url, alt: dto.titulo };
  if (privada && dto.imagen.bucket === 'articulos' && Date.parse(presentacionPrivada?.expiraEn) > Date.now()) {
    const firma = fotoSegura({ url: presentacionPrivada.url, alt: dto.titulo }, origenesImagen, true);
    if (firma && new URL(firma.url).pathname === '/storage/v1/object/sign/articulos/' + dto.imagen.ruta) foto = firma;
  }
  const vista = validarVista({ id: dto.id, titulo: dto.titulo, moneda: dto.moneda, precioCentimos: dto.precioCentimos,
    categoriaTexto: dto.categoriaNombre ?? null, ubicacionTexto: dto.campusNombre ?? null,
    condicionTexto: ETIQUETAS_CONDICION[dto.condicion] ?? null,
    vendedorTexto: dto.vendedorNombre ?? null, estadoTexto: estado.texto, tono: estado.tono,
    foto }, origenesImagen, {}, !privada, privada);
  // La ruta de detalle la decide el controlador; no aceptar enlaces ni campos privados del DTO.
  const { detalle, ...presentacion } = vista;
  return presentacion;
}

// Solo notifica selecciones que han pasado validarFiltros. No representa resultados REST.
const observadores = new WeakMap();
export function escucharSeleccionCatalogo(raiz, callback) {
  if (!raiz) return () => {};
  const oyentes = observadores.get(raiz) ?? new Set();
  observadores.set(raiz, oyentes);
  oyentes.add(callback);
  return () => oyentes.delete(callback);
}

export function crearControladorCatalogo({ modo = 'pendiente', consultarCatalogo, adaptarFiltros, adaptarArticulo, resolverFotoPrivada,
  opciones = {}, origenesImagen = [], detalle = {}, alCambiar = () => {}, alActualizarFoto = () => {}, alSeleccionar, timeoutMs = 15000 } = {}) {
  const catalogos = opcionesDePresentacion(opciones);
  if (!origenesImagenValidos(origenesImagen) || !Number.isInteger(timeoutMs)
    || timeoutMs < 1 || timeoutMs > 20000) throw new TypeError('Configuración de presentación inválida');
  const disponible = ['prueba', 'real'].includes(modo)
    && [consultarCatalogo, adaptarFiltros, adaptarArticulo].every(fn => typeof fn === 'function');
  let secuencia = 0, actual = null, cerrada = false;
  let fotosConservadas = new Map();
  let estado = { estado: 'pendiente', mensaje: MENSAJES.PENDIENTE, vistas: [] };
  function publicar(nuevo) {
    estado = nuevo;
    try { alCambiar(copia(nuevo)); } catch { /* El consumidor gestiona sus errores de UI. */ }
    return copia(nuevo);
  }
  function cancelar() {
    secuencia++;
    actual?.cancelar();
    actual = null;
  }
  return {
    obtenerEstado: () => copia(estado),
    preparar() {
      if (cerrada) return;
      cancelar();
      fotosConservadas.clear();
      publicar(disponible ? { estado: 'preparado', mensaje: 'Filtros modificados. Pulsa Aplicar para consultar de nuevo.', vistas: [] }
        : { estado: 'pendiente', mensaje: MENSAJES.PENDIENTE, vistas: [] });
    },
    async aplicar(filtros = {}) {
      if (cerrada) return null;
      cancelar();
      let seleccion;
      try { seleccion = validarFiltros(filtros, catalogos); }
      catch { return publicar({ estado: 'error', codigo: 'VALIDACION', mensaje: MENSAJES.VALIDACION, vistas: [] }); }
      if (alSeleccionar) {
        const { categorias, estados, condiciones, precioMinimoCentimos, precioMaximoCentimos, orden } = seleccion;
        alSeleccionar({ tipo: 'busqueda_catalogo', categorias: [...categorias], estados: [...estados],
          condiciones: [...condiciones], precioMinimoCentimos, precioMaximoCentimos, orden });
      }
      if (!disponible) return publicar({ estado: 'pendiente', mensaje: MENSAJES.PENDIENTE, vistas: [] });
      let consulta;
      try {
        consulta = adaptarFiltros(copia(seleccion));
        if (!consulta || typeof consulta !== 'object' || Array.isArray(consulta) || typeof consulta.then === 'function') throw new TypeError();
      } catch { return publicar({ estado: 'error', codigo: 'CONFIGURACION', mensaje: MENSAJES.CONFIGURACION, vistas: [] }); }
      const turno = ++secuencia;
      const aborto = new AbortController();
      let rechazar, motivo;
      const interrumpida = new Promise((_, reject) => { rechazar = reject; });
      const interrumpir = codigo => { if (motivo) return; motivo = codigo; aborto.abort(); rechazar(new Error('Consulta interrumpida')); };
      const timer = setTimeout(() => interrumpir('TIEMPO_AGOTADO'), timeoutMs);
      actual = { cancelar: () => interrumpir('CANCELADO') };
      publicar({ estado: 'cargando', mensaje: modo === 'real' ? 'Consultando el catálogo…'
        : 'Prueba offline: consultando la dependencia simulada…', vistas: estado.vistas });
      try {
        const respuesta = await Promise.race([Promise.resolve().then(() => {
          if (aborto.signal.aborted) throw new Error('Consulta cancelada');
          return consultarCatalogo(consulta, { signal: aborto.signal });
        }), interrumpida]);
        if (cerrada || turno !== secuencia) return null;
        if (respuesta?.ok === false) {
          const codigo = Object.hasOwn(MENSAJES, respuesta.error?.codigo) ? respuesta.error.codigo : 'SERVIDOR';
          return publicar({ estado: 'error', codigo, mensaje: mensajeError(codigo), vistas: [] });
        }
        if (respuesta?.ok !== true || respuesta.error !== null || !Array.isArray(respuesta.datos) || respuesta.datos.length > 100) throw new TypeError('Respuesta inválida');
        const fotografiasPendientes = [];
        const siguientesFotos = new Map(fotosConservadas);
        const vistas = respuesta.datos.map(item => {
          const clave = JSON.stringify(item);
          const anterior = fotosConservadas.get(item.id);
          const privada = item?.imagen?.acceso === 'privado';
          const fotoConservada = anterior?.clave === clave && anterior.foto
            && Date.parse(anterior.expiraEn) > Date.now() + 5000 ? anterior.foto : null;
          const vista = privada ? adaptarArticulo(item, { origenesImagen }) : adaptarArticulo(item);
          if (privada && typeof resolverFotoPrivada === 'function' && !fotoConservada) fotografiasPendientes.push(item);
          siguientesFotos.set(item.id, { clave, foto: fotoConservada, expiraEn: fotoConservada ? anterior.expiraEn : null });
          return { ...validarVista(vista, origenesImagen, detalle, modo === 'real' && !privada, privada),
            foto: fotoConservada ?? vista.foto,
            fotografiaPendiente: privada && typeof resolverFotoPrivada === 'function' && !fotoConservada };
        });
        if (cerrada || turno !== secuencia) return null;
        if (new Set(vistas.map(v => v.id)).size !== vistas.length) throw new TypeError('Identificadores repetidos');
        while (siguientesFotos.size > 100) siguientesFotos.delete(siguientesFotos.keys().next().value);
        fotosConservadas = siguientesFotos;
        const publicado = publicar({ estado: vistas.length ? 'listo' : 'vacio', vistas,
          mensaje: vistas.length ? `${modo === 'prueba' ? 'Prueba offline: ' : ''}${vistas.length} ${vistas.length === 1 ? 'artículo encontrado' : 'artículos encontrados'}.`
            : modo === 'prueba' ? 'Prueba offline: no hay coincidencias en esta respuesta. Puedes limpiar los filtros.'
              : 'No hay coincidencias en esta respuesta. Puedes limpiar los filtros.' });
        for (const item of fotografiasPendientes) {
          void (async () => {
            const firma = await resolverFotoPrivada(item.id, { signal: aborto.signal, versionFoto: item.imagen?.ruta ?? '' });
            if (cerrada || turno !== secuencia || aborto.signal.aborted) return;
            const vistaFoto = validarVista(adaptarArticulo(item, { origenesImagen,
              presentacionPrivada: firma?.ok ? firma.datos : null }), origenesImagen, detalle, false, true);
            if (vistaFoto.foto) fotosConservadas.set(item.id, { ...fotosConservadas.get(item.id),
              foto: vistaFoto.foto, expiraEn: firma.datos.expiraEn });
            const siguientes = estado.vistas.map(v => v.id === item.id
              ? { ...v, foto: vistaFoto.foto, fotografiaPendiente: false } : v);
            estado = { ...estado, vistas: siguientes };
            try { alActualizarFoto({ id: item.id, foto: vistaFoto.foto }); } catch { /* La tarjeta conserva su placeholder. */ }
          })().catch(() => {
            if (cerrada || turno !== secuencia || aborto.signal.aborted) return;
            estado = { ...estado, vistas: estado.vistas.map(v => v.id === item.id
              ? { ...v, fotografiaPendiente: false } : v) };
            try { alActualizarFoto({ id: item.id, foto: null }); } catch { /* La tarjeta conserva su placeholder. */ }
          });
        }
        return publicado;
      } catch (error) {
        if (cerrada || turno !== secuencia || motivo === 'CANCELADO') return null;
        const codigo = motivo === 'TIEMPO_AGOTADO' ? motivo : error instanceof TypeError ? 'RESPUESTA_INVALIDA' : 'SERVIDOR';
        return publicar({ estado: 'error', codigo, mensaje: mensajeError(codigo), vistas: [] });
      } finally {
        clearTimeout(timer);
      }
    },
    cancelar,
    desconectar() { cerrada = true; cancelar(); fotosConservadas.clear(); },
  };
}

/* Elementos y renderizado: modelo propio de tarjeta, no DTO de PostgreSQL */
export function crearTarjeta(documento, vista) {
  const nodo = (etiqueta, clase, contenido) => {
    const elemento = documento.createElement(etiqueta); elemento.className = clase;
    if (contenido != null) elemento.textContent = contenido;
    return elemento;
  };
  const tarjeta = nodo('article', 'product-card explore-product');
  tarjeta.dataset.articuloId = vista.id;
  const media = nodo('div', 'product-card-media');
  const sinFoto = () => nodo('div', 'explore-photo-empty', 'Sin fotografía');
  if (vista.foto) {
    const img = nodo('img', ''); img.src = vista.foto.url; img.alt = vista.foto.alt;
    img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => { img.replaceWith(sinFoto()); }, { once: true });
    media.append(img);
  } else {
    const placeholder = sinFoto();
    if (vista.fotografiaPendiente) placeholder.textContent = 'Cargando fotografía…';
    media.append(placeholder);
  }
  if (vista.estadoTexto) media.append(nodo('span', `status ${vista.tono === 'positivo' ? 'status-available' : vista.tono === 'aviso' ? 'status-reserved' : ''}`, vista.estadoTexto));
  tarjeta.append(media);
  const titulo = nodo('h3', 'product-card-title', vista.titulo);
  titulo.id = `explore-live-${vista.id}`; tarjeta.setAttribute('aria-labelledby', titulo.id); tarjeta.append(titulo);
  for (const [clave, clase] of [['categoriaTexto', 'product-card-meta explore-category'], ['condicionTexto', 'product-card-meta explore-condition'], ['ubicacionTexto', 'product-card-meta explore-campus']]) {
    if (vista[clave]) tarjeta.append(nodo('p', clase, vista[clave]));
  }
  const entero = Math.floor(vista.precioCentimos / 100), decimales = vista.precioCentimos % 100;
  tarjeta.append(nodo('p', 'product-card-price', `S/ ${new Intl.NumberFormat('es-PE').format(entero)}${decimales ? '.' + String(decimales).padStart(2, '0') : ''}`));
  if (vista.vendedorTexto) tarjeta.append(nodo('p', 'explore-seller', vista.vendedorTexto));
  if (vista.detalle) {
    const enlace = nodo('a', 'button button-primary', 'Ver detalle'); enlace.href = vista.detalle;
    enlace.setAttribute('aria-label', `Ver detalle de ${vista.titulo}`); tarjeta.append(enlace);
  } else {
    const pendiente = nodo('span', 'button button-primary', 'Detalle pendiente');
    pendiente.setAttribute('aria-disabled', 'true'); tarjeta.append(pendiente);
  }
  return tarjeta;
}

export function desmontarCatalogo(raiz) { montajes.get(raiz)?.desconectar(); }
export function montarCatalogo({ raiz, opciones = {}, ...dependencias } = {}) {
  if (!raiz?.querySelector || montajes.has(raiz)) throw new TypeError('Se requiere una raíz sin otro catálogo conectado.');
  const documento = raiz.ownerDocument;
  const buscar = id => { const e = raiz.querySelector(`#${id}`); if (!e) throw new TypeError('Falta un elemento de Explorar'); return e; };
  const e = {};
  for (const nombre of ['header-search', 'search', 'sort', 'sort-mobile', 'toggle-filters', 'filters', 'filters-title', 'close-filters',
    'filter-form', 'university', 'campus', 'min-price', 'max-price', 'apply', 'clear', 'retry', 'status', 'notice', 'results',
    'count', 'placeholder-products', 'live-products', 'pagination', 'source-hint', 'category-options', 'state-options', 'condition-options']) e[nombre] = buscar(`explore-${nombre}`);
  const catalogos = opcionesDePresentacion(opciones);
  const limpiezas = [];
  const escuchar = (elemento, evento, callback) => { elemento.addEventListener(evento, callback); limpiezas.push(() => elemento.removeEventListener(evento, callback)); };
  const opcionesSelect = (select, lista, etiqueta) => {
    const inicial = documento.createElement('option'); inicial.value = ''; inicial.textContent = etiqueta;
    select.replaceChildren(inicial);
    for (const item of lista) { const o = documento.createElement('option'); o.value = item.id; o.textContent = item.etiqueta; select.append(o); }
    select.disabled = !lista.length;
  };
  const actualizarCampus = () => opcionesSelect(e.campus, catalogos.campus.filter(c => c.universidadId === e.university.value), 'Todos los campus');
  opcionesSelect(e.university, catalogos.universidades, 'Todas las universidades'); actualizarCampus();
  for (const [grupo, contenedor] of [['categorias', 'category-options'], ['estados', 'state-options'], ['condiciones', 'condition-options']]) {
    e[contenedor].replaceChildren();
    for (const item of catalogos[grupo]) {
      const label = documento.createElement('label'); label.className = 'explore-option';
      const input = documento.createElement('input'); input.type = 'checkbox'; input.value = item.id ?? item.valor;
      const textoOpcion = documento.createElement('span'); textoOpcion.textContent = item.etiqueta;
      label.append(input, textoOpcion); e[contenedor].append(label);
    }
  }
  const vistasDeTarjetas = new WeakMap();
  function actualizarTarjetas(vistas) {
    const existentes = new Map([...e['live-products'].children].map(tarjeta => [tarjeta.dataset.articuloId, tarjeta]));
    const tarjetas = vistas.map(vista => {
      const anterior = existentes.get(vista.id);
      const clave = JSON.stringify(vista);
      if (anterior && vistasDeTarjetas.get(anterior) === clave) return anterior;
      const tarjeta = crearTarjeta(documento, vista);
      vistasDeTarjetas.set(tarjeta, clave);
      return tarjeta;
    });
    tarjetas.forEach((tarjeta, indice) => {
      if (e['live-products'].children[indice] !== tarjeta)
        e['live-products'].insertBefore(tarjeta, e['live-products'].children[indice] ?? null);
    });
    const conservadas = new Set(tarjetas);
    for (const tarjeta of [...e['live-products'].children]) if (!conservadas.has(tarjeta)) tarjeta.remove();
  }
  function renderizar(estado) {
    e.notice.dataset.estado = estado.estado; e.status.textContent = estado.mensaje;
    const prueba = dependencias.modo === 'prueba';
    e['source-hint'].textContent = prueba ? 'Datos sintéticos y consulta inyectada exclusivamente para pruebas. No se contactó Supabase.'
      : ['listo', 'vacio'].includes(estado.estado) ? ''
        : 'La consulta usa el catálogo y los directorios autorizados.';
    e.results.setAttribute('aria-busy', String(estado.estado === 'cargando'));
    e.retry.hidden = estado.estado !== 'error' || ['VALIDACION', 'CONFIGURACION'].includes(estado.codigo);
    e['placeholder-products'].hidden = true;
    e['live-products'].hidden = !['listo', 'vacio', 'cargando'].includes(estado.estado) || !estado.vistas.length;
    if (estado.estado !== 'cargando') actualizarTarjetas(estado.vistas);
    e.count.textContent = estado.estado === 'pendiente' ? 'Preparando catálogo…'
      : estado.estado === 'listo' || estado.estado === 'vacio' ? `${estado.vistas.length} ${estado.vistas.length === 1 ? 'artículo encontrado' : 'artículos encontrados'}${prueba ? ' de prueba' : ''}`
        : estado.estado === 'cargando' ? (prueba ? 'Consulta de prueba en curso…' : 'Consulta en curso…')
          : 'Sin una consulta completada para estos filtros';
    e.pagination.hidden = estado.estado !== 'pendiente';
    if (estado.codigo === 'VALIDACION') {
      e.filters.dataset.abierto = 'true'; e['toggle-filters'].setAttribute('aria-expanded', 'true');
      for (const input of [e['min-price'], e['max-price']]) input.setAttribute('aria-invalid', 'true');
      e['min-price'].focus();
    }
  }
  function actualizarFotoTarjeta({ id, foto }) {
    const tarjeta = [...e['live-products'].children].find(nodo => nodo.dataset.articuloId === id);
    const media = tarjeta?.querySelector('.product-card-media');
    const marcador = media?.firstElementChild;
    if (!marcador?.classList.contains('explore-photo-empty')) return;
    if (!foto) {
      marcador.textContent = 'Fotografía no disponible';
      return;
    }
    const img = documento.createElement('img');
    img.src = foto.url; img.alt = foto.alt; img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      const vacio = documento.createElement('div'); vacio.className = 'explore-photo-empty';
      vacio.textContent = 'Fotografía no disponible'; img.replaceWith(vacio);
    }, { once: true });
    marcador.replaceWith(img);
    const vista = control.obtenerEstado().vistas.find(item => item.id === id);
    if (vista) vistasDeTarjetas.set(tarjeta, JSON.stringify(vista));
  }
  const control = crearControladorCatalogo({ ...dependencias, opciones: catalogos, alCambiar: renderizar,
    alActualizarFoto: actualizarFotoTarjeta,
    alSeleccionar: seleccion => { for (const fn of observadores.get(raiz) ?? []) fn(copia(seleccion)); } });
  function leerFiltros() {
    const seleccion = contenedor => [...e[contenedor].querySelectorAll('input:checked')].map(input => input.value);
    return { busqueda: e.search.value, categorias: seleccion('category-options'), universidad: e.university.value,
      campus: e.campus.value, estados: seleccion('state-options'), condiciones: seleccion('condition-options'),
      precioMinimo: e['min-price'].value, precioMaximo: e['max-price'].value, orden: e.sort.value };
  }
  function modificado() {
    for (const input of [e['min-price'], e['max-price']]) input.removeAttribute('aria-invalid');
    control.preparar();
  }
  let filtrosAplicados = leerFiltros();
  async function aplicar(filtros = leerFiltros()) {
    if (['listo', 'vacio'].includes(control.obtenerEstado().estado)
      && JSON.stringify(filtros) === JSON.stringify(filtrosAplicados)) return control.obtenerEstado();
    const resultado = await control.aplicar(filtros);
    if (resultado && !(resultado.estado === 'error' && resultado.codigo === 'VALIDACION')) filtrosAplicados = { ...filtros };
    return resultado;
  }
  function panel(abierto) {
    e.filters.dataset.abierto = String(abierto); e['toggle-filters'].setAttribute('aria-expanded', String(abierto));
    if (abierto) e['filters-title'].focus(); else e['toggle-filters'].focus();
  }
  for (const campo of [e.search, e['header-search']]) {
    escuchar(campo, 'input', () => { e.search.value = campo.value; e['header-search'].value = campo.value; modificado(); });
    escuchar(campo, 'keydown', evento => { if (evento.key === 'Enter' && !evento.isComposing) { evento.preventDefault(); void aplicar({ ...filtrosAplicados, busqueda: e.search.value, orden: e.sort.value }); } });
  }
  escuchar(e['filter-form'], 'submit', evento => { evento.preventDefault(); void aplicar(); });
  escuchar(e['filter-form'], 'keydown', evento => { if (evento.key === 'Enter' && evento.target.tagName === 'INPUT' && !evento.isComposing) { evento.preventDefault(); void aplicar(); } });
  escuchar(e['filter-form'], 'input', () => { for (const input of [e['min-price'], e['max-price']]) input.removeAttribute('aria-invalid'); });
  escuchar(e['filter-form'], 'change', evento => { if (evento.target === e.university) actualizarCampus(); });
  for (const campo of [e.sort, e['sort-mobile']]) escuchar(campo, 'change', () => { e.sort.value = campo.value; e['sort-mobile'].value = campo.value; void aplicar({ ...filtrosAplicados, busqueda: e.search.value, orden: e.sort.value }); });
  escuchar(e.apply, 'click', () => { void aplicar(); }); escuchar(e.retry, 'click', () => { void aplicar(); });
  escuchar(e.clear, 'click', () => {
    e['filter-form'].reset(); e.search.value = ''; e['header-search'].value = ''; e.sort.value = 'recientes'; e['sort-mobile'].value = 'recientes';
    actualizarCampus(); modificado(); void aplicar();
  });
  escuchar(e['toggle-filters'], 'click', () => panel(e.filters.dataset.abierto !== 'true'));
  escuchar(e['close-filters'], 'click', () => panel(false));
  escuchar(e.filters, 'keydown', evento => {
    if (evento.key === 'Escape' && !documento.defaultView.matchMedia('(min-width: 1024px)').matches) { evento.preventDefault(); panel(false); }
  });
  const media = documento.defaultView.matchMedia('(min-width: 1024px)');
  const alCambiarAncho = () => { if (!media.matches && e.filters.dataset.abierto !== 'true' && e.filters.contains(documento.activeElement)) e['toggle-filters'].focus(); };
  media.addEventListener('change', alCambiarAncho); limpiezas.push(() => media.removeEventListener('change', alCambiarAncho));
  let desconectado = false;
  const montaje = { aplicar, obtenerEstado: control.obtenerEstado, desconectar() {
    if (desconectado) return;
    desconectado = true;
    control.desconectar(); for (const limpiar of limpiezas) limpiar();
    if (montajes.get(raiz) === montaje) montajes.delete(raiz);
  } };
  montajes.set(raiz, montaje); renderizar(control.obtenerEstado());
  return montaje;
}

// La identidad se vuelve a comprobar fuera del callback Auth. Solo cambia la vista
// cuando varían el actor o sesionId; una renovación de token de la misma sesión no reinicia el catálogo.
if (typeof document !== 'undefined') {
  const raiz = document.querySelector('[data-catalogo]');
  if (raiz) {
    let cicloInicio = 0, paginaOculta = false, montaje = null, cancelarAuth = null;
    let identidadConocida = false, claveIdentidad = '';
    const estadoUI = raiz.querySelector('#explore-status');
    const identidadActual = async () => {
      const resultado = await obtenerUsuarioActual({ verificarSesionMemoria: true });
      const id = resultado?.ok ? resultado.datos?.id : null;
      const sesionId = resultado?.ok ? resultado.datos?.sesionId : null;
      return typeof id === 'string' && UUID.test(id) && typeof sesionId === 'string' && UUID.test(sesionId)
        ? { id: id.toLowerCase(), sesionId: sesionId.toLowerCase() } : null;
    };
    async function reconciliarIdentidad() {
      const vigente = await identidadActual();
      if (paginaOculta) return;
      const clave = vigente ? `${vigente.id}:${vigente.sesionId}` : '';
      if (identidadConocida && clave === claveIdentidad) return;
      identidadConocida = true; claveIdentidad = clave;
      montaje?.preparar();
      if (vigente) void montaje?.aplicar();
      else if (estadoUI) estadoUI.textContent = 'Inicia sesión con una cuenta registrada para consultar el catálogo.';
    }
    async function iniciar() {
      const ciclo = ++cicloInicio;
      paginaOculta = false;
      const identidad = await identidadActual();
      if (paginaOculta || ciclo !== cicloInicio) return;
      identidadConocida = true;
      claveIdentidad = identidad ? `${identidad.id}:${identidad.sesionId}` : '';
      if (estadoUI) estadoUI.textContent = 'Cargando opciones del catálogo…';
      const etiqueta = (nombre, sigla) => sigla ? `${nombre} (${sigla})` : nombre;
      const [categoriasR, universidadesR, config] = await Promise.all([
        consultarCategorias(), consultarUniversidades(), Promise.resolve(validarConfiguracionPublica(CONFIGURACION_PUBLICA)),
      ]);
      const campusR = universidadesR?.ok ? await Promise.all(universidadesR.datos.map(u => consultarCampus(u.id))) : [];
      if (paginaOculta || ciclo !== cicloInicio) return;
      const opciones = {
        categorias: categoriasR?.ok ? categoriasR.datos.map(c => ({ id: c.id, etiqueta: c.nombre })) : [],
        universidades: universidadesR?.ok ? universidadesR.datos.map(u => ({ id: u.id, etiqueta: etiqueta(u.nombre, u.sigla) })) : [],
        campus: universidadesR?.ok && campusR.every(r => r?.ok)
          ? campusR.flatMap(r => r.datos.map(c => ({ id: c.id, universidadId: c.universidadId,
            etiqueta: [c.nombre, c.distrito, c.ciudad].filter(Boolean).join(' · ') }))) : [],
        estados: [{ valor: 'disponible', etiqueta: 'Disponible' }, { valor: 'reservado', etiqueta: 'Reservado' },
          { valor: 'vendido', etiqueta: 'Vendido' }],
        condiciones: CONDICIONES_ARTICULO.map(valor => ({ valor, etiqueta: ETIQUETAS_CONDICION[valor] })),
      };
      const mapaCategorias = new Map(opciones.categorias.map(c => [c.id, c.etiqueta]));
      const origenesImagen = config.ok ? [config.datos.supabaseUrl] : [];
      montaje = montarCatalogo({ raiz, modo: 'real', opciones, origenesImagen, detalle: { habilitado: true, parametro: 'id' },
        consultarCatalogo,
        adaptarFiltros,
        adaptarArticulo: (dto, contexto = {}) => adaptarArticulo({ ...dto,
          categoriaNombre: mapaCategorias.get(dto.categoriaId) || null,
        }, { origenesImagen, ...contexto }),
        resolverFotoPrivada,
      });
      const busquedaInicial = new URL(document.defaultView.location.href).searchParams.get('q');
      const campoBusqueda = raiz.querySelector('#explore-search');
      if (campoBusqueda && typeof busquedaInicial === 'string' && Array.from(busquedaInicial).length <= 120
        && !/[\u0000-\u001f\u007f]/.test(busquedaInicial)) {
        campoBusqueda.value = busquedaInicial;
        const buscadorCabecera = raiz.querySelector('#explore-header-search');
        if (buscadorCabecera) buscadorCabecera.value = busquedaInicial;
      }
      const paginacion = raiz.querySelector('#explore-pagination');
      if (paginacion) paginacion.textContent = 'El servicio devuelve hasta 24 artículos por consulta; no ofrece cursor ni total para paginar.';
      if (cancelarAuth) cancelarAuth();
      cancelarAuth = escucharCambiosAuth(() => { void reconciliarIdentidad(); });
      if (identidad) void montaje.aplicar();
      else if (estadoUI) estadoUI.textContent = 'Inicia sesión con una cuenta registrada para consultar el catálogo.';
      if ((!categoriasR?.ok || !universidadesR?.ok || campusR.some(r => !r?.ok)) && estadoUI) {
        estadoUI.textContent = 'No se cargaron todos los filtros. Puedes consultar el catálogo; recarga la página para volver a intentar los directorios.';
      }
    }
    iniciar().catch(() => {
      if (!paginaOculta && estadoUI) estadoUI.textContent = 'No se pudo iniciar el catálogo. Recarga la página para reintentar.';
    });
    document.defaultView.addEventListener('pagehide', () => {
      paginaOculta = true; cicloInicio++; cancelarAuth?.(); cancelarAuth = null;
      montaje?.desconectar(); montaje = null; desmontarCatalogo(raiz);
    });
    document.defaultView.addEventListener('pageshow', evento => {
      if (evento.persisted && !montajes.has(raiz)) void iniciar();
    });
  }
}
