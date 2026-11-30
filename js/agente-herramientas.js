import { adaptarFiltros } from './catalogo.js';

const normalizarIntencion = valor => String(valor ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9/]+/g, ' ').trim();

// Una intención nueva tiene prioridad sobre un borrador de otra pregunta.
export function esContinuacionBusqueda(mensaje) {
  const texto = normalizarIntencion(mensaje);
  return /^(?:entre|desde|hasta|menos de|mas de|sin (?:preferencias? de )?|con (?:precio|condicion|categoria)|cambia(?:r)? (?:la )?condicion|en (?:el )?campus|de la universidad)\b/.test(texto)
    || /^(?:cambia(?:r)?|cambio|actualiza(?:r)?|ajusta(?:r)?)\s+(?:el\s+)?(?:precio|rango|condicion|categoria|campus|universidad)\b/.test(texto)
    || /^(?:s\s*\/\s*\d+|\d+(?:[.,]\d+)?\s+(?:a|y|hasta)\s+\d+(?:[.,]\d+)?\s*(?:soles|pen))\b/.test(texto);
}

function tiposFiltrosBusqueda(mensaje) {
  const t = normalizarIntencion(mensaje);
  const tipos = new Set();
  if (/\b(?:s\s*\/\s*\d|\d+(?:[.,]\d+)?\s+(?:a|y|hasta)\s+\d+(?:[.,]\d+)?\s*(?:soles|pen)|rango de precio|sin preferencias? de precio|sin precio|menos de|mas de|hasta)\b/.test(t)) tipos.add('precio');
  if (/\b(?:condicion|buen(?:o|a|os|as)? estados?|como nuev[oa]s?|nuev[oa]s?|usad[oa]s?)\b/.test(t)) tipos.add('condicion');
  if (/\b(?:campus|sede|sin preferencias? de campus|sin campus)\b/.test(t)) tipos.add('campus');
  if (/\b(?:categoria|sin preferencias? de categoria)\b/.test(t)) tipos.add('categoria');
  if (/\b(?:universidad|sin preferencias? de universidad)\b/.test(t)) tipos.add('universidad');
  if (/\b(?:estado|disponibles?|reservados?|vendidos?|sin preferencias? de estado)\b/.test(t)) tipos.add('estado');
  return tipos;
}

function quitarFiltrosTextoBusqueda(mensaje, tipos) {
  let texto = String(mensaje ?? '');
  if (tipos.has('precio')) texto = texto
    .replace(/\b(?:rango\s+de\s+precio\s+|entre\s+|desde\s+)?(?:s\s*\/\s*)?\d{1,7}(?:[.,]\d{1,2})?\s+(?:a|y|hasta)\s+(?:s\s*\/\s*)?\d{1,7}(?:[.,]\d{1,2})?\s*(?:soles|pen)?\b/giu, ' ')
    .replace(/\b(?:s\s*\/\s*\d{1,7}(?:[.,]\d{1,2})?|\d{1,7}(?:[.,]\d{1,2})?\s*(?:soles|pen))\b/giu, ' ')
    .replace(/\b(?:sin\s+preferencias?\s+de\s+precio|sin\s+precio|rango\s+de\s+precio|menos\s+de|mas\s+de)\b/giu, ' ');
  if (tipos.has('condicion')) texto = texto
    .replace(/\b(?:buen(?:o|a|os|as)?\s+estados?|com[oa]\s+nuev[oa]s?|nuev[oa]s?|usad[oa]s?)\b/giu, ' ')
    .replace(/\bcambi(?:a|ar)\s+(?:la\s+)?condicion\s+(?:a|por)\b/giu, ' ');
  if (tipos.has('campus')) texto = texto.replace(/\b(?:sin\s+preferencias?\s+de\s+campus|sin\s+campus(?:\s+en\s+particular)?|campus\s+(?:de|en)\s+[^,.!?]+)\b/giu, ' ');
  if (tipos.has('categoria')) texto = texto.replace(/\b(?:sin\s+preferencias?\s+de\s+categoria|categoria\s+(?:de|en)\s+[^,.!?]+)\b/giu, ' ');
  if (tipos.has('universidad')) texto = texto.replace(/\b(?:sin\s+preferencias?\s+de\s+universidad|universidad\s+(?:de|en)\s+[^,.!?]+)\b/giu, ' ');
  if (tipos.has('estado')) texto = texto.replace(/\b(?:sin\s+preferencias?\s+de\s+estado|disponibles?|reservados?|vendidos?)\b/giu, ' ');
  return texto.replace(/\s+/g, ' ').trim();
}

export function continuarBusquedaAgente(anteriores, mensaje) {
  if (typeof mensaje !== 'string' || !mensaje.trim() || mensaje.length > 500) return [];
  const previos = Array.isArray(anteriores) ? anteriores.filter(x => typeof x === 'string' && x.length <= 500) : [];
  if (!esContinuacionBusqueda(mensaje) || !previos.length) return [mensaje];
  const nuevosTipos = tiposFiltrosBusqueda(mensaje);
  const base = previos.map((turno, indice) => {
    if (!indice) return quitarFiltrosTextoBusqueda(turno, nuevosTipos);
    const tiposTurno = tiposFiltrosBusqueda(turno);
    const sustituidos = new Set([...tiposTurno].filter(tipo => nuevosTipos.has(tipo)));
    return sustituidos.size ? quitarFiltrosTextoBusqueda(turno, sustituidos) : turno;
  }).filter(Boolean);
  return [...base, mensaje].slice(-5);
}

export function descartarPreparacionGuardadaAgente(storage, actor, sesion) {
  const clave = 'campusloop.agente.preparacion.v1';
  try {
    const guardada = JSON.parse(storage?.getItem(clave) || 'null');
    if (guardada?.actor !== actor || guardada?.sesion !== sesion) return false;
    storage.removeItem(clave);
    return true;
  } catch { return false; }
}

export function clasificarIntencionAgente(mensaje, { preparacionActiva = false, pausada = false,
  enPublicar = false, busquedaActiva = false } = {}) {
  const texto = normalizarIntencion(mensaje);
  if (/\b(?:cancela|cancelar|cierra|cerrar|descarta|descartar)\b.*\b(?:publicacion|borrador|venta)\b|\b(?:no quiero|ya no quiero) (?:publicar|vender)\b|\bya (?:publique|hice) (?:el articulo|la publicacion)(?: manualmente)?\b/.test(texto)) return 'cancelar_publicacion';
  if (/\b(?:pausa|pausar|deten|detener)\b.*\b(?:publicacion|borrador|venta)\b/.test(texto)) return 'pausar_publicacion';
  if (/\b(?:retoma|reanuda|continua|seguir|sigamos)\b.*\b(?:publicacion|borrador|venta)\b/.test(texto)) return 'retomar_publicacion';
  if (/^(?:(?:llevame|abre|ve|ir|quiero ir)\s+(?:a\s+|hacia\s+)?)\b/.test(texto)
    && /\b(?:inicio|explorar|cuenta|reservas|publicar|publicaciones)\b/.test(texto)) return 'navegacion';
  const ventaExplicita = /\b(?:quiero|deseo|necesito|voy a|ayudame a)\s+(?:vender|publicar)\b|\b(?:preparar|crear)\s+(?:una?\s+)?publicacion\b|\b(?:mejora|mejorar|redacta|redactar)\s+(?:el|la|mi)?\s*(?:titulo|descripcion)\b|\bdescripcion de mi publicacion\b/.test(texto);
  if (ventaExplicita) return 'publicacion';
  if (/\b(?:mi|mis)\s+(?:nombre|cuenta|universidad|campus|perfil|publicaciones|articulos|productos|reservas|datos|informacion)\b|\b(?:como me llamo|cual es mi nombre|quien soy|que sabes de mi|dime (?:algo )?sobre mi|tengo reservas|que (?:reservas|publicaciones) tengo|cuantas reservas|cuantas publicaciones tengo|que (?:productos?|articulos?) he publicado|que publicaciones tengo|que articulos (?:he publicado|tengo publicados|estoy vendiendo)|que productos tengo (?:publicados|en venta)|cuales son mis publicaciones|cuantos (?:articulos|productos) he publicado|tengo algun (?:producto|articulo) publicado|he publicado algun (?:producto|articulo)|tengo (?:un |el |mi )?perfil vendedor|soy vendedor|cual es mi campus)\b/.test(texto)) return 'consulta_propia';
  if (!ventaExplicita && (/\b(?:busca|buscar|busco|buscame|buscando|comprar|compra|catalogo|explorar|explora|hay|existe|existen|encuentra|muestrame articulos|muestrame productos)\b/.test(texto)
    || /\b(?:de|entre|desde)\s+s\s*\/\s*\d+[\s\S]{0,35}\b(?:a|y|hasta)\s+s\s*\/\s*\d+/.test(texto))) return 'busqueda';
  if (busquedaActiva && esContinuacionBusqueda(mensaje)) return 'busqueda';
  if (preparacionActiva && !pausada && /^(?:si|es correcto|confirmo|de acuerdo|correcto|monterrico)\b/.test(texto)) return 'publicacion';
  if ((preparacionActiva || enPublicar) && !pausada
    && /\b(?:sugiereme|sugerir|sugiere|estimar)\s+(?:un\s+)?precio\b|\b(?:cuanto pedir|cuanto cobrar|precio sugerido)\b/.test(texto)) return 'publicacion';
  if (preparacionActiva && !pausada && /\b(?:precio|soles|pen|condicion|categoria|campus|descripcion|titulo|producto|nuevo|nueva|usado|usada|estado|fotografia|foto|cuesta)\b|s\s*\/\s*\d+/.test(texto)) return 'publicacion';
  return 'general';
}

const nombreNormalizado = valor => normalizarIntencion(valor).replace(/\s+/g, ' ');
export function filtrosBusquedaAgente(mensaje, { categorias = [], universidades = [], campus = [] } = {}) {
  if (typeof mensaje !== 'string' || mensaje.length > 1000) return null;
  const normal = nombreNormalizado(mensaje);
  let texto = mensaje.trim();
  const centimos = valor => {
    const [entero, decimal = ''] = valor.replace(',', '.').split('.');
    const numero = Number(entero) * 100 + Number(decimal.padEnd(2, '0'));
    return Number.isSafeInteger(numero) && numero >= 0 ? numero : null;
  };
  let minimo = null, maximo = null;
  const rango = /\b(?:rango\s+de\s+precio\s+|entre\s+|desde\s+)?(?:S\s*\/\s*)?(\d{1,7}(?:[.,]\d{1,2})?)\s+(?:a|y|hasta)\s+(?:S\s*\/\s*)?(\d{1,7}(?:[.,]\d{1,2})?)\s*(?:soles|PEN)?\b/i.exec(texto);
  if (rango && /s\s*\/|\b(?:soles|pen|precio)\b/i.test(rango[0])) {
    minimo = centimos(rango[1]); maximo = centimos(rango[2]);
    texto = texto.replace(rango[0], ' ');
  } else {
    const importe = /S\s*\/\s*(\d{1,7}(?:[.,]\d{1,2})?)\b|\b(\d{1,7}(?:[.,]\d{1,2})?)\s*(?:soles|PEN)\b/i.exec(texto);
    if (importe) {
      const valor = centimos(importe[1] ?? importe[2]);
      if (/\b(?:menos de|hasta|por debajo de|maximo)\b/.test(normal)) maximo = valor;
      else if (/\b(?:mas de|desde|por encima de|minimo)\b/.test(normal)) minimo = valor;
      else if (/\b(?:de|por)\s+s\s*\/\s*\d/.test(normal)) minimo = maximo = valor;
      texto = texto.replace(importe[0], ' ')
        .replace(/\b(?:hasta|desde|menos\s+de|mas\s+de|por\s+debajo\s+de|por\s+encima\s+de|maximo|minimo)\b/giu, ' ');
    }
  }
  if (minimo !== null && maximo !== null && minimo > maximo) return null;
  const sinPreferencia = nombreNormalizado(/\bsin\s+preferencias?\s+de\s+([^.!?]+)/i.exec(mensaje)?.[1] ?? '');
  const abierto = campo => sinPreferencia.includes(campo)
    || new RegExp(`\\bsin\\s+${campo}\\b`).test(normal);
  if (abierto('precio')) { minimo = null; maximo = null; }
  const contieneNombre = (nombre, sigla) => [nombre, sigla].filter(Boolean).some(valor => {
    const limpio = nombreNormalizado(valor);
    return limpio.length >= (valor === sigla ? 2 : 3) && (` ${normal} `).includes(` ${limpio} `);
  });
  const categoria = abierto('categoria') ? null : categorias.find(c => contieneNombre(c.nombre));
  const universidad = abierto('universidad') ? null : universidades.find(u => contieneNombre(u.nombre, u.sigla));
  const sede = abierto('campus') ? null : campus.find(c => contieneNombre(c.nombre) && (!universidad || c.universidadId === universidad.id));
  const quitarNombre = (cadena, nombre) => {
    const mapa = { a: '[aá]', e: '[eé]', i: '[ií]', o: '[oó]', u: '[uúü]' };
    const patron = [...nombreNormalizado(nombre)].map(c => mapa[c] ?? c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
    return cadena.replace(new RegExp(`\\b${patron}\\b`, 'gi'), '').replace(/\s+/g, ' ').trim();
  };
  texto = texto.replace(/\bsin\s+preferencias?\s+de\s+(?:categor[ií]a|campus|universidad|precio|estado|condici[oó]n)(?:\s*[,y]\s*(?:categor[ií]a|campus|universidad|precio|estado|condici[oó]n))*/giu, ' ')
    .replace(/\bsin\s+(?:categor[ií]a|campus|universidad|precio|estado|condici[oó]n)(?:\s+en\s+particular)?\b/giu, ' ')
    .replace(/\bpublicad[oa]\s+por\s+[^.!?]+/iu, ' ')
    .replace(/\b(?:en\s+el\s+cat[aá]logo|en\s+cat[aá]logo|en\s+explorar)\b/giu, ' ')
    .replace(/\brango\s+de\s+precio\b|\b(?:por\s+)?(?:menos|m[aá]s)\s+de\b/giu, ' ');
  texto = texto.replace(/\b(?:buen(?:o|a|os|as)?\s+estados?|com[oa]\s+nuev[oa]s?|nuev[oa]s?|usad[oa]s?)\b/giu, ' ')
    .replace(/\b(?:cambia(?:r)?|cambio|actualiza(?:r)?|ajusta(?:r)?)\s+(?:la\s+)?condici[oó]n\s+(?:a|por)\b/giu, ' ');
  let busqueda = texto.replace(/^[¿¡\s]+/, '')
    .replace(/^(?:(?:en\s+explorar\s+)?(?:veo|vi|hay)\s+|quiero\s+(?:buscar|comprar|ver)\s+|estoy\s+buscando\s+|busca(?:me)?\s+|busco\s+|buscando\s+|encuentra\s+|mu[eé]strame\s+|consulta\s+|ver\s+|existe(?:n)?\s+)/iu, '')
    .replace(/^(?:que|cu[aá]les)\s+(?:art[ií]culos?|productos?)\s+(?:existen|hay|est[aá]n\s+disponibles?)\b/iu, '')
    .replace(/^(?:el|la|los|las|un|una)\s+/iu, '')
    .replace(/\b(?:cat[aá]logo|art[ií]culos?|productos?|disponibles?|reservados?|vendidos?)\b/giu, '')
    .replace(/\b(?:general|en\s+particular)\b/giu, '')
    .replace(/[¿?.,;:!]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (categoria) busqueda = quitarNombre(busqueda, categoria.nombre);
  if (universidad) busqueda = quitarNombre(busqueda, universidad.sigla || universidad.nombre);
  if (sede) busqueda = quitarNombre(busqueda, sede.nombre);
  if (categoria || universidad || sede) busqueda = busqueda.replace(/\b(?:categor[ií]a|campus|universidad)\b/gi, '')
    .replace(/\s+en\s*$/i, '').replace(/\s+/g, ' ').trim();
  busqueda = busqueda.replace(/^(?:el|la|los|las|un|una)\s+/iu, '')
    .replace(/\b(?:por|de|entre|desde|hasta|en el|en)\s*$/iu, '')
    .replace(/^(?:general|del?|de la)\s*$/i, '')
    .replace(/\b(calculadoras|libros|laptops|tablets|aud[ií]fonos|cient[ií]ficas)\b/giu, palabra => palabra.slice(0, -1))
    .replace(/\s+/g, ' ').trim();
  if (busqueda.length > 120 || /\b(?:sin|preferencias?|rango|precio|campus|categor[ií]a|universidad|explorar|cat[aá]logo|publicad[oa]|veo|buscando)\b/iu.test(busqueda)) return null;
  return { busqueda, categorias: categoria ? [categoria.id] : [], universidad: universidad?.id ?? '',
    campus: sede?.id ?? '', estados: abierto('estado') ? [] : /\bdisponibles?\b/.test(normal) ? ['disponible'] : /\breservados?\b/.test(normal) ? ['reservado'] : /\bvendidos?\b/.test(normal) ? ['vendido'] : [],
    condiciones: abierto('condicion') ? [] : /\bcomo nuev[oa]s?\b/.test(normal) ? ['como_nuevo']
      : /\bbuen(?:o|a|os|as)? estados?\b/.test(normal) ? ['buen_estado']
        : /\bnuev[oa]s?\b/.test(normal) ? ['nuevo'] : /\busad[oa]s?\b/.test(normal) ? ['usado'] : [],
    precioMinimoCentimos: minimo, precioMaximoCentimos: maximo, orden: 'recientes' };
}

// Registro offline: los nombres proceden de la propuesta §7 del contrato del agente.
// El ensamblaje productivo y sus permisos de servidor siguen pendientes.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const nombres = Object.freeze(['buscar_articulos', 'recomendar_articulos', 'consultar_mi_cuenta',
  'consultar_mis_reservas', 'consultar_estado_vendedor', 'preparar_borrador_publicacion',
  'consultar_publicaciones_propias', 'navegar_campusloop']);
const sinArgumentos = new Set(['consultar_mi_cuenta', 'consultar_mis_reservas',
  'consultar_estado_vendedor', 'consultar_publicaciones_propias']);
const camposBusqueda = ['busqueda', 'categorias', 'universidad', 'campus', 'estados',
  'condiciones', 'precioMinimoCentimos', 'precioMaximoCentimos', 'orden'];
const camposBorrador = ['titulo', 'descripcion', 'categoriaId', 'precioCentimos', 'condicion', 'campusId'];
const condicionesPublicacion = new Set(['nuevo', 'como_nuevo', 'buen_estado', 'usado']);
const fallo = codigo => ({ ok: false, datos: null, error: { codigo } });
const exito = datos => ({ ok: true, datos, error: null });
// Topes defensivos offline; no fijan cuotas ni límites HTTP del futuro agente.
const plano = valor => valor !== null && typeof valor === 'object' && !Array.isArray(valor)
  && [Object.prototype, null].includes(Object.getPrototypeOf(valor))
  && Reflect.ownKeys(valor).every(clave => typeof clave === 'string'
    && Object.hasOwn(Object.getOwnPropertyDescriptors(valor)[clave], 'value'));
const exacto = (valor, campos) => plano(valor) && Reflect.ownKeys(valor).length === campos.length
  && campos.every(campo => Object.hasOwn(valor, campo));
const resultadoCoherente = valor => exacto(valor, ['ok', 'datos', 'error'])
  && (valor.ok === true ? valor.error === null && valor.datos !== null
    : valor.ok === false && valor.datos === null && plano(valor.error) && typeof valor.error.codigo === 'string');
const arregloDensoUnico = (valores, validar) => Array.isArray(valores) && valores.length <= 24
  && Array.from({ length: valores.length }, (_, i) => Object.hasOwn(valores, i)
    && validar(valores[i])).every(Boolean);
const id = valor => typeof valor === 'string' && UUID.test(valor);
const texto = (valor, maximo) => typeof valor === 'string' && valor.trim().length > 0
  && Array.from(valor).length <= maximo && !/[\u0000-\u001f\u007f]/.test(valor);
const esperaLimitada = (promesa, signal, timeoutMs) => new Promise((resolve, reject) => {
  let terminado = false;
  const limpiar = () => { clearTimeout(temporizador); signal.removeEventListener('abort', cancelar); };
  const finalizar = (fn, valor) => { if (terminado) return; terminado = true; limpiar(); fn(valor); };
  const cancelar = () => finalizar(reject, { codigo: 'CANCELADA' });
  const temporizador = setTimeout(() => finalizar(reject, { codigo: 'TIEMPO_AGOTADO' }), timeoutMs);
  signal.addEventListener('abort', cancelar, { once: true });
  Promise.resolve(promesa).then(valor => finalizar(resolve, valor), () => finalizar(reject, { codigo: 'SERVICIO' }));
  if (signal.aborted) cancelar();
});

export const HERRAMIENTAS_AGENTE = nombres;
export function validarArgumentosHerramienta(nombre, argumentos, {
  categoriasPermitidas = [], universidadesPermitidas = [], campusPermitidos = [], campusVendedorPermitidos = campusPermitidos,
} = {}) {
  if (!nombres.includes(nombre)) return fallo('HERRAMIENTA_DESCONOCIDA');
  if (sinArgumentos.has(nombre)) return exacto(argumentos, []) ? exito({}) : fallo('ARGUMENTOS_INVALIDOS');
  if (nombre === 'navegar_campusloop') {
    if (!exacto(argumentos, ['destino', 'articuloId'])
      || !['inicio', 'explorar', 'cuenta', 'publicaciones', 'reservas', 'publicar', 'activar_vendedor', 'detalle'].includes(argumentos.destino)
      || (argumentos.destino === 'detalle' ? !id(argumentos.articuloId) : argumentos.articuloId !== null)) return fallo('ARGUMENTOS_INVALIDOS');
    return exito({ destino: argumentos.destino, articuloId: argumentos.articuloId });
  }
  if (nombre === 'recomendar_articulos') return exacto(argumentos, [])
    ? fallo('INTEGRACION_PENDIENTE') : fallo('ARGUMENTOS_INVALIDOS');
  if (nombre === 'preparar_borrador_publicacion') {
    if (!exacto(argumentos, camposBorrador) || !texto(argumentos.titulo, 100)
      || !texto(argumentos.descripcion, 1000) || !id(argumentos.categoriaId) || !id(argumentos.campusId)
      || !Number.isSafeInteger(argumentos.precioCentimos) || argumentos.precioCentimos <= 0
      || !condicionesPublicacion.has(argumentos.condicion)
      || !categoriasPermitidas.includes(argumentos.categoriaId.toLowerCase())
      || !campusVendedorPermitidos.some(c => c.id === argumentos.campusId.toLowerCase())) return fallo('ARGUMENTOS_INVALIDOS');
    return exito({ titulo: argumentos.titulo.trim(), descripcion: argumentos.descripcion.trim(),
      categoriaId: argumentos.categoriaId.toLowerCase(), precioCentimos: argumentos.precioCentimos,
      condicion: argumentos.condicion, campusId: argumentos.campusId.toLowerCase() });
  }
  try {
    if (!exacto(argumentos, camposBusqueda)) return fallo('ARGUMENTOS_INVALIDOS');
    const normalizados = adaptarFiltros(argumentos); // Nueve campos exactos; sin expresiones REST.
    if (!Array.isArray(categoriasPermitidas) || !categoriasPermitidas.every(id)
      || !normalizados.categorias.every(categoria => categoriasPermitidas.includes(categoria))) return fallo('ARGUMENTOS_INVALIDOS');
    if (!Array.isArray(universidadesPermitidas) || !universidadesPermitidas.every(id)
      || (normalizados.universidad && !universidadesPermitidas.includes(normalizados.universidad))) return fallo('ARGUMENTOS_INVALIDOS');
    if (!Array.isArray(campusPermitidos) || !campusPermitidos.every(campus =>
      exacto(campus, ['id', 'universidadId']) && id(campus.id) && id(campus.universidadId)
      && universidadesPermitidas.includes(campus.universidadId))) return fallo('ARGUMENTOS_INVALIDOS');
    if (normalizados.campus && !campusPermitidos.some(campus => campus.id === normalizados.campus
      && (!normalizados.universidad || campus.universidadId === normalizados.universidad))) return fallo('ARGUMENTOS_INVALIDOS');
    if (!texto(normalizados.busqueda, 120) && normalizados.busqueda !== '') return fallo('ARGUMENTOS_INVALIDOS');
    return exito(normalizados);
  } catch { return fallo('ARGUMENTOS_INVALIDOS'); }
}

// obtenerIdentidad debe verificar Auth real antes de devolver exclusivamente {id}.
// Servicios inyectados: consultarCatalogo(filtros,{signal}), consultarMisReservas(id,{signal}),
// consultarEstadoVendedor(id,{signal}). Ninguno se importa ni se invoca al construir.
export function crearOrquestadorHerramientas({ obtenerIdentidad, servicios = {}, categoriasPermitidas = [],
  universidadesPermitidas = [], campusPermitidos = [], campusVendedorPermitidos = campusPermitidos,
  opcionesPublicacion = null, timeoutMs = 15000,
} = {}) {
  const timeoutValido = Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 60000;
  let activo = true, turno = 0, operacion = null;
  async function ejecutar(nombre, argumentos) {
    if (!activo) return fallo('CANCELADA');
    if (!timeoutValido) return fallo('ARGUMENTOS_INVALIDOS');
    operacion?.abort();
    const actual = ++turno, control = new AbortController(); operacion = control;
    const vigente = () => activo && actual === turno && !control.signal.aborted;
    try {
      if (typeof nombre !== 'string' || !nombres.includes(nombre)) return fallo('HERRAMIENTA_DESCONOCIDA');
      if (!plano(argumentos)) return fallo('ARGUMENTOS_INVALIDOS');
      const entrada = validarArgumentosHerramienta(nombre, argumentos,
        { categoriasPermitidas, universidadesPermitidas, campusPermitidos, campusVendedorPermitidos });
      if (!entrada.ok) return entrada;
      if (JSON.stringify(entrada.datos).length > 8192) return fallo('ARGUMENTOS_INVALIDOS');
      if (typeof obtenerIdentidad !== 'function') return fallo('INTEGRACION_PENDIENTE');
      let identidad;
      try { identidad = await esperaLimitada(obtenerIdentidad({ signal: control.signal }), control.signal, timeoutMs); }
      catch (error) { return fallo(error?.codigo === 'TIEMPO_AGOTADO' ? 'TIEMPO_AGOTADO' : vigente() ? 'NO_AUTORIZADO' : 'CANCELADA'); }
      if (!vigente()) return fallo('CANCELADA');
      if (!resultadoCoherente(identidad) || !identidad.ok || !exacto(identidad.datos, ['id']) || !id(identidad.datos.id)) return fallo('NO_AUTORIZADO');
      const actor = identidad.datos.id.toLowerCase();
      let salida;
      if (nombre === 'buscar_articulos') {
        if (typeof servicios.consultarCatalogo !== 'function') return fallo('INTEGRACION_PENDIENTE');
        salida = await esperaLimitada(servicios.consultarCatalogo(entrada.datos, { signal: control.signal }), control.signal, timeoutMs);
      } else if (nombre === 'consultar_mis_reservas') {
        if (typeof servicios.consultarMisReservas !== 'function') return fallo('INTEGRACION_PENDIENTE');
        salida = await esperaLimitada(servicios.consultarMisReservas(actor, { signal: control.signal }), control.signal, timeoutMs);
      } else if (nombre === 'consultar_mi_cuenta') {
        if (typeof servicios.consultarMiCuenta !== 'function') return fallo('INTEGRACION_PENDIENTE');
        salida = await esperaLimitada(servicios.consultarMiCuenta(actor, { signal: control.signal }), control.signal, timeoutMs);
      } else if (nombre === 'consultar_estado_vendedor') {
        if (typeof servicios.consultarEstadoVendedor !== 'function') return fallo('INTEGRACION_PENDIENTE');
        salida = await esperaLimitada(servicios.consultarEstadoVendedor(actor, { signal: control.signal }), control.signal, timeoutMs);
      } else if (nombre === 'consultar_publicaciones_propias') {
        if (typeof servicios.consultarPublicacionesPropias !== 'function') return fallo('INTEGRACION_PENDIENTE');
        salida = await esperaLimitada(servicios.consultarPublicacionesPropias(actor, { signal: control.signal }), control.signal, timeoutMs);
      } else if (nombre === 'navegar_campusloop') {
        return exito({ tipo: 'navegacion', destino: entrada.datos.destino, articuloId: entrada.datos.articuloId });
      } else if (nombre === 'preparar_borrador_publicacion') {
        if (typeof servicios.consultarEstadoVendedor !== 'function') return fallo('INTEGRACION_PENDIENTE');
        salida = await esperaLimitada(servicios.consultarEstadoVendedor(actor, { signal: control.signal }), control.signal, timeoutMs);
      } else return fallo('INTEGRACION_PENDIENTE');
      if (!vigente()) return fallo('CANCELADA');
      let identidadFinal;
      try { identidadFinal = await esperaLimitada(obtenerIdentidad({ signal: control.signal }), control.signal, timeoutMs); }
      catch (error) { return fallo(error?.codigo === 'TIEMPO_AGOTADO' ? 'TIEMPO_AGOTADO' : vigente() ? 'NO_AUTORIZADO' : 'CANCELADA'); }
      if (!vigente() || !resultadoCoherente(identidadFinal) || !identidadFinal.ok || !exacto(identidadFinal.datos, ['id'])
        || !id(identidadFinal.datos.id)
        || identidadFinal.datos.id.toLowerCase() !== actor) return fallo('CANCELADA');
      if (!resultadoCoherente(salida)) return fallo('RESPUESTA_INVALIDA');
      if (salida.ok !== true) return fallo(salida.error.codigo === 'NO_AUTORIZADO' ? 'NO_AUTORIZADO' : 'SERVICIO');
      if (nombre === 'preparar_borrador_publicacion') {
        if (!exacto(salida.datos, ['vendedorActivado', 'estado']) || typeof salida.datos.vendedorActivado !== 'boolean'
          || !['APROBADO', 'PENDIENTE', 'RECHAZADO', 'NO_SOLICITADO'].includes(salida.datos.estado)) {
          return fallo('RESPUESTA_INVALIDA');
        }
        if (salida.datos.vendedorActivado !== true) return exito({ tipo: 'vendedor_no_aprobado', estado: salida.datos.estado });
        const categoria = opcionesPublicacion?.categorias?.find(x => x.id.toLowerCase() === entrada.datos.categoriaId);
        const campus = opcionesPublicacion?.campus?.find(x => x.id.toLowerCase() === entrada.datos.campusId);
        if (!categoria || !campus || typeof categoria.nombre !== 'string' || typeof campus.nombre !== 'string') {
          return fallo('RESPUESTA_INVALIDA');
        }
        return exito({ tipo: 'borrador_publicacion', borrador: { ...entrada.datos,
          categoriaNombre: categoria.nombre, campusNombre: campus.nombre }, requiereRevisionHumana: true });
      }
      if (nombre === 'consultar_mis_reservas') {
        if (!arregloDensoUnico(salida.datos, r => exacto(r, ['id', 'titulo', 'precioCentimos', 'estado', 'rol', 'fecha', 'enlace'])
          && id(r.id) && (r.titulo === null || texto(r.titulo, 100))
          && (r.precioCentimos === null || (Number.isSafeInteger(r.precioCentimos) && r.precioCentimos >= 0))
          && ['pendiente', 'confirmada', 'cancelada', 'rechazada', 'expirada', 'completada'].includes(r.estado)
          && ['comprador', 'vendedor'].includes(r.rol) && typeof r.fecha === 'string'
          && Number.isFinite(Date.parse(r.fecha))
          && r.enlace === `/pages/reservas/reservas.html?reservaId=${r.id.toLowerCase()}`)
          || new Set(salida.datos.map(r => r.id.toLowerCase())).size !== salida.datos.length) return fallo('RESPUESTA_INVALIDA');
        return exito({ destino: 'titular', reservas: salida.datos.map(r => ({ ...r })) });
      }
      if (nombre === 'consultar_mi_cuenta') {
        const d = salida.datos;
        if (!exacto(d, ['nombre', 'universidad', 'campus', 'estadoVendedor'])
          || ![d.nombre, d.universidad, d.campus].every(v => v === null || (typeof v === 'string' && Array.from(v).length <= 150))
          || !['APROBADO', 'PENDIENTE', 'RECHAZADO', 'NO_SOLICITADO'].includes(d.estadoVendedor)) return fallo('RESPUESTA_INVALIDA');
        return exito({ tipo: 'cuenta_propietaria', cuenta: d });
      }
      if (nombre === 'consultar_estado_vendedor') {
        const d = salida.datos;
        if (!exacto(d, ['vendedorActivado', 'estado']) || typeof d.vendedorActivado !== 'boolean'
          || !['APROBADO', 'PENDIENTE', 'RECHAZADO', 'NO_SOLICITADO'].includes(d.estado)) return fallo('RESPUESTA_INVALIDA');
        return exito({ tipo: 'estado_vendedor', estado: d.estado, vendedorActivado: d.vendedorActivado });
      }
      if (nombre === 'consultar_publicaciones_propias') {
        if (!arregloDensoUnico(salida.datos, a => plano(a) && id(a.id) && texto(a.titulo, 100)
          && Number.isSafeInteger(a.precioCentimos) && a.precioCentimos > 0 && a.moneda === 'PEN'
          && ['disponible', 'reservado', 'vendido'].includes(a.estado))
          || new Set(salida.datos.map(a => a.id.toLowerCase())).size !== salida.datos.length) return fallo('RESPUESTA_INVALIDA');
        return exito({ tipo: 'publicaciones_propias', articulos: salida.datos });
      }
      if (!arregloDensoUnico(salida.datos, a => plano(a) && id(a.id) && texto(a.titulo, 100)
        && Number.isSafeInteger(a.precioCentimos) && a.precioCentimos >= 0
        && a.moneda === 'PEN' && ['disponible', 'reservado', 'vendido'].includes(a.estado))
        || new Set(salida.datos.map(a => a.id.toLowerCase())).size !== salida.datos.length) return fallo('RESPUESTA_INVALIDA');
      return exito({ articulos: salida.datos.map(a => ({ id: a.id, titulo: a.titulo,
        precioCentimos: a.precioCentimos, moneda: 'PEN', estado: a.estado })) });
    } catch (error) { return fallo(error?.codigo === 'TIEMPO_AGOTADO' ? 'TIEMPO_AGOTADO' : vigente() ? 'SERVICIO' : 'CANCELADA'); }
  }
  return Object.freeze({ ejecutar, desmontar() { if (!activo) return; activo = false; turno++; operacion?.abort(); },
    invalidarIdentidad() { if (!activo) return; turno++; operacion?.abort(); } });
}
