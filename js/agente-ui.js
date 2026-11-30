import { resolverFotoPrivada } from './operaciones-tb4.js';

/* Datos: interfaz temporal; la integración productiva se activa solo por configuración de despliegue. */
const montajes = new WeakMap();
const MAX_TEXTO = 1000;
const MAX_MENSAJES = 20;
const UUID_AGENTE_UI = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const borradorPublicacionValido = b => b && typeof b === 'object' && !Array.isArray(b)
  && Object.keys(b).sort().join(',') === 'campusId,campusNombre,categoriaId,categoriaNombre,condicion,descripcion,precioCentimos,titulo'
  && typeof b.titulo === 'string' && !!b.titulo.trim() && Array.from(b.titulo).length <= 100
  && typeof b.descripcion === 'string' && !!b.descripcion.trim() && Array.from(b.descripcion).length <= 1000
  && UUID_AGENTE_UI.test(b.categoriaId) && UUID_AGENTE_UI.test(b.campusId)
  && typeof b.categoriaNombre === 'string' && !!b.categoriaNombre.trim() && Array.from(b.categoriaNombre).length <= 150
  && typeof b.campusNombre === 'string' && !!b.campusNombre.trim() && Array.from(b.campusNombre).length <= 150
  && Number.isSafeInteger(b.precioCentimos) && b.precioCentimos > 0
  && ['nuevo', 'como_nuevo', 'buen_estado', 'usado'].includes(b.condicion);
const BIENVENIDA = '¡Hola! Soy el asistente de CampusLoop. Puedo ayudarte a buscar artículos, consultar tu cuenta y preparar publicaciones.';
const LISTA = 'Servicio no disponible';
const ERRORES_VOZ = {
  'not-allowed': 'El navegador bloqueó la voz por permisos, privacidad o seguridad. Revisa el permiso del micrófono; puedes escribir.',
  'service-not-allowed': 'El navegador no permite este servicio de reconocimiento. Puedes seguir escribiendo.',
  'audio-capture': 'No se pudo captar audio del micrófono. Comprueba que esté conectado y disponible; puedes escribir.',
  network: 'El servicio de voz del navegador no pudo transcribir por un fallo de conexión o disponibilidad. Puedes escribir.',
  'language-not-supported': 'El navegador no admite reconocimiento en es-PE. No se cambió el idioma; puedes escribir.',
  'no-speech': 'No se detectó voz. Puedes volver a intentarlo o escribir.',
  aborted: 'Reconocimiento cancelado. Puedes seguir escribiendo.',
};

/* Funciones y elementos: una instancia por documento, con APIs de voz inyectables. */
export function montarAgente({ documento = globalThis.document,
  Reconocimiento = documento?.defaultView?.SpeechRecognition ?? documento?.defaultView?.webkitSpeechRecognition,
  sintesis = documento?.defaultView?.speechSynthesis,
  Locucion = documento?.defaultView?.SpeechSynthesisUtterance,
} = {}) {
  if (!documento?.body || !documento.defaultView) throw new TypeError('Se requiere un documento cargado.');
  const anterior = montajes.get(documento);
  if (anterior?.raiz.isConnected) return anterior;
  anterior?.desmontar();
  const ventana = documento.defaultView;
  let viva = true, abierta = false, reconocimiento = null, locucion = null, locucionBoton = null;
  let lecturaAutomatica = false, temporizadorLectura = null;
  let secuenciaVoz = 0, enviando = false, envioActual = null;
  const historial = [], historialVisual = [], limpiezas = [], temporales = [];
  let restaurada = false, silenciarVisual = false;
  let borradorConversacion = null;
  const accionesMemoria = new Set(), accionesEstadoConversacion = new Set();
  const accionesEnvio = new Set(), accionesCancelacion = new Set();
  let mensajeMemoria = null;
  const diagnosticoVoz = { intentos: 0, eventos: [] };
  function registrarVoz(evento, codigo) {
    // Solo tipos y códigos controlados: nunca audio, texto reconocido ni errores internos.
    diagnosticoVoz.eventos.push({ evento, ...(codigo ? { codigo } : {}) });
    if (diagnosticoVoz.eventos.length > 12) diagnosticoVoz.eventos.shift();
  }
  const nodo = (tag, clase, texto) => {
    const e = documento.createElement(tag); e.className = `cl-agente-${clase}`;
    if (texto !== undefined) e.textContent = texto;
    return e;
  };
  const boton = (clase, texto) => { const e = nodo('button', clase, texto); e.type = 'button'; return e; };
  // SVG propios y constantes: ningún atributo ni trazado procede del usuario.
  function icono(nombre) {
    const ns = 'http://www.w3.org/2000/svg', svg = documento.createElementNS(ns, 'svg');
    for (const [clave, valor] of Object.entries({ viewBox: '0 0 32 32', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(clave, valor);
    const trazos = {
      robot: [['rect', { x: 6, y: 10, width: 20, height: 17, rx: 7 }], ['path', { d: 'M16 6v4M3 16v6m26-6v6m-17 1h8' }], ['circle', { cx: 16, cy: 4, r: 2 }], ['circle', { cx: 12, cy: 17, r: 1, fill: 'currentColor' }], ['circle', { cx: 20, cy: 17, r: 1, fill: 'currentColor' }]],
      cerrar: [['path', { d: 'm9 9 14 14M23 9 9 23' }]],
      micro: [['rect', { x: 12, y: 4, width: 8, height: 16, rx: 4 }], ['path', { d: 'M8 15v2a8 8 0 0 0 16 0v-2M16 25v4m-5 0h10' }]],
      enviar: [['path', { d: 'm6 5 22 11L6 27l4-11L6 5Zm4 11h18' }]],
      borrar: [['path', { d: 'M7 9h18M12 9V5h8v4M9 9l1 19h12l1-19M14 14v9m4-9v9' }]],
      altavoz: [['path', { d: 'M6 13h5l7-6v18l-7-6H6v-6Zm16-3a8 8 0 0 1 0 12m3-16a13 13 0 0 1 0 20' }]],
      detener: [['rect', { x: 9, y: 9, width: 14, height: 14, rx: 2, fill: 'currentColor', stroke: 'none' }]],
    };
    for (const [tag, atributos] of trazos[nombre]) {
      const trazo = documento.createElementNS(ns, tag);
      for (const [clave, valor] of Object.entries(atributos)) trazo.setAttribute(clave, valor);
      svg.append(trazo);
    }
    return svg;
  }
  function botonIcono(clase, nombre, etiqueta) {
    const e = boton(clase); e.setAttribute('aria-label', etiqueta); e.title = etiqueta; e.append(icono(nombre)); return e;
  }
  const raiz = nodo('div', 'raiz');
  let prefijo = 'cl-agente';
  for (let i = 1; documento.getElementById(`${prefijo}-panel`); i++) prefijo = `cl-agente-${i}`;
  const abrir = botonIcono('abrir', 'robot', 'Abrir asistente CampusLoop');
  abrir.setAttribute('aria-expanded', 'false'); abrir.setAttribute('aria-controls', `${prefijo}-panel`);
  const panel = nodo('section', 'panel'); panel.id = `${prefijo}-panel`; panel.hidden = true;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-labelledby', `${prefijo}-titulo`);
  const cabecera = nodo('div', 'cabecera');
  const avatar = nodo('div', 'avatar'); avatar.append(icono('robot')); avatar.setAttribute('aria-hidden', 'true');
  const identidad = nodo('div', 'identidad');
  const titulo = nodo('h2', 'titulo', 'Asistente CampusLoop'); titulo.id = `${prefijo}-titulo`;
  const disponibilidad = nodo('p', 'disponibilidad', LISTA);
  identidad.append(titulo, disponibilidad);
  const cerrarBoton = botonIcono('cerrar', 'cerrar', 'Cerrar asistente CampusLoop');
  cabecera.append(avatar, identidad, cerrarBoton);
  const estado = nodo('p', 'estado', LISTA);
  estado.setAttribute('role', 'status'); estado.setAttribute('aria-atomic', 'true');
  const mensajes = nodo('div', 'mensajes'); mensajes.setAttribute('role', 'log');
  mensajes.setAttribute('aria-label', 'Conversación con el asistente');
  mensajes.setAttribute('aria-live', 'polite'); mensajes.setAttribute('aria-relevant', 'additions');
  mensajes.setAttribute('aria-atomic', 'false'); mensajes.tabIndex = 0;
  const aviso = nodo('p', 'aviso', 'Tus mensajes son temporales. El contexto de búsqueda permitido solo se guarda con consentimiento.');
  aviso.id = `${prefijo}-aviso`;
  const vozAviso = nodo('p', 'aviso', typeof Reconocimiento === 'function'
    ? 'Voz: el micrófono se activa al pulsarlo. La transcripción puede usar un servicio del navegador; revisa el texto antes de enviarlo.'
    : 'Este navegador no ofrece reconocimiento de voz. Puedes continuar escribiendo.');
  vozAviso.id = `${prefijo}-voz-aviso`;
  const formulario = nodo('form', 'formulario'); formulario.noValidate = true;
  const etiqueta = nodo('label', 'sr', 'Tu mensaje para el asistente'); etiqueta.htmlFor = `${prefijo}-texto`;
  const texto = nodo('textarea', 'texto'); texto.id = `${prefijo}-texto`; texto.rows = 1; texto.maxLength = MAX_TEXTO;
  texto.placeholder = 'Escribe un mensaje…';
  texto.setAttribute('aria-describedby', `${aviso.id} ${vozAviso.id} ${prefijo}-limite`);
  const limite = nodo('p', 'sr', 'Máximo 1000 caracteres. Enter envía; Shift+Enter añade una línea.'); limite.id = `${prefijo}-limite`;
  const error = nodo('p', 'error'); error.id = `${prefijo}-error`; error.hidden = true;
  error.setAttribute('role', 'alert');
  const composer = nodo('div', 'composer');
  const enviar = botonIcono('enviar', 'enviar', 'Enviar mensaje al asistente'); enviar.type = 'submit';
  const cancelarSolicitud = boton('cancelar-solicitud', 'Cancelar solicitud'); cancelarSolicitud.hidden = true;
  const micro = botonIcono('micro', 'micro', 'Activar micrófono'); micro.disabled = typeof Reconocimiento !== 'function';
  micro.setAttribute('aria-pressed', 'false'); micro.setAttribute('aria-describedby', vozAviso.id);
  composer.append(texto, micro, cancelarSolicitud, enviar);
  formulario.append(etiqueta, limite, error, composer);
  const utilidades = nodo('div', 'utilidades');
  const borrar = botonIcono('borrar', 'borrar', 'Borrar conversación local');
  const leer = botonIcono('leer', 'altavoz', 'Leer bienvenida pública');
  leer.disabled = typeof sintesis?.speak !== 'function' || typeof sintesis?.cancel !== 'function' || typeof Locucion !== 'function';
  leer.setAttribute('aria-pressed', 'false');
  const opcionLectura = nodo('label', 'lectura-automatica');
  const activarLectura = documento.createElement('input'); activarLectura.type = 'checkbox'; activarLectura.checked = false;
  activarLectura.disabled = leer.disabled;
  opcionLectura.append(activarLectura, documento.createTextNode(' Leer nuevas respuestas en voz alta'));
  const ttsAviso = nodo('p', 'aviso', leer.disabled
    ? 'Lectura hablada no disponible. El texto sigue funcionando.'
    : 'La lectura es opcional y está apagada al inicio. Según la voz disponible, el navegador podría usar un servicio de voz remoto. Nunca se leen tus mensajes.');
  const informacion = nodo('details', 'informacion');
  const detalles = nodo('div', 'detalles');
  const consentimiento = nodo('label', 'aviso'); consentimiento.hidden = true;
  const recordar = documento.createElement('input'); recordar.type = 'checkbox'; recordar.disabled = true;
  const consentimientoTexto = documento.createTextNode(' Recordar mi selección de búsqueda en esta pestaña durante la sesión');
  consentimiento.append(recordar, consentimientoTexto);
  detalles.append(consentimiento, aviso, vozAviso, ttsAviso);
  informacion.append(nodo('summary', 'resumen', 'Privacidad y voz'), detalles);
  utilidades.append(informacion, opcionLectura, borrar);
  const pie = nodo('div', 'pie'); pie.append(utilidades, formulario);
  panel.append(cabecera, estado, mensajes, pie);
  raiz.append(abrir, panel); documento.body.append(raiz);

  function informar(mensaje) {
    if (viva && (!enviando || mensaje === 'Procesando solicitud…')) estado.textContent = mensaje;
  }
  function registrarTemporal(item, rol, limpiar = () => {}) {
    temporales.push({ item, rol, limpiar });
    if (temporales.length <= MAX_MENSAJES) return;
    const antiguo = temporales.shift();
    if (locucionBoton && antiguo.item.contains(locucionBoton)) detenerLectura();
    antiguo.limpiar(); antiguo.item.remove();
  }
  function limpiarTemporales() {
    detenerLectura();
    for (const entrada of temporales) { entrada.limpiar(); entrada.item.remove(); }
    temporales.length = 0; historial.length = 0; historialVisual.length = 0;
  }
  function descartarBorrador() {
    if (!viva) return;
    for (let i = temporales.length - 1; i >= 0; i--) {
      if (temporales[i].rol !== 'borrador') continue;
      const entrada = temporales.splice(i, 1)[0];
      if (locucionBoton && entrada.item.contains(locucionBoton)) detenerLectura();
      entrada.limpiar(); entrada.item.remove();
    }
    borradorConversacion = null;
    for (let i = historialVisual.length - 1; i >= 0; i--) {
      if (historialVisual[i].tipo === 'borrador') historialVisual.splice(i, 1);
    }
    notificarEstadoConversacion();
  }
  function errorTexto(mensaje = '') {
    error.textContent = mensaje; error.hidden = !mensaje;
    texto.setAttribute('aria-invalid', String(!!mensaje));
    texto.setAttribute('aria-describedby', `${aviso.id} ${vozAviso.id} ${limite.id}${mensaje ? ' ' + error.id : ''}`);
    if (mensaje) informar('Mensaje no enviado · revisa el campo');
  }
  function contenidoSeguro(contenido) {
    const caja = nodo('div', 'contenido');
    let lista = null, tipoLista = null;
    for (const linea of contenido.split('\n')) {
      const viñeta = /^(?:[-*]\s+|\d+[.)]\s+)(.*)$/.exec(linea);
      const tipo = viñeta ? (/^\d/.test(linea) ? 'ol' : 'ul') : null;
      if (tipo !== tipoLista) { lista = tipo ? documento.createElement(tipo) : null; tipoLista = tipo; if (lista) caja.append(lista); }
      const fila = documento.createElement(tipo ? 'li' : 'div');
      const textoLinea = viñeta ? viñeta[1] : linea;
      const partes = textoLinea.split(/(\*\*[^*\n]{1,200}\*\*)/g);
      for (const parte of partes) {
        if (parte.startsWith('**') && parte.endsWith('**')) {
          const fuerte = documento.createElement('strong'); fuerte.textContent = parte.slice(2, -2); fila.append(fuerte);
        } else fila.append(documento.createTextNode(parte));
      }
      (lista ?? caja).append(fila);
    }
    return caja;
  }
  function agregarMensaje(rol, contenido, { bienvenida = false } = {}) {
    const cercaDelFinal = mensajes.scrollHeight - mensajes.scrollTop - mensajes.clientHeight < 48;
    const item = nodo('div', rol === 'usuario' ? 'mensaje-usuario' : 'mensaje-info');
    item.append(nodo('span', 'sr', rol === 'usuario' ? 'Tú: ' : 'Información del asistente: '),
      rol === 'usuario' ? nodo('p', 'contenido', contenido) : contenidoSeguro(contenido));
    if (bienvenida) item.append(leer);
    mensajes.append(item);
    if (!bienvenida) registrarTemporal(item, rol);
    if (!bienvenida && !silenciarVisual) {
      historialVisual.push({ tipo: rol === 'usuario' ? 'usuario' : 'mensaje', texto: contenido,
        ...(rol === 'usuario' ? { estado: 'pendiente' } : {}) });
      if (historialVisual.length > MAX_MENSAJES) historialVisual.shift();
      notificarEstadoConversacion();
    }
    if (cercaDelFinal) mensajes.scrollTop = mensajes.scrollHeight;
    return item;
  }
  agregarMensaje('informacion', BIENVENIDA, { bienvenida: true });
  function estadoLectura(botonActivo = null) {
    for (const control of [leer, locucionBoton, botonActivo]) {
      if (!control) continue;
      const activa = control === botonActivo;
      const bienvenida = control === leer;
      const etiqueta = activa ? 'Detener lectura' : bienvenida ? 'Leer bienvenida pública' : 'Leer respuesta del asistente';
      control.setAttribute('aria-pressed', String(activa)); control.setAttribute('aria-label', etiqueta); control.title = etiqueta;
      control.replaceChildren(icono(activa ? 'detener' : 'altavoz'));
    }
  }
  function detenerLectura(anunciar = false) {
    if (temporizadorLectura !== null) ventana.clearTimeout?.(temporizadorLectura);
    temporizadorLectura = null;
    const anterior = locucion; locucion = null; estadoLectura(); locucionBoton = null;
    if (anterior) { anterior.onstart = anterior.onend = anterior.onerror = null; try { sintesis.cancel(); } catch { /* El texto sigue disponible. */ } }
    if (anunciar && anterior) informar('Lectura detenida.');
  }
  function textoParaLectura(valor) {
    if (typeof valor !== 'string') return null;
    const textoLimpio = valor.replace(/\*\*|[`#]/g, '').replace(/(?:^|\n)\s*(?:[-*]|\d+[.)])\s+/g, '\n').trim();
    if (!textoLimpio || textoLimpio.length > 4000 || /https?:\/\/|www\.|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|\beyJ[A-Za-z0-9_-]{15,}|\b(?:apikey|token|secret|password|contraseña|credenciales|authorization|bearer|UUID|RPC|SQL)\b|\bHTTP\s+\d{3}\b|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(textoLimpio)
      || /^(?:error|servicio no disponible|no se pudo|validaci[oó]n|inesperado)\b/i.test(textoLimpio)
      || /^[{[]/.test(textoLimpio)) return null;
    return textoLimpio;
  }
  function vozPreferida() {
    let voces;
    try { voces = sintesis.getVoices?.() ?? []; } catch { voces = []; }
    const españolas = Array.from(voces).filter(voz => /^es(?:-|$)/i.test(voz.lang));
    const puntaje = voz => (/^es-PE$/i.test(voz.lang) ? 0 : /^es-(?:MX|CO|CL|AR|EC|BO|UY|VE|PY|CR|GT|SV|HN|NI|PA|DO|CU|PR)$/i.test(voz.lang) ? 1 : 2)
      + (voz.localService ? 0 : 3);
    return españolas.sort((a, b) => puntaje(a) - puntaje(b))[0] ?? null;
  }
  function leerTexto(valor, control) {
    if (!viva || !abierta || documento.hidden || reconocimiento || leer.disabled || !control?.isConnected) return false;
    const contenido = textoParaLectura(valor);
    if (!contenido) return false;
    detenerLectura();
    try {
      const nueva = new Locucion(contenido); nueva.lang = 'es-PE';
      const voz = vozPreferida(); if (voz) nueva.voice = voz;
      locucion = nueva; locucionBoton = control; estadoLectura(control);
      let iniciada = false;
      nueva.onstart = () => { iniciada = true; };
      nueva.onend = () => {
        if (viva && locucion === nueva) {
          if (temporizadorLectura !== null) ventana.clearTimeout?.(temporizadorLectura);
          temporizadorLectura = null; locucion = null; estadoLectura(); locucionBoton = null;
          informar('Lectura finalizada.');
        }
      };
      nueva.onerror = () => { if (viva && locucion === nueva) { detenerLectura(); informar('La lectura no está disponible. Puedes continuar con texto.'); } };
      sintesis.speak(nueva);
      temporizadorLectura = ventana.setTimeout(() => {
        if (viva && locucion === nueva && !iniciada && sintesis.speaking !== true) {
          detenerLectura(); informar('El navegador no inició la lectura. Puedes intentarlo con el altavoz.');
        }
      }, 5000);
      return true;
    } catch { detenerLectura(); informar('La lectura no está disponible. Puedes continuar con texto.'); return false; }
  }
  function detenerVoz(anunciar = false) {
    const anterior = reconocimiento; reconocimiento = null; secuenciaVoz++;
    micro.replaceChildren(icono('micro')); micro.setAttribute('aria-label', 'Activar micrófono'); micro.title = 'Activar micrófono'; micro.setAttribute('aria-pressed', 'false');
    if (anterior) {
      registrarVoz('abort_solicitado');
      anterior.onstart = anterior.onresult = anterior.onerror = anterior.onend = null;
      try { anterior.abort(); } catch { /* No hay grabaciones propias que limpiar. */ }
    }
    if (anunciar) informar('Reconocimiento cancelado. Puedes escribir o volver a pulsar el micrófono.');
  }
  function cerrar({ devolverFoco = true } = {}) {
    if (!viva) return;
    abierta = false; detenerVoz(); detenerLectura(); panel.hidden = true; informacion.open = false;
    abrir.hidden = false; abrir.setAttribute('aria-expanded', 'false');
    if (devolverFoco) abrir.focus({ preventScroll: true });
    notificarEstadoConversacion();
  }
  function abrirPanel() {
    if (!viva) return;
    abierta = true; panel.hidden = false; abrir.hidden = true; abrir.setAttribute('aria-expanded', 'true');
    texto.focus({ preventScroll: true }); actualizarGeometria();
    mensajes.scrollTop = mensajes.scrollHeight;
    notificarEstadoConversacion();
  }
  function despacharMensaje(pendiente) {
    if (!viva || enviando || !accionesEnvio.size || !pendiente.item.isConnected) return;
    if (!pendiente.contexto) pendiente.contexto = guardarHistorial('usuario', pendiente.contenido, false);
    enviando = true; envioActual = pendiente; enviar.disabled = true;
    pendiente.item.dataset.estado = 'pendiente';
    pendiente.aviso.textContent = '';
    pendiente.reintentar.hidden = true;
    cancelarSolicitud.hidden = false;
    disponibilidad.textContent = 'Procesando';
    informar('Procesando solicitud…');
    for (const accion of accionesEnvio) {
      try { Promise.resolve(accion(pendiente.contenido)).catch(() => finalizarSolicitud('No se pudo completar la solicitud.')); }
      catch { finalizarSolicitud('No se pudo completar la solicitud.'); }
    }
  }
  function enviarTexto(evento) {
    evento?.preventDefault();
    if (!viva || !abierta || enviando) return;
    const contenido = texto.value.trim();
    if (!contenido || texto.value.length > MAX_TEXTO) {
      errorTexto(contenido ? 'El mensaje admite como máximo 1000 caracteres.' : 'Escribe un mensaje antes de enviar.');
      texto.focus(); return;
    }
    if (!accionesEnvio.size) {
      errorTexto('Servicio no disponible. Intenta de nuevo cuando el agente esté conectado.');
      disponibilidad.textContent = LISTA;
      return;
    }
    try {
      detenerVoz(); errorTexto();
      const item = agregarMensaje('usuario', contenido);
      const avisoEnvio = nodo('p', 'error');
      avisoEnvio.setAttribute('role', 'status');
      avisoEnvio.hidden = true;
      const reintentar = boton('reintentar', 'Reintentar');
      reintentar.hidden = true;
      const pendiente = { contenido, item, aviso: avisoEnvio, reintentar,
        visual: historialVisual.at(-1), contexto: guardarHistorial('usuario', contenido, false) };
      reintentar.addEventListener('click', () => despacharMensaje(pendiente));
      item.append(avisoEnvio, reintentar);
      texto.value = ''; ajustarTexto();
      despacharMensaje(pendiente);
    } catch {
      enviando = false; enviar.disabled = false; cancelarSolicitud.hidden = true;
      informar('No se pudo enviar el mensaje.');
    }
  }
  function finalizarSolicitud(mensaje, contenidoEnviado = null) {
    if (!viva) return;
    const pendiente = envioActual;
    envioActual = null;
    enviando = false; enviar.disabled = false; cancelarSolicitud.hidden = true;
    const confirmada = contenidoEnviado !== null && pendiente?.contenido === contenidoEnviado;
    if (pendiente?.visual) pendiente.visual.estado = confirmada ? 'confirmado' : 'error';
    if (pendiente?.contexto) {
      if (confirmada) pendiente.contexto.confirmado = true;
      else {
        const indice = historial.indexOf(pendiente.contexto);
        if (indice !== -1) historial.splice(indice, 1);
        pendiente.contexto = null;
      }
    }
    if (pendiente?.item.isConnected) {
      pendiente.item.dataset.estado = confirmada ? 'confirmado' : 'error';
      pendiente.aviso.textContent = confirmada ? '' : mensaje;
      pendiente.aviso.hidden = confirmada;
      pendiente.reintentar.hidden = confirmada || !accionesEnvio.size;
    }
    if (pendiente) disponibilidad.textContent = confirmada ? 'Disponible'
      : /inicia sesión/i.test(mensaje) ? 'Inicia sesión para utilizar el agente' : LISTA;
    informar(mensaje);
    notificarEstadoConversacion();
  }
  function guardarHistorial(rol, contenido, confirmado = true) {
    if (!['usuario', 'asistente'].includes(rol) || typeof contenido !== 'string' || !contenido.trim()) return;
    const entrada = { rol, texto: contenido.slice(0, 2000), confirmado };
    historial.push(entrada);
    if (historial.length > 20) historial.splice(0, historial.length - 20);
    notificarEstadoConversacion();
    return entrada;
  }
  function notificarEstadoConversacion() {
    for (const callback of accionesEstadoConversacion) {
      try { callback(obtenerEstadoConversacion()); } catch { /* El almacenamiento de sesión es opcional. */ }
    }
  }
  function obtenerEstadoConversacion() {
    return { historial: historial.filter(item => item.confirmado).map(({ rol, texto }) => ({ rol, texto })),
      visual: historialVisual.slice(-MAX_MENSAJES).map(item => ({ ...item })),
      borrador: borradorConversacion ? { ...borradorConversacion } : null, abierta };
  }
  function restaurarEstadoConversacion(estadoGuardado, aplicarBorrador, recuperarConsulta) {
    if (!viva || restaurada || !estadoGuardado || typeof estadoGuardado !== 'object' || Array.isArray(estadoGuardado)
      || !['borrador,historial', 'abierta,borrador,historial,visual'].includes(Object.keys(estadoGuardado).sort().join(','))
      || !Array.isArray(estadoGuardado.historial) || estadoGuardado.historial.length > 20
      || !(estadoGuardado.borrador === null || borradorPublicacionValido(estadoGuardado.borrador))) return false;
    const entradas = estadoGuardado.historial;
    if (entradas.some(item => !item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).sort().join(',') !== 'rol,texto' || !['usuario', 'asistente'].includes(item.rol)
      || typeof item.texto !== 'string' || !item.texto.trim() || item.texto.length > 2000)) return false;
    const visual = estadoGuardado.visual ?? entradas.map(item => ({ tipo: item.rol === 'usuario' ? 'usuario' : 'mensaje',
      texto: item.texto, ...(item.rol === 'usuario' ? { estado: 'confirmado' } : {}) }));
    if (!Array.isArray(visual) || visual.length > MAX_MENSAJES || visual.some(item => !item || typeof item !== 'object'
      || !['usuario', 'mensaje', 'consulta', 'publico', 'borrador'].includes(item.tipo)
      || (['usuario', 'mensaje'].includes(item.tipo) && (typeof item.texto !== 'string' || !item.texto.trim()
        || item.texto.length > 4000))
      || (item.tipo === 'consulta' && !['cuenta_propietaria', 'estado_vendedor', 'publicaciones_propias', 'resultado_titular'].includes(item.consulta)))) return false;
    limpiarTemporales(); mensajes.replaceChildren(); agregarMensaje('informacion', BIENVENIDA, { bienvenida: true });
    for (const item of entradas) historial.push({ rol: item.rol, texto: item.texto, confirmado: true });
    silenciarVisual = true;
    for (const item of visual) {
      const entrada = { ...item, ...(item.tipo === 'usuario' && item.estado === 'pendiente' ? { estado: 'error' } : {}) };
      historialVisual.push(entrada);
      if (item.tipo === 'usuario') {
        const nodoMensaje = agregarMensaje('usuario', item.texto);
        if (entrada.estado === 'error') {
          const avisoEnvio = nodo('p', 'error', 'No se completó el envío. Puedes reintentar.');
          const reintentar = boton('reintentar', 'Reintentar');
          const pendiente = { contenido: item.texto, item: nodoMensaje, aviso: avisoEnvio, reintentar,
            visual: entrada, contexto: null };
          reintentar.addEventListener('click', () => despacharMensaje(pendiente));
          nodoMensaje.append(avisoEnvio, reintentar);
        }
      } else if (item.tipo === 'mensaje') {
        const restaurado = agregarMensaje('informacion', item.texto);
        agregarControlLectura(restaurado, item.texto, false);
      }
      else if (item.tipo === 'publico') renderizarSalida(item.salida, aplicarBorrador);
      else if (item.tipo === 'borrador' && estadoGuardado.borrador) renderizarSalida({ tipo: 'borrador_revisable',
        datos: { tipo: 'borrador_publicacion', borrador: estadoGuardado.borrador, requiereRevisionHumana: true } }, aplicarBorrador);
      else if (item.tipo === 'consulta') {
        const marcador = agregarMensaje('informacion', 'Actualizando consulta de tu cuenta…');
        if (typeof recuperarConsulta === 'function') void Promise.resolve(recuperarConsulta(item.consulta)).then(salida => {
          if (!viva || !marcador.isConnected) return;
          if (salida?.tipo !== item.consulta) {
            marcador.textContent = 'No se pudo recuperar esta consulta.'; return;
          }
          const anteriores = new Set(mensajes.children);
          silenciarVisual = true;
          const correcta = renderizarSalida(salida, aplicarBorrador);
          silenciarVisual = false;
          if (correcta) {
            for (const nuevo of [...mensajes.children].filter(n => !anteriores.has(n))) mensajes.insertBefore(nuevo, marcador);
            marcador.remove();
          } else marcador.textContent = 'No se pudo recuperar esta consulta.';
        }).catch(() => { if (marcador.isConnected) marcador.textContent = 'No se pudo recuperar esta consulta.'; });
      }
    }
    silenciarVisual = false;
    restaurada = true;
    if (estadoGuardado.abierta === true) abrirPanel();
    notificarEstadoConversacion();
    return true;
  }
  const rutasAgente = Object.freeze({
    inicio: '/pages/marketplace/inicio.html', explorar: '/pages/marketplace/explorar.html',
    cuenta: '/pages/cuenta/cuenta.html', publicaciones: '/pages/marketplace/mis-publicaciones.html',
    reservas: '/pages/reservas/reservas.html', publicar: '/pages/marketplace/publicar.html',
    activar_vendedor: '/pages/vendedor/activar-vendedor.html',
  });
  function presentarArticuloAgente(articulo, propio = false) {
    if (!articulo || typeof articulo.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(articulo.id)) return null;
    const tarjeta = nodo('article', 'resultado-articulo');
    const imagen = documento.createElement('img'); imagen.className = 'resultado-articulo-foto';
    imagen.alt = `Fotografía de ${articulo.titulo}`; imagen.hidden = true; imagen.loading = 'lazy';
    const tituloArticulo = nodo('p', 'contenido', articulo.titulo);
    const precioArticulo = nodo('p', 'contenido', new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(articulo.precioCentimos / 100));
    const estadoArticulo = nodo('p', 'aviso', articulo.estado);
    const enlace = documento.createElement('a'); enlace.href = `/pages/marketplace/detalle.html?id=${encodeURIComponent(articulo.id)}`;
    enlace.textContent = 'Abrir detalle';
    tarjeta.append(imagen, tituloArticulo, precioArticulo, estadoArticulo, enlace);
    if (propio) tarjeta.dataset.propio = 'true';
    void resolverFotoPrivada(articulo.id).then(r => {
      if (viva && tarjeta.isConnected && r?.ok && typeof r.datos?.url === 'string') {
        imagen.src = r.datos.url; imagen.hidden = false;
      }
    }).catch(() => {});
    return tarjeta;
  }
  function descripcionHablada(salida) {
    if (salida?.tipo === 'mensaje') return salida.mensaje;
    if (salida?.tipo === 'cuenta_propietaria' && salida.cuenta) {
      const c = salida.cuenta;
      return `Tu nombre es ${c.nombre || 'no registrado'}. Universidad: ${c.universidad || 'no registrada'}. Campus: ${c.campus || 'no registrado'}. Perfil vendedor: ${c.estadoVendedor || 'sin información'}.`;
    }
    if (['estado_vendedor', 'vendedor_no_aprobado'].includes(salida?.tipo)) return {
      APROBADO: 'Tu perfil vendedor está aprobado.', PENDIENTE: 'Tu solicitud de activación está pendiente de revisión.',
      RECHAZADO: 'Tu última solicitud de activación fue rechazada.', NO_SOLICITADO: 'Todavía no has solicitado activar el perfil vendedor.',
    }[salida.estado] ?? null;
    if (['resultado_catalogo', 'publicaciones_propias'].includes(salida?.tipo)) {
      const cantidad = salida.articulos.length;
      return cantidad ? `Encontré ${cantidad} ${salida.tipo === 'resultado_catalogo' ? 'artículos en el catálogo' : 'publicaciones propias'}. Puedes abrir sus detalles en la conversación.`
        : salida.tipo === 'resultado_catalogo' ? 'No encontré artículos que coincidan con la búsqueda.' : 'No encontré publicaciones propias sin retirar.';
    }
    if (salida?.tipo === 'resultado_titular') {
      const cantidad = salida.datos.reservas.length;
      return cantidad ? `Encontré ${cantidad} ${cantidad === 1 ? 'reserva propia' : 'reservas propias'}. Los estados se muestran en la conversación.` : 'No hay reservas propias registradas.';
    }
    if (salida?.tipo === 'navegacion') {
      const destinos = { inicio: 'Inicio', explorar: 'Explorar', cuenta: 'Mi cuenta', publicaciones: 'Mis publicaciones',
        reservas: 'Reservas', publicar: 'Publicar', activar_vendedor: 'Activar perfil vendedor', detalle: 'Detalle del artículo' };
      return destinos[salida.destino] ? `Puedes abrir ${destinos[salida.destino]} desde el enlace mostrado.` : null;
    }
    if (salida?.tipo === 'borrador_revisable') {
      const b = salida.datos.borrador;
      return `Preparé un borrador de ${b.titulo}, por ${new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(b.precioCentimos / 100)}. Revisa el título, la descripción y los demás datos antes de usarlo. Todavía no se ha publicado.`;
    }
    return null;
  }
  function agregarControlLectura(item, valor, nueva) {
    const descripcion = textoParaLectura(valor);
    if (!descripcion || !item || leer.disabled) return;
    const control = botonIcono('leer-respuesta', 'altavoz', 'Leer respuesta del asistente');
    control.setAttribute('aria-pressed', 'false');
    control.addEventListener('click', () => locucion && locucionBoton === control
      ? detenerLectura(true) : leerTexto(descripcion, control));
    item.append(control);
    if (nueva && lecturaAutomatica) leerTexto(descripcion, control);
  }
  function renderizarSalida(salida, aplicarBorrador, { nueva = false } = {}) {
    const anteriores = new Set(mensajes.children);
    const correcta = renderizarSalidaInterna(salida, aplicarBorrador);
    if (!correcta) return false;
    const item = [...mensajes.children].find(hijo => !anteriores.has(hijo));
    agregarControlLectura(item, descripcionHablada(salida), nueva);
    return correcta;
  }
  function renderizarSalidaInterna(salida, aplicarBorrador) {
    if (!viva || !salida || typeof salida !== 'object') return false;
    if (salida.tipo === 'mensaje' && typeof salida.mensaje === 'string'
      && salida.mensaje.trim() && salida.mensaje.length <= 4000) {
      agregarMensaje('informacion', salida.mensaje); guardarHistorial('asistente', salida.mensaje); return true;
    }
    if (salida.tipo === 'cuenta_propietaria' && salida.cuenta) {
      const c = salida.cuenta;
      const filas = [
        `Nombre: ${c.nombre || 'No registrado'}`,
        `Universidad: ${c.universidad || 'No registrada'}`,
        `Campus: ${c.campus || 'No registrado'}`,
        `Perfil vendedor: ${c.estadoVendedor}`,
      ];
      agregarMensaje('informacion', filas.join('\n')); return true;
    }
    if (salida.tipo === 'estado_vendedor' || salida.tipo === 'vendedor_no_aprobado') {
      const textoEstado = { APROBADO: 'Tu perfil vendedor está aprobado.', PENDIENTE: 'Tu solicitud de activación está pendiente de revisión.',
        RECHAZADO: 'Tu última solicitud de activación fue rechazada.', NO_SOLICITADO: 'Todavía no has solicitado activar el perfil vendedor.' }[salida.estado];
      agregarMensaje('informacion', textoEstado || 'No se pudo comprobar el estado vendedor.');
      if (salida.vendedorActivado === false || salida.estado !== 'APROBADO') {
        const link = documento.createElement('a'); link.href = rutasAgente.activar_vendedor;
        link.textContent = 'Ir a Activar vendedor';
        const contenedor = nodo('div', 'mensaje-info'); contenedor.append(link); mensajes.append(contenedor);
        registrarTemporal(contenedor, 'resultado');
      }
      return true;
    }
    if (salida.tipo === 'resultado_catalogo' && Array.isArray(salida.articulos) && salida.articulos.length <= 24) {
      const contenedor = nodo('div', 'mensaje-info');
      contenedor.append(nodo('p', 'contenido', salida.articulos.length
        ? `Encontré ${salida.articulos.length} artículo${salida.articulos.length === 1 ? '' : 's'} en el catálogo.`
        : 'No encontré artículos que coincidan con la búsqueda.'));
      for (const articulo of salida.articulos) {
        const tarjeta = presentarArticuloAgente(articulo);
        if (!tarjeta) return false;
        contenedor.append(tarjeta);
      }
      mensajes.append(contenedor); registrarTemporal(contenedor, 'resultado'); return true;
    }
    if (salida.tipo === 'publicaciones_propias' && Array.isArray(salida.articulos) && salida.articulos.length <= 24) {
      const contenedor = nodo('div', 'mensaje-info');
      contenedor.append(nodo('p', 'contenido', salida.articulos.length
        ? `Encontré ${salida.articulos.length} publicación${salida.articulos.length === 1 ? '' : 'es'} propia${salida.articulos.length === 1 ? '' : 's'} sin retirar${salida.articulos.length === 24 ? ' en esta consulta; puede haber más' : ''}.`
        : 'No encontré publicaciones propias sin retirar.'));
      for (const articulo of salida.articulos) {
        const tarjeta = presentarArticuloAgente(articulo, true);
        if (!tarjeta) return false;
        contenedor.append(tarjeta);
      }
      mensajes.append(contenedor); registrarTemporal(contenedor, 'resultado'); return true;
    }
    if (salida.tipo === 'navegacion') {
      const href = salida.destino === 'detalle' && typeof salida.articuloId === 'string'
        ? `/pages/marketplace/detalle.html?id=${encodeURIComponent(salida.articuloId)}`
        : rutasAgente[salida.destino];
      if (!href) return false;
      const contenedor = nodo('div', 'mensaje-info');
      const actual = ventana.location.pathname + ventana.location.search;
      const enDestino = salida.destino === 'detalle' ? actual === href : ventana.location.pathname === href;
      contenedor.append(nodo('p', 'contenido', enDestino
        ? 'Ya estás en esta página de CampusLoop.' : 'Abriendo la página solicitada…'));
      const enlace = documento.createElement('a'); enlace.href = href; enlace.textContent = 'Abrir página';
      contenedor.append(enlace); mensajes.append(contenedor); registrarTemporal(contenedor, 'resultado');
      if (!enDestino && !silenciarVisual) ventana.setTimeout(() => {
        if (viva && contenedor.isConnected) ventana.location.assign(href);
      }, 0);
      return true;
    }
    if (salida.tipo === 'resultado_titular' && salida.datos?.destino === 'titular'
      && Array.isArray(salida.datos.reservas) && salida.datos.reservas.length <= 24
      && salida.datos.reservas.every((r, i) => Object.hasOwn(salida.datos.reservas, i)
        && r && typeof r.id === 'string' && /^[0-9a-f-]{36}$/i.test(r.id)
        && (r.titulo === null || typeof r.titulo === 'string')
        && (r.precioCentimos === null || Number.isSafeInteger(r.precioCentimos))
        && ['pendiente', 'confirmada', 'cancelada', 'rechazada', 'expirada', 'completada'].includes(r.estado)
        && ['comprador', 'vendedor'].includes(r.rol) && Number.isFinite(Date.parse(r.fecha))
        && r.enlace === `/pages/reservas/reservas.html?reservaId=${r.id.toLowerCase()}`)) {
      const contenedor = nodo('div', 'mensaje-info');
      contenedor.append(nodo('p', 'contenido', salida.datos.reservas.length
        ? `${salida.datos.reservas.length} ${salida.datos.reservas.length === 1 ? 'reserva propia' : 'reservas propias'} en esta consulta.`
        : 'No hay reservas propias registradas.'));
      const estados = { pendiente: 'Pendiente', confirmada: 'Confirmada', cancelada: 'Cancelada',
        rechazada: 'Rechazada', expirada: 'Expirada', completada: 'Completada' };
      for (const reserva of salida.datos.reservas) {
        const tarjeta = nodo('article', 'resultado-reserva');
        tarjeta.append(nodo('p', 'contenido', reserva.titulo || 'Artículo no disponible'));
        if (reserva.precioCentimos !== null) tarjeta.append(nodo('p', 'contenido',
          new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(reserva.precioCentimos / 100)));
        tarjeta.append(nodo('p', 'aviso', `${estados[reserva.estado]} · Como ${reserva.rol}`));
        tarjeta.append(nodo('p', 'aviso', new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Lima' }).format(new Date(reserva.fecha))));
        const enlace = documento.createElement('a'); enlace.href = reserva.enlace; enlace.textContent = 'Abrir reserva';
        tarjeta.append(enlace); contenedor.append(tarjeta);
      }
      mensajes.append(contenedor); registrarTemporal(contenedor, 'resultado'); return true;
    }
    if (salida.tipo === 'borrador_revisable' && salida.datos?.tipo === 'borrador_publicacion'
      && salida.datos.requiereRevisionHumana === true) {
      const borradorOriginal = salida.datos.borrador;
      if (!borradorPublicacionValido(borradorOriginal)) return false;
      const { titulo, descripcion } = borradorOriginal;
      borradorConversacion = { ...borradorOriginal };
      const item = nodo('div', 'mensaje-info');
      const importe = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(borradorOriginal.precioCentimos / 100);
      item.append(nodo('p', 'contenido', `Borrador para revisión humana. No se ha publicado. ${borradorOriginal.categoriaNombre} · ${importe} · ${borradorOriginal.condicion} · ${borradorOriginal.campusNombre}.`));
      const tituloEditable = nodo('input', 'borrador-titulo'); tituloEditable.value = titulo;
      tituloEditable.maxLength = 100; tituloEditable.setAttribute('aria-label', 'Título del borrador');
      const descripcionEditable = nodo('textarea', 'borrador-descripcion'); descripcionEditable.value = descripcion;
      descripcionEditable.maxLength = 1000; descripcionEditable.setAttribute('aria-label', 'Descripción del borrador');
      const usar = boton('borrador-usar', 'Usar borrador revisado');
      usar.disabled = typeof aplicarBorrador !== 'function';
      if (usar.disabled) usar.title = 'Integración con Publicar pendiente';
      let activo = true, pendiente = false, usado = false;
      const alUsar = async () => {
        if (!viva || !activo || pendiente || usado || !item.isConnected || typeof aplicarBorrador !== 'function') return;
        const borrador = { ...borradorOriginal, titulo: tituloEditable.value, descripcion: descripcionEditable.value };
        if (!borrador.titulo.trim() || borrador.titulo.length > 100
          || !borrador.descripcion.trim() || borrador.descripcion.length > 1000) {
          informar('Revisa el título y la descripción del borrador.'); return;
        }
        pendiente = true; usar.disabled = true;
        const vigente = () => viva && activo && item.isConnected
          && tituloEditable.value === borrador.titulo && descripcionEditable.value === borrador.descripcion;
        try {
          const aplicado = await aplicarBorrador(borrador, vigente);
          if (vigente()) {
            usado = aplicado === true;
            if (usado) { borradorConversacion = null; notificarEstadoConversacion(); }
            informar(usado ? 'Borrador trasladado para revisión en Publicar.'
              : 'No se pudo trasladar el borrador. Conservamos tus cambios.');
          }
        } catch { if (vigente()) informar('No se pudo trasladar el borrador. Conservamos tus cambios.'); }
        finally { pendiente = false; if (activo) usar.disabled = usado; }
      };
      const actualizarBorrador = () => {
        if (!viva || !activo || !item.isConnected) return;
        borradorConversacion = { ...borradorOriginal, titulo: tituloEditable.value, descripcion: descripcionEditable.value };
        notificarEstadoConversacion();
      };
      tituloEditable.addEventListener('input', actualizarBorrador);
      descripcionEditable.addEventListener('input', actualizarBorrador);
      usar.addEventListener('click', alUsar);
      item.append(tituloEditable, descripcionEditable, usar); mensajes.append(item);
      registrarTemporal(item, 'borrador', () => {
        activo = false; usar.disabled = true; usar.removeEventListener('click', alUsar);
        tituloEditable.removeEventListener('input', actualizarBorrador);
        descripcionEditable.removeEventListener('input', actualizarBorrador);
        borradorConversacion = null; notificarEstadoConversacion();
      });
      notificarEstadoConversacion();
      return true;
    }
    return false;
  }
  function presentarSalida(salida, aplicarBorrador) {
    const estructurada = salida?.tipo !== 'mensaje';
    if (estructurada) silenciarVisual = true;
    let correcta;
    try { correcta = renderizarSalida(salida, aplicarBorrador, { nueva: true }); }
    finally { silenciarVisual = false; }
    if (correcta && estructurada) {
      const tipo = salida.tipo;
      const entrada = tipo === 'resultado_catalogo' || tipo === 'navegacion'
        ? { tipo: 'publico', salida }
        : tipo === 'borrador_revisable' ? { tipo: 'borrador' }
          : { tipo: 'consulta', consulta: tipo === 'vendedor_no_aprobado' ? 'estado_vendedor' : tipo };
      historialVisual.push(entrada);
      if (historialVisual.length > MAX_MENSAJES) historialVisual.shift();
      notificarEstadoConversacion();
    }
    return correcta;
  }
  function iniciarVoz() {
    if (!viva || !abierta || micro.disabled) return;
    if (reconocimiento) { detenerVoz(true); return; }
    detenerLectura();
    diagnosticoVoz.intentos++; diagnosticoVoz.eventos.length = 0;
    const turno = ++secuenciaVoz;
    let instancia;
    try { instancia = new Reconocimiento(); } catch { registrarVoz('error', 'constructor-fallido'); informar('No pudimos inicializar el reconocimiento del navegador. Puedes escribir.'); return; }
    reconocimiento = instancia;
    const actual = () => viva && abierta && reconocimiento === instancia && turno === secuenciaVoz;
    instancia.lang = 'es-PE'; instancia.continuous = false; instancia.interimResults = false;
    instancia.onstart = () => { if (actual()) { registrarVoz('start'); informar('Escuchando… pulsa Detener micrófono para cancelar.'); } };
    instancia.onresult = evento => {
      if (!actual()) return;
      registrarVoz('result');
      let transcripcion = '';
      for (let i = 0; i < (evento.results?.length ?? 0); i++) transcripcion += (evento.results[i]?.[0]?.transcript ?? '') + ' ';
      transcripcion = transcripcion.trim();
      if (!transcripcion) { detenerVoz(); informar('No se detectó voz. Puedes escribir o intentarlo de nuevo.'); return; }
      if (transcripcion.length > MAX_TEXTO) {
        detenerVoz(); informar('La transcripción supera 1000 caracteres. Conservamos tu texto anterior; prueba una frase más corta.'); return;
      }
      texto.value = transcripcion; errorTexto(); ajustarTexto(); detenerVoz();
      informar('Transcripción lista · revisa y envía cuando quieras'); texto.focus({ preventScroll: true });
    };
    instancia.onerror = evento => {
      if (!actual()) return;
      const codigo = Object.hasOwn(ERRORES_VOZ, evento.error) ? evento.error : 'desconocido';
      registrarVoz('error', codigo);
      detenerVoz(); informar(ERRORES_VOZ[codigo] ?? 'El navegador no pudo transcribir. Puedes seguir escribiendo.');
    };
    instancia.onend = () => { if (actual()) { registrarVoz('end'); detenerVoz(); informar('El navegador terminó sin transcripción. Puedes escribir o volver a intentarlo.'); } };
    micro.replaceChildren(icono('detener')); micro.setAttribute('aria-label', 'Detener micrófono'); micro.title = 'Detener micrófono'; micro.setAttribute('aria-pressed', 'true');
    informar('Activando reconocimiento… pulsa Detener micrófono para cancelar.');
    registrarVoz('start_solicitado');
    try { instancia.start(); } catch (fallo) {
      if (actual()) {
        const codigo = fallo?.name === 'NotAllowedError' ? 'not-allowed' : 'inicio-fallido';
        registrarVoz('error', codigo); detenerVoz();
        informar(ERRORES_VOZ[codigo] ?? 'No pudimos iniciar el reconocimiento del navegador. Puedes seguir escribiendo.');
      }
    }
  }
  function leerBienvenida() {
    leerTexto(BIENVENIDA, leer);
  }
  function borrarHistorial() {
    if (!viva) return;
    for (const accion of accionesCancelacion) { try { accion(); } catch { /* Sin datos de dependencias. */ } }
    enviando = false; envioActual = null; enviar.disabled = false; cancelarSolicitud.hidden = true;
    limpiarMemoria();
    detenerVoz(); detenerLectura(); limpiarTemporales(); mensajes.replaceChildren();
    agregarMensaje('informacion', BIENVENIDA, { bienvenida: true });
    informar(recordar.checked && !recordar.disabled
      ? 'Historial visible borrado. Comprobando el borrado del contexto guardado.'
      : 'Historial visible borrado. La memoria no está activa; no se confirmó borrado persistente.');
    if (abierta) texto.focus({ preventScroll: true });
  }
  // Puerto opcional D1.3A: recibir solo resúmenes deterministas del coordinador.
  // textContent protege el DOM; no clasifica texto libre como público/persistible.
  function limpiarMemoria() { mensajeMemoria?.remove(); mensajeMemoria = null; }
  function presentarMemoria({ estado: tipo, resumen = '' } = {}) {
    if (!viva) return false;
    const textos = {
      comprobando: 'Comprobando identidad y contexto permitido…',
      recordado: 'Contexto recordado: ', preparado: 'Contexto permitido preparado: ',
      conservado: 'Operación no completada. Contexto permitido en esta instancia: ',
      'sin-contexto': 'No hay contexto de búsqueda para recordar.',
      'sin-sesion': 'Sin sesión verificada: no se recupera memoria de una cuenta.',
      error: 'No se pudo recuperar o guardar el contexto. Puedes seguir escribiendo.',
      inactiva: 'Memoria no disponible: habilitación, configuración, productor o política pendientes. El chat sigue funcionando.',
      'sin-consentimiento': 'Memoria desactivada. Recordar contexto requiere tu consentimiento.',
      borrado: 'Historial visible y contexto guardado eliminados.',
      'error-borrado': 'Historial visible borrado. No se pudo confirmar la eliminación del contexto guardado.',
    };
    if (!Object.hasOwn(textos, tipo) || typeof resumen !== 'string' || resumen.length > 1000
      || (['recordado', 'preparado', 'conservado'].includes(tipo) && !resumen.trim())) return false;
    const cercaDelFinal = mensajes.scrollHeight - mensajes.scrollTop - mensajes.clientHeight < 48;
    limpiarMemoria(); mensajeMemoria = nodo('div', 'mensaje-info'); mensajeMemoria.dataset.memoria = tipo;
    mensajeMemoria.append(nodo('span', 'sr', 'Memoria de contexto; no es una respuesta de inteligencia artificial. '),
      nodo('p', 'contenido', textos[tipo] + (['recordado', 'preparado', 'conservado'].includes(tipo) ? resumen : '')));
    mensajes.append(mensajeMemoria);
    if (cercaDelFinal) mensajes.scrollTop = mensajes.scrollHeight;
    return true;
  }
  function limpiarPorIdentidad() {
    if (!viva) return;
    for (const accion of accionesCancelacion) { try { accion(); } catch { /* Sin datos de dependencias. */ } }
    recordar.checked = false; lecturaAutomatica = false; activarLectura.checked = false;
    borrarHistorial(); texto.value = ''; errorTexto(); ajustarTexto(); cerrar({ devolverFoco: abierta });
  }
  function limpiarSesionAgente() {
    if (!viva) return;
    lecturaAutomatica = false; activarLectura.checked = false;
    detenerVoz(); detenerLectura(); limpiarTemporales(); limpiarMemoria();
    mensajes.replaceChildren(); agregarMensaje('informacion', BIENVENIDA, { bienvenida: true });
    texto.value = ''; errorTexto(); ajustarTexto();
    enviando = false; envioActual = null; enviar.disabled = false; cancelarSolicitud.hidden = true;
    disponibilidad.textContent = 'Inicia sesión para utilizar el agente';
  }
  function notificarMemoria(accion) {
    for (const callback of accionesMemoria) {
      try { Promise.resolve(callback(accion)).catch(() => {}); } catch { /* No exponer errores del consumidor. */ }
    }
  }
  function actualizarGeometria() {
    if (!viva) return;
    const vista = ventana.visualViewport;
    const alto = vista?.height ?? ventana.innerHeight;
    const borde = alto + (vista?.offsetTop ?? 0);
    const nav = documento.querySelector('.home-bottom');
    const rect = nav?.getBoundingClientRect();
    const reserva = rect && ventana.getComputedStyle(nav).display !== 'none' && rect.bottom >= borde - 2 && rect.top < borde
      ? Math.min(rect.height, Math.max(0, borde - rect.top)) : 0;
    raiz.style.setProperty('--cl-agente-desplazamiento', `${Math.max(0, ventana.innerHeight - borde)}px`);
    raiz.style.setProperty('--cl-agente-nav', `${reserva}px`);
    raiz.style.setProperty('--cl-agente-alto', `${alto}px`);
  }
  function ajustarTexto() {
    texto.style.height = 'auto';
    texto.style.height = `${Math.min(88, Math.max(44, texto.scrollHeight))}px`;
  }
  function escuchar(destino, tipo, funcion) {
    destino.addEventListener(tipo, funcion); limpiezas.push(() => destino.removeEventListener(tipo, funcion));
  }
  const control = {
    raiz, abrir: abrirPanel, cerrar, borrarHistorial,
    finalizarSolicitud, presentarSalida,
    establecerDisponibilidad(mensaje) {
      if (viva && ['Conectando', 'Disponible', 'Procesando', 'Servicio no disponible',
        'Inicia sesión para utilizar el agente'].includes(mensaje)) {
        disponibilidad.textContent = mensaje;
        informar(mensaje);
      }
    },
    escucharEnvios(callback) {
      if (!viva || typeof callback !== 'function' || accionesEnvio.size) return () => {};
      accionesEnvio.add(callback);
      enviar.setAttribute('aria-label', 'Enviar mensaje al agente');
      etiqueta.textContent = 'Tu mensaje para el agente';
      mensajes.setAttribute('aria-label', 'Mensajes temporales del asistente');
      disponibilidad.textContent = 'Conectando';
      informar('Conectando con el agente…');
      return () => {
        accionesEnvio.delete(callback);
        if (!accionesEnvio.size) {
          enviar.setAttribute('aria-label', 'Enviar mensaje al asistente');
          etiqueta.textContent = 'Tu mensaje para el asistente';
          mensajes.setAttribute('aria-label', 'Conversación con el asistente');
          disponibilidad.textContent = LISTA;
          informar(LISTA);
        }
      };
    },
    escucharCancelacion(callback) {
      if (!viva || typeof callback !== 'function') return () => {};
      accionesCancelacion.add(callback); return () => accionesCancelacion.delete(callback);
    },
    // Interfaz de memoria para D1.2: copia efímera, sin callbacks de guardado automático.
    // El futuro adaptador debe clasificar contexto permitido; no persistir este texto libre.
    obtenerHistorial: () => historial.filter(item => item.confirmado).map(({ rol, texto }) => ({ rol, texto })),
    obtenerEstadoConversacion,
    restaurarEstadoConversacion,
    escucharCambiosConversacion(callback) {
      if (!viva || typeof callback !== 'function') return () => {};
      accionesEstadoConversacion.add(callback); return () => accionesEstadoConversacion.delete(callback);
    },
    presentarMemoria, limpiarMemoria, limpiarPorIdentidad, limpiarSesionAgente, descartarBorrador,
    prepararConsentimientoMemoria({ disponible = false, marcado = false } = {}) {
      consentimiento.hidden = false; recordar.checked = marcado; recordar.disabled = !disponible;
      recordar.setAttribute('aria-label', 'Recordar solo contexto permitido en este navegador');
      consentimientoTexto.textContent = disponible
        ? ' Recordar mi selección de búsqueda en esta pestaña durante la sesión'
        : ' Recordar contexto: pendiente de autorización y configuración';
    },
    escucharAccionesMemoria(callback) {
      if (!viva || typeof callback !== 'function') return () => {};
      accionesMemoria.add(callback); return () => accionesMemoria.delete(callback);
    },
    obtenerDiagnosticoVoz: () => ({
      apiDisponible: typeof Reconocimiento === 'function', botonHabilitado: viva && !micro.disabled,
      idiomaSolicitado: 'es-PE', intentos: diagnosticoVoz.intentos,
      eventos: diagnosticoVoz.eventos.map(item => ({ ...item })),
    }),
    desmontar() {
      if (!viva) return;
      const teniaFoco = raiz.contains(documento.activeElement);
      for (const accion of accionesCancelacion) { try { accion(); } catch { /* Sin datos de dependencias. */ } }
      notificarMemoria('desmontar'); accionesMemoria.clear(); accionesEstadoConversacion.clear(); accionesEnvio.clear(); accionesCancelacion.clear(); limpiarMemoria();
      cerrar({ devolverFoco: false }); viva = false;
      for (const limpiar of limpiezas) limpiar();
      limpiarTemporales(); diagnosticoVoz.eventos.length = 0; diagnosticoVoz.intentos = 0;
      envioActual = null; texto.value = ''; mensajes.replaceChildren(); raiz.remove();
      if (montajes.get(documento) === control) montajes.delete(documento);
      if (teniaFoco) documento.body.focus({ preventScroll: true });
    },
  };

  /* Eventos: únicamente UI local; sin Auth, fetch, storage ni eventos IA históricos. */
  escuchar(abrir, 'click', () => abierta ? cerrar() : abrirPanel());
  escuchar(cerrarBoton, 'click', () => cerrar());
  escuchar(raiz, 'keydown', evento => { if (evento.key === 'Escape' && abierta) { evento.preventDefault(); cerrar(); } });
  escuchar(formulario, 'submit', enviarTexto);
  escuchar(cancelarSolicitud, 'click', () => {
    for (const accion of accionesCancelacion) { try { accion(); } catch { /* Sin datos de dependencias. */ } }
    finalizarSolicitud('Solicitud cancelada. Puedes revisar y reenviar tu texto.');
  });
  escuchar(texto, 'keydown', evento => {
    if (evento.key === 'Enter' && !evento.shiftKey && !evento.isComposing) enviarTexto(evento);
  });
  escuchar(texto, 'input', () => {
    errorTexto(); ajustarTexto();
    if (enviando) return;
    if (reconocimiento) detenerVoz(true);
    else if (!locucion) informar(texto.value.trim()
      ? 'Escribiendo · revisa el mensaje antes de enviarlo'
      : disponibilidad.textContent);
  });
  escuchar(micro, 'click', iniciarVoz);
  escuchar(leer, 'click', () => locucion && locucionBoton === leer ? detenerLectura(true) : leerBienvenida());
  escuchar(activarLectura, 'change', () => {
    lecturaAutomatica = !!activarLectura.checked && !activarLectura.disabled;
    if (!lecturaAutomatica) detenerLectura();
  });
  escuchar(borrar, 'click', () => { borrarHistorial(); notificarMemoria('borrar'); });
  escuchar(recordar, 'change', () => notificarMemoria(recordar.checked ? 'consentir' : 'revocar'));
  escuchar(documento, 'visibilitychange', () => { if (documento.hidden) { detenerVoz(); detenerLectura(); } });
  escuchar(ventana, 'resize', actualizarGeometria);
  if (ventana.visualViewport) {
    escuchar(ventana.visualViewport, 'resize', actualizarGeometria);
    escuchar(ventana.visualViewport, 'scroll', actualizarGeometria);
  }
  if (typeof ventana.ResizeObserver === 'function') {
    const observer = new ventana.ResizeObserver(actualizarGeometria);
    const nav = documento.querySelector('.home-bottom'); if (nav) observer.observe(nav);
    limpiezas.push(() => observer.disconnect());
  }
  montajes.set(documento, control); actualizarGeometria(); return control;
}

export function desmontarAgente(documento = globalThis.document) { montajes.get(documento)?.desmontar(); }
