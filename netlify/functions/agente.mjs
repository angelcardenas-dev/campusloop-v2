import { clasificarIntencionAgente, crearOrquestadorHerramientas, filtrosBusquedaAgente, validarArgumentosHerramienta } from '../../js/agente-herramientas.js';
import { crearVerificadorAuth } from './lib/agente-auth.mjs';
import { crearServiciosAutorizados as crearServiciosAgente, reservarCuotaIa } from './lib/agente-servicios.mjs';
import { crearProveedorNvidia, validarMensajeProveedor } from './lib/agente-nvidia.mjs';
import { DEFINICIONES_HERRAMIENTAS, INSTRUCCIONES_AGENTE, INSTRUCCIONES_OPERATIVAS } from './lib/agente-instrucciones.mjs';
import { contienePatronesPrivados, esperarConCancelacion, leerCuerpo, proyectarArticulos, respuesta, resultado, validarSolicitud } from './lib/agente-seguridad.mjs';

const bearer = value => /^Bearer ([A-Za-z0-9._~-]{1,8192})$/i.exec(value ?? '')?.[1] ?? null;
const responseError = (code, solicitudId = null) => respuesta(code, solicitudId);
const normalizarIntencion = valor => valor.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function consultaDirecta(mensaje) {
  const texto = normalizarIntencion(mensaje);
  if (/\b(?:mis reservas|reservas (?:propias|pendientes)|tengo reservas|cuantas reservas|consulta(?:r)? mis reservas)\b/.test(texto)) return 'consultar_mis_reservas';
  if (/\b(?:mis publicaciones|que publicaciones tengo|cuales son mis publicaciones|publicaciones (?:propias|activas|existentes)|mis articulos|mis productos|articulos (?:he publicado|tengo publicados|estoy vendiendo)|productos (?:he publicado|tengo en venta)|que (?:productos?|articulos?) he publicado|que productos tengo (?:publicados|en venta)|cuantas publicaciones tengo|cuantos (?:articulos|productos) he publicado|he publicado algun|tengo algun (?:producto|articulo) publicado)\b/.test(texto)) return 'consultar_publicaciones_propias';
  if (/\b(?:mi perfil vendedor|estado (?:de )?mi perfil vendedor|tengo (?:activado|aprobado) (?:el |mi )?perfil vendedor|tengo (?:un |el |mi )?perfil vendedor|soy vendedor)\b/.test(texto)) return 'consultar_estado_vendedor';
  if (/\b(?:como me llamo|cual es mi nombre|dime mi nombre|quien soy|que sabes de mi|dime (?:algo )?sobre mi|mis datos|mi informacion|mi nombre|mi universidad|mi campus|cual es mi campus|mi cuenta|usa la herramienta de consulta de cuenta|consulta (?:de )?(?:mi )?cuenta)\b/.test(texto)) return 'consultar_mi_cuenta';
  return null;
}
function afirmaDatoPersonalNoVerificado(contenido) {
  if (typeof contenido !== 'string' || !contenido.trim()) return false;
  const lineasOriginales = contenido.replace(/^[\s>*#-]+/gm, '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const etiquetasPersonales = /^(?:tu nombre|nombre|campus(?: asignado)?|universidad|tus publicaciones(?: activas)?|tus articulos|tus productos|tus reservas|perfil vendedor)\s*[:：]/i;
  if (lineasOriginales.some(linea => etiquetasPersonales.test(linea))) return true;
  const texto = normalizarIntencion(contenido.replace(/^[\s>*#-]+/gm, ''));
  return /\b(?:tu nombre es|te llamas|tu campus (?:es|asignado es)|tu universidad es|tus publicaciones (?:son|incluyen)|has publicado \d+|tienes \d+ (?:publicaciones|reservas)|tu perfil vendedor (?:esta|se encuentra))\b/.test(texto);
}
function navegacionDirecta(mensaje) {
  const texto = normalizarIntencion(mensaje);
  const match = /^(?:llevame (?:hacia |a )?|abre |ve a |ir a |quiero ir a )(inicio|publicar|mi cuenta|explorar|reservas|mis publicaciones)$/.exec(texto);
  return match ? ({ 'mi cuenta': 'cuenta', 'mis publicaciones': 'publicaciones' }[match[1]] ?? match[1]) : null;
}
function clasificarIntencionSolicitud(mensaje) {
  const clasificada = clasificarIntencionAgente(mensaje);
  const texto = normalizarIntencion(mensaje);
  // Una búsqueda explícita que menciona "mi campus" sigue siendo una
  // búsqueda del catálogo; la referencia al campus no debe convertirla en
  // una consulta de cuenta.
  if (clasificada === 'consulta_propia'
    && /^(?:busca|busco|buscame|buscar|estoy buscando|quiero buscar|encuentra)\b/.test(texto)) {
    return 'busqueda';
  }
  return clasificada;
}
const quierePrecio = valor => /\b(?:sugiereme|sugiere|sugerir|estimar|estima)\s+(?:un\s+)?precio\b|\b(?:precio sugerido|que precio (?:pongo|deberia pedir)|cuanto (?:pedir|cobrar|vale))\b/.test(normalizarIntencion(valor));

export function crearHandlerAgente({ env = process.env, verificarUsuario, reservarCuota,
  proveedor, crearServiciosAutorizados, fetchImpl = globalThis.fetch, timeoutMs = 15000,
  origenPermitido = env.AGENTE_ORIGEN_PERMITIDO,
} = {}) {
  const verify = verificarUsuario ?? crearVerificadorAuth({ env, fetchImpl });
  const model = proveedor ?? crearProveedorNvidia({ env, fetchImpl });
  return async function handler(request) {
    if (request.signal.aborted) return responseError('CANCELADO');
    if (request.method !== 'POST') return responseError('METODO');
    if (request.headers.get('content-type')?.toLowerCase() !== 'application/json'
      && !/^application\/json\s*;\s*charset=utf-8$/i.test(request.headers.get('content-type') ?? '')) return responseError('TIPO');
    if (request.headers.has('content-encoding') && request.headers.get('content-encoding') !== 'identity') return responseError('TIPO');
    if (!origenPermitido) return responseError('CERRADO');
    if (request.headers.get('origin') !== origenPermitido) return responseError('ORIGEN');
    if (env.IA_HABILITADA !== 'true' || typeof reservarCuota !== 'function'
      || typeof crearServiciosAutorizados !== 'function'
      || typeof verify !== 'function' || !model || typeof model.completar !== 'function') return responseError('CERRADO');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) return responseError('CERRADO');
    const token = bearer(request.headers.get('authorization'));
    if (!token) return responseError('NO_AUTH');
    const controller = new AbortController(); let tools = null;
    const detener = () => { controller.abort(); tools?.desmontar(); };
    const relay = () => detener(); request.signal.addEventListener('abort', relay, { once: true });
    if (request.signal.aborted) detener();
    let timeout = false;
    const timer = setTimeout(() => { timeout = true; detener(); }, timeoutMs);
    const codigoInterrupcion = () => timeout ? 'TIEMPO' : 'CANCELADO';
    let solicitudId = null, etapaActual = 'entrada';
    const errorDeEtapa = (etapa, codigo, { herramienta = null, estadoHttpProveedor = null,
      finishReason = null, numeroToolCalls = null, motivo = null } = {}) => {
      const salida = responseError(codigo, solicitudId);
      if (solicitudId) console.warn(JSON.stringify({ etapa, codigoHttp: salida.status, solicitudId,
        ...(herramienta ? { herramienta } : {}), ...(estadoHttpProveedor ? { estadoHttpProveedor } : {}),
        ...(finishReason ? { finishReason: ['stop', 'tool_calls', 'length'].includes(finishReason) ? finishReason : 'otro' } : {}),
        ...(Number.isInteger(numeroToolCalls) && numeroToolCalls >= 0 && numeroToolCalls <= 3 ? { numeroToolCalls } : {}),
        ...(['JSON_INVALIDO', 'CHOICES_INVALIDAS', 'FINISH_REASON_INVALIDO', 'LIMITE_TOKENS',
          'TOOL_CALL_INVALIDA', 'ARGUMENTOS_INVALIDOS', 'RESPUESTA_DEMASIADO_GRANDE', 'CONTENIDO_INVALIDO']
          .includes(motivo) ? { motivo } : {}) }));
      return salida;
    };
    try {
      let raw;
      try { raw = await leerCuerpo(request, 8192, controller.signal); }
      catch (error) {
        if (controller.signal.aborted) return responseError(timeout ? 'TIEMPO' : 'CANCELADO');
        return responseError(error.message === 'BODY_LIMIT' ? 'GRANDE' : 'INVALIDO');
      }
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return responseError('INVALIDO'); }
      const solicitud = validarSolicitud(parsed); if (!solicitud) return responseError('INVALIDO');
      solicitudId = solicitud.solicitudId;
      // El historial aportado por navegador no acredita clasificaciÃ³n de privacidad.
      if (contienePatronesPrivados([solicitud.mensaje, ...solicitud.contexto.map(x => x.content)].join('\n'))) return responseError('INVALIDO', solicitudId);
      if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
      let identity;
      etapaActual = 'auth';
      try { identity = await esperarConCancelacion(verify({ token, signal: controller.signal }), controller.signal); }
      catch (error) { return errorDeEtapa('auth', controller.signal.aborted ? codigoInterrupcion()
        : error?.codigo === 'TIEMPO_AGOTADO' ? 'TIEMPO' : 'CERRADO'); }
      if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
      if (!identity?.ok || typeof identity.actor !== 'string') return errorDeEtapa('auth',
        ['CONFIGURACION', 'AUTH_NO_DISPONIBLE'].includes(identity?.codigo) ? 'CERRADO' : 'NO_AUTH');
      let quota;
      etapaActual = 'cuotas';
      try { quota = await esperarConCancelacion(reservarCuota({ actor: identity.actor, solicitudId, token, signal: controller.signal }), controller.signal); }
      catch (error) { return errorDeEtapa('cuotas', controller.signal.aborted ? codigoInterrupcion()
        : error?.codigo === 'TIEMPO_AGOTADO' ? 'TIEMPO' : error?.codigo === 'CANCELADO' ? 'CANCELADO' : 'CERRADO'); }
      if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
      if (typeof quota?.permitida !== 'boolean' || quota.error) return errorDeEtapa('cuotas', 'CERRADO');
      if (!quota.permitida) return errorDeEtapa('cuotas', 'LIMITE');
      if (quota.nueva !== true) return errorDeEtapa('cuotas', 'ERROR');

      let serviciosSolicitud;
      etapaActual = 'directorios';
      try { serviciosSolicitud = await esperarConCancelacion(
        crearServiciosAutorizados({ actor: identity.actor, token, signal: controller.signal, solicitudId }), controller.signal); }
      catch (error) { return errorDeEtapa('directorios', controller.signal.aborted ? codigoInterrupcion()
        : error?.codigo === 'TIEMPO_AGOTADO' ? 'TIEMPO' : 'CERRADO'); }
      if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
      if (!serviciosSolicitud || typeof serviciosSolicitud !== 'object' || Array.isArray(serviciosSolicitud)) return errorDeEtapa('directorios', 'CERRADO');

      const identityProvider = async () => {
        if (controller.signal.aborted) return { ok: false, datos: null, error: { codigo: 'CANCELADA' } };
        const current = await verify({ token, signal: controller.signal });
        return current?.ok && current.actor === identity.actor
          ? { ok: true, datos: { id: current.actor }, error: null }
          : { ok: false, datos: null, error: { codigo: 'NO_AUTORIZADO' } };
      };
      tools = crearOrquestadorHerramientas({ obtenerIdentidad: identityProvider, servicios: serviciosSolicitud,
        categoriasPermitidas: serviciosSolicitud.categoriasPermitidas ?? [],
        universidadesPermitidas: serviciosSolicitud.universidadesPermitidas ?? [],
        campusPermitidos: serviciosSolicitud.campusPermitidos ?? [],
        campusVendedorPermitidos: serviciosSolicitud.campusVendedorPermitidos ?? [],
        opcionesPublicacion: serviciosSolicitud.opcionesPublicacion ?? null,
        timeoutMs: Math.min(timeoutMs, 15000) });
      const enabledNames = ['buscar_articulos', 'consultar_mis_reservas', 'consultar_mi_cuenta',
        'consultar_estado_vendedor', 'consultar_publicaciones_propias', 'preparar_borrador_publicacion', 'navegar_campusloop']
        .filter(name => name === 'buscar_articulos' ? typeof serviciosSolicitud.consultarCatalogo === 'function'
          : name === 'consultar_mis_reservas' ? typeof serviciosSolicitud.consultarMisReservas === 'function'
            : name === 'consultar_mi_cuenta' ? typeof serviciosSolicitud.consultarMiCuenta === 'function'
              : name === 'consultar_publicaciones_propias' ? typeof serviciosSolicitud.consultarPublicacionesPropias === 'function'
                : name === 'navegar_campusloop' ? true : typeof serviciosSolicitud.consultarEstadoVendedor === 'function');
      const intencion = clasificarIntencionSolicitud(solicitud.mensaje);
      const filtrosDirectos = intencion === 'busqueda'
        ? filtrosBusquedaAgente(solicitud.mensaje, serviciosSolicitud.opcionesBusqueda) : null;
      const busquedaCompleja = intencion === 'busqueda'
        && (filtrosDirectos === null
          || /\b(?:que (?:cuest[ae]n?|valgan?|sean?|esten?|tengan?)|con (?:precio|condicion)|y (?:sean?|esten?|tengan?))\b/.test(normalizarIntencion(solicitud.mensaje)));
      if (intencion === 'cancelar_publicacion') return resultado({ tipo: 'mensaje',
        mensaje: 'Se descartó la preparación de publicación de esta conversación. Tus publicaciones reales no cambiaron.' }, solicitudId);
      if (intencion === 'pausar_publicacion') return resultado({ tipo: 'mensaje',
        mensaje: 'Pausé la preparación. Puedes retomarla cuando quieras.' }, solicitudId);
      if (intencion === 'retomar_publicacion' && !solicitud.mensaje.includes('Preparar publicación en curso.'))
        return resultado({ tipo: 'mensaje', mensaje: 'No hay una preparación activa que pueda retomar en esta sesión.' }, solicitudId);
      // Las consultas directas solo se ejecutan cuando esa es la intención
      // efectiva del turno. Publicar, continuar una publicación, buscar o
      // navegar no deben convertirse accidentalmente en consultas de cuenta
      // por contener expresiones como "mi campus".
      const directa = intencion === 'consulta_propia' ? consultaDirecta(solicitud.mensaje) : null;
      if (directa && enabledNames.includes(directa)) {
        let directaResultado;
        try { directaResultado = await esperarConCancelacion(tools.ejecutar(directa, {}), controller.signal); }
        catch { return errorDeEtapa('herramientas', controller.signal.aborted ? codigoInterrupcion() : 'ERROR', { herramienta: directa }); }
        if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
        if (!directaResultado?.ok) return errorDeEtapa(directaResultado?.error?.codigo === 'SERVICIO' ? 'supabase' : 'herramientas',
          directaResultado?.error?.codigo === 'NO_AUTORIZADO' ? 'NO_AUTH' : 'ERROR', { herramienta: directa });
        return directa === 'consultar_mis_reservas'
          ? resultado({ tipo: 'resultado_titular', datos: directaResultado.datos }, solicitudId)
          : resultado(directaResultado.datos, solicitudId);
      }
      if (intencion === 'consulta_propia') return errorDeEtapa('herramientas', 'CERRADO');
      if (intencion === 'busqueda' && !busquedaCompleja) {
        if (filtrosDirectos) {
          const consulta = await esperarConCancelacion(tools.ejecutar('buscar_articulos', filtrosDirectos), controller.signal);
          if (!consulta?.ok) return errorDeEtapa(consulta?.error?.codigo === 'SERVICIO' ? 'supabase' : 'herramientas',
            consulta?.error?.codigo === 'NO_AUTORIZADO' ? 'NO_AUTH' : 'ERROR', { herramienta: 'buscar_articulos' });
          const articulos = proyectarArticulos(consulta.datos.articulos);
          return articulos ? resultado({ tipo: 'resultado_catalogo', articulos }, solicitudId)
            : errorDeEtapa('herramientas', 'ERROR', { herramienta: 'buscar_articulos' });
        }
      }
      const destino = navegacionDirecta(solicitud.mensaje);
      if (destino && enabledNames.includes('navegar_campusloop')) {
        if (destino === 'publicar') {
          const vendedor = await esperarConCancelacion(tools.ejecutar('consultar_estado_vendedor', {}), controller.signal);
          if (!vendedor?.ok) return errorDeEtapa('herramientas', 'ERROR', { herramienta: 'consultar_estado_vendedor' });
          if (vendedor.datos?.vendedorActivado !== true) return resultado({ tipo: 'navegacion',
            destino: 'activar_vendedor', articuloId: null }, solicitudId);
        }
        const ruta = await esperarConCancelacion(tools.ejecutar('navegar_campusloop', { destino, articuloId: null }), controller.signal);
        return ruta?.ok ? resultado(ruta.datos, solicitudId)
          : errorDeEtapa('herramientas', 'ERROR', { herramienta: 'navegar_campusloop' });
      }
      const preparandoPublicacion = intencion === 'publicacion'
        || (intencion === 'retomar_publicacion' && solicitud.mensaje.includes('Preparar publicación en curso.'));
      const mensajePrincipal = solicitud.mensaje.split('\nPreparar publicación en curso.')[0]
        .split('\nDatos actuales del formulario')[0];
      if (preparandoPublicacion && enabledNames.includes('consultar_estado_vendedor')) {
        etapaActual = 'verificacion_vendedor';
        let vendedor;
        try { vendedor = await esperarConCancelacion(tools.ejecutar('consultar_estado_vendedor', {}), controller.signal); }
        catch { return errorDeEtapa('verificacion_vendedor', controller.signal.aborted ? codigoInterrupcion() : 'ERROR', { herramienta: 'consultar_estado_vendedor' }); }
        if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
        if (!vendedor?.ok) return errorDeEtapa('verificacion_vendedor', vendedor?.error?.codigo === 'NO_AUTORIZADO'
          ? 'NO_AUTH' : 'ERROR', { herramienta: 'consultar_estado_vendedor' });
        if (vendedor.datos?.vendedorActivado !== true) return resultado(vendedor.datos, solicitudId);
      }
      const datosRecopilados = solicitud.mensaje;
      const datosNormalizados = normalizarIntencion(datosRecopilados);
      const categoriaConfirmada = serviciosSolicitud.opcionesPublicacion?.categorias?.some(c =>
        typeof c.nombre === 'string' && datosNormalizados.includes(`categoria ${normalizarIntencion(c.nombre)}`)
        || typeof c.nombre === 'string' && datosNormalizados.includes(`categoria seleccionada ${normalizarIntencion(c.nombre)}`)) === true;
      const puedePrepararBorrador = preparandoPublicacion && !quierePrecio(mensajePrincipal)
        && !!serviciosSolicitud.campusPropioId
        && /(?:producto|titulo)\s|\b(?:vender|publicar)\s+(?:(?:un|una|mi)\s+)?\w+/.test(datosNormalizados)
        && /(?:precio|preciocentimos|soles|pen)\s*[: ]*\d+|\b\d+\s+soles\b/.test(datosNormalizados)
        && /\b(?:nuevo|nueva|usado|usada|como nuevo|como nueva|buen estado)\b/.test(datosNormalizados)
        && categoriaConfirmada
        && Array.isArray(serviciosSolicitud.opcionesPublicacion?.categorias)
        && serviciosSolicitud.opcionesPublicacion.categorias.length > 0;
      let comparables = null;
      if (preparandoPublicacion && quierePrecio(mensajePrincipal)
        && typeof serviciosSolicitud.consultarCatalogo === 'function') {
        const producto = /\b(?:vender|publicar)\s+(?:(?:un|una|mi)\s+)?([^\n.!?]{3,90})/i.exec(datosRecopilados)?.[1]?.trim()
          ?? /\b(?:producto|titulo):\s*([^\n.!?]{3,90})/i.exec(datosRecopilados)?.[1]?.trim();
        if (producto && !contienePatronesPrivados(producto)) {
          etapaActual = 'comparables';
          const filtros = { busqueda: producto, categorias: [], universidad: '', campus: '',
            estados: ['disponible'], condiciones: [], precioMinimoCentimos: null,
            precioMaximoCentimos: null, orden: 'recientes' };
          try {
            const consulta = await esperarConCancelacion(tools.ejecutar('buscar_articulos', filtros), controller.signal);
            if (consulta?.ok) comparables = proyectarArticulos(consulta.datos?.articulos);
            else if (solicitudId) console.warn(JSON.stringify({ etapa: 'comparables', solicitudId,
              codigo: ['SERVICIO', 'TIEMPO_AGOTADO', 'NO_AUTORIZADO', 'RESPUESTA_INVALIDA'].includes(consulta?.error?.codigo)
                ? consulta.error.codigo : 'ERROR' }));
          } catch { if (solicitudId) console.warn(JSON.stringify({ etapa: 'comparables', solicitudId, codigo: 'ERROR' })); }
          if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
        }
      }
      const toolDefs = DEFINICIONES_HERRAMIENTAS.filter(t => enabledNames.includes(t.function.name)
        && (!busquedaCompleja || t.function.name === 'buscar_articulos')
        && (!preparandoPublicacion || (t.function.name === 'preparar_borrador_publicacion' && puedePrepararBorrador)));
      const ofrecidas = new Set(toolDefs.map(t => t.function.name));
      const opcionesPublicacion = serviciosSolicitud.opcionesPublicacion;
      const campusPropio = opcionesPublicacion?.campus?.find(item => item.id === serviciosSolicitud.campusPropioId)?.nombre ?? null;
      const instrucciones = opcionesPublicacion && Array.isArray(opcionesPublicacion.categorias)
        && Array.isArray(opcionesPublicacion.campus)
        ? `${INSTRUCCIONES_AGENTE}\n${INSTRUCCIONES_OPERATIVAS}\nOpciones activas de publicacion (solo datos de catalogo): ${JSON.stringify(opcionesPublicacion)}`
        : `${INSTRUCCIONES_AGENTE}\n${INSTRUCCIONES_OPERATIVAS}`;
      const referenciaPrecio = comparables === null
        ? quierePrecio(mensajePrincipal) && preparandoPublicacion
          ? '\nNo se obtuvo una referencia de precio verificada en esta solicitud. No inventes un importe; pide un producto concreto o el precio que desea establecer la persona.' : ''
        : comparables.length
        ? `\nReferencias públicas reales del catálogo para orientar el precio (no son una tasación): ${JSON.stringify(comparables)}. Muestra precios en soles y aclara que el usuario debe decidir su importe.`
        : '\nLa consulta autorizada no encontró artículos comparables. No inventes una referencia de mercado; pide al usuario que indique el precio.';
      const messages = [{ role: 'system', content: instrucciones + referenciaPrecio
        + (busquedaCompleja ? '\nEsta solicitud es una búsqueda de catálogo. Usa buscar_articulos con los filtros indicados; deja abiertos los filtros no pedidos. No respondas con resultados sin consultar la herramienta.' : '')
        + (preparandoPublicacion
        ? `\nEl servidor confirmó que el vendedor está aprobado. Campus propio propuesto: ${JSON.stringify(campusPropio)}. ${puedePrepararBorrador ? 'Si todos los datos están confirmados, prepara un borrador para revisión.' : 'Pregunta por los datos que aún falten y no presupongas precio, condición ni campus.'} No menciones al usuario herramientas ni autorizaciones internas; no consultes otra vez el estado vendedor ni afirmes que se publicó.` : '') },
        ...solicitud.contexto, { role: 'user', content: solicitud.mensaje }];
      let herramientasEjecutadas = 0;
      let correccionHerramientaUsada = false;
      for (let ciclo = 0; ciclo < 3; ciclo++) {
        etapaActual = 'nvidia';
        if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
        if (Buffer.byteLength(JSON.stringify(messages)) > 32768) return responseError('GRANDE', solicitudId);
        let completion;
        try { completion = await esperarConCancelacion(model.completar({ mensajes: messages, herramientas: toolDefs,
          signal: controller.signal }), controller.signal); }
        catch (error) { return errorDeEtapa('nvidia', controller.signal.aborted ? codigoInterrupcion()
          : error?.codigo === 'TIEMPO_AGOTADO' ? 'TIEMPO' : 'ERROR'); }
        if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
        if (!completion || typeof completion !== 'object' || Array.isArray(completion)
          || !Object.hasOwn(completion, 'ok')
          || (completion.ok === true ? !Object.hasOwn(completion, 'mensaje') : !Object.hasOwn(completion, 'codigo'))
          || Object.keys(completion).some(key => !['ok', 'mensaje', 'codigo', 'estadoHttpProveedor', 'motivo', 'finishReason', 'numeroToolCalls'].includes(key))
          || (completion.estadoHttpProveedor != null && (!Number.isInteger(completion.estadoHttpProveedor)
            || completion.estadoHttpProveedor < 100 || completion.estadoHttpProveedor > 599))) return errorDeEtapa('nvidia', 'ERROR');
        const estadoHttpProveedor = completion.estadoHttpProveedor ?? null;
        if (!completion?.ok) {
          const diagnostico = { estadoHttpProveedor, finishReason: completion.finishReason,
            numeroToolCalls: completion.numeroToolCalls, motivo: completion.motivo };
          if (completion.codigo === 'LIMITE_TOKENS' && !correccionHerramientaUsada && ciclo < 2) {
            correccionHerramientaUsada = true;
            messages.push({ role: 'system', content: 'La respuesta anterior se truncó. Responde brevemente o usa una sola herramienta con argumentos completos.' });
            continue;
          }
          if (completion?.codigo === 'TIEMPO_AGOTADO') return errorDeEtapa('nvidia', 'TIEMPO', diagnostico);
          if (completion?.codigo === 'CANCELADO') return errorDeEtapa('nvidia', controller.signal.aborted ? codigoInterrupcion() : 'ERROR', diagnostico);
          if (completion?.codigo === 'LIMITE') return errorDeEtapa('nvidia', 'LIMITE', diagnostico);
          if (completion?.codigo === 'PROVEEDOR_NO_DISPONIBLE') return errorDeEtapa('nvidia', 'CERRADO', diagnostico);
          return errorDeEtapa('nvidia', 'ERROR', diagnostico);
        }
        const limpio = validarMensajeProveedor(completion.mensaje);
        if (!limpio) return errorDeEtapa('nvidia', 'ERROR', { estadoHttpProveedor,
          finishReason: completion.finishReason, numeroToolCalls: completion.numeroToolCalls,
          motivo: 'CONTENIDO_INVALIDO' });
        const calls = limpio.tool_calls;
        if (!calls.length) {
          if (busquedaCompleja && herramientasEjecutadas === 0) return errorDeEtapa('herramientas', 'CERRADO', { herramienta: 'buscar_articulos' });
          if (herramientasEjecutadas === 0 && afirmaDatoPersonalNoVerificado(limpio.content))
            return errorDeEtapa('herramientas', 'CERRADO');
          return resultado({ tipo: 'mensaje', mensaje: limpio.content }, solicitudId);
        }
        if (ciclo === 2 || calls.length !== 1 || herramientasEjecutadas + calls.length > 3)
          return errorDeEtapa('nvidia', 'ERROR', { estadoHttpProveedor,
            finishReason: completion.finishReason, numeroToolCalls: calls.length, motivo: 'TOOL_CALL_INVALIDA' });
        const lote = [];
        let errorCorregible = null;
        for (const call of calls) {
          const name = call?.function?.name; const idCall = call?.id;
          if (!ofrecidas.has(name)) {
            errorCorregible = { call, codigo: 'HERRAMIENTA_DESCONOCIDA', herramienta: null }; break;
          }
          let args;
          try { args = JSON.parse(call.function.arguments); }
          catch { errorCorregible = { call, codigo: 'ARGUMENTOS_INVALIDOS', herramienta: name }; break; }
          const validado = validarArgumentosHerramienta(name, args, {
            categoriasPermitidas: serviciosSolicitud.categoriasPermitidas ?? [],
            universidadesPermitidas: serviciosSolicitud.universidadesPermitidas ?? [],
            campusPermitidos: serviciosSolicitud.campusPermitidos ?? [],
            campusVendedorPermitidos: serviciosSolicitud.campusVendedorPermitidos ?? [],
          });
          if (!validado.ok) {
            errorCorregible = { call, codigo: 'ARGUMENTOS_INVALIDOS', herramienta: name }; break;
          }
          if (JSON.stringify(validado.datos).includes(identity.actor)
            || JSON.stringify(validado.datos).includes(token)
            || ['busqueda', 'titulo', 'descripcion'].some(campo =>
              typeof validado.datos[campo] === 'string' && contienePatronesPrivados(validado.datos[campo]))) {
            return errorDeEtapa('nvidia', 'ERROR', { herramienta: name, estadoHttpProveedor });
          }
          lote.push({ name, idCall, args: validado.datos });
        }
        if (errorCorregible) {
          console.warn(JSON.stringify({ etapa: 'nvidia', codigoHttp: 200, solicitudId,
            ...(errorCorregible.herramienta ? { herramienta: errorCorregible.herramienta } : {}),
            ...(estadoHttpProveedor ? { estadoHttpProveedor } : {}),
            finishReason: 'tool_calls', numeroToolCalls: calls.length, motivo: errorCorregible.codigo }));
          if (correccionHerramientaUsada || ciclo >= 2) return errorDeEtapa('nvidia', 'ERROR',
            { herramienta: errorCorregible.herramienta, estadoHttpProveedor });
          correccionHerramientaUsada = true;
          messages.push({ role: 'assistant', content: '', tool_calls: [{ id: errorCorregible.call.id,
            type: 'function', function: { name: errorCorregible.herramienta ?? 'herramienta_no_permitida', arguments: '{}' } }] });
          messages.push({ role: 'tool', tool_call_id: errorCorregible.call.id,
            content: JSON.stringify({ error: errorCorregible.codigo, instruccion: 'Usa solo una herramienta ofrecida y exactamente su esquema de argumentos.' }) });
          continue;
        }
        for (const { name, idCall, args } of lote) {
          etapaActual = name === 'preparar_borrador_publicacion' ? 'preparacion_borrador' : 'herramientas';
          herramientasEjecutadas++;
          if (name === 'navegar_campusloop' && args.destino === 'publicar') {
            const vendedor = await esperarConCancelacion(tools.ejecutar('consultar_estado_vendedor', {}), controller.signal);
            if (!vendedor?.ok) return errorDeEtapa('herramientas', 'ERROR', { herramienta: 'consultar_estado_vendedor', estadoHttpProveedor });
            if (vendedor.datos?.vendedorActivado !== true) return resultado({ tipo: 'navegacion',
              destino: 'activar_vendedor', articuloId: null }, solicitudId);
          }
          let result;
          try { result = await esperarConCancelacion(tools.ejecutar(name, args), controller.signal); }
          catch { return errorDeEtapa(etapaActual, controller.signal.aborted ? codigoInterrupcion() : 'ERROR', { herramienta: name, estadoHttpProveedor }); }
          if (controller.signal.aborted) return responseError(codigoInterrupcion(), solicitudId);
          if (!result.ok) return errorDeEtapa(result.error?.codigo === 'SERVICIO' ? 'supabase' : etapaActual, result.error?.codigo === 'NO_AUTORIZADO' ? 'NO_AUTH'
            : result.error?.codigo === 'TIEMPO_AGOTADO' ? 'TIEMPO'
              : result.error?.codigo === 'CANCELADA' ? 'CANCELADO'
                : result.error?.codigo === 'INTEGRACION_PENDIENTE' ? 'CERRADO' : 'ERROR', { herramienta: name, estadoHttpProveedor });
          // Resultados privados nunca se adjuntan a messages ni se reenvían a NVIDIA.
          if (name === 'consultar_mis_reservas') return resultado({ tipo: 'resultado_titular', datos: result.datos }, solicitudId);
          if (name === 'preparar_borrador_publicacion') return resultado({ tipo: 'borrador_revisable', datos: result.datos }, solicitudId);
          if (name === 'consultar_mi_cuenta' || name === 'consultar_estado_vendedor'
            || name === 'consultar_publicaciones_propias' || name === 'navegar_campusloop') {
            return resultado(result.datos, solicitudId);
          }
          const safe = proyectarArticulos(result.datos.articulos);
          if (!safe) return responseError('ERROR', solicitudId);
          if (!busquedaCompleja && /\b(?:precio|cost[oa]|cu[aá]nto (?:vale|cobrar|pedir))\b/i.test(solicitud.mensaje)) {
            // Solo los campos públicos del catálogo se devuelven al proveedor para orientar el precio.
            messages.push({ role: 'assistant', content: '', tool_calls: [{ id: idCall, type: 'function',
              function: { name, arguments: JSON.stringify(args) } }] });
            messages.push({ role: 'tool', tool_call_id: idCall, content: JSON.stringify(safe) });
            continue;
          }
          return resultado({ tipo: 'resultado_catalogo', articulos: safe }, solicitudId);
        }
      }
      return responseError('ERROR', solicitudId);
    } catch {
      return errorDeEtapa(etapaActual, controller.signal.aborted ? codigoInterrupcion() : 'ERROR');
    } finally { clearTimeout(timer); request.signal.removeEventListener('abort', relay); tools?.desmontar(); }
  };
}

// Herramientas y cuotas compartidas están implementadas; el endpoint sigue
// cerrado hasta que coordinación configure y habilite IA_HABILITADA.
const adaptadoresPorDefecto = {
  reservarCuota: ({ actor, solicitudId, token, signal }) => reservarCuotaIa({
    env: process.env, actor, solicitudId, token, signal, operacion: 'AGENTE',
  }),
  crearServiciosAutorizados: ({ actor, token, signal, solicitudId }) => crearServiciosAgente({
    env: process.env, actor, token, signal, solicitudId,
  }),
};

export default async function agente(request) { return crearHandlerAgente(adaptadoresPorDefecto)(request); }
