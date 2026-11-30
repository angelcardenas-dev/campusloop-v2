import { registrar, registrarDemostracion, iniciarSesion, obtenerEstadoAuth, obtenerUsuarioActual, solicitarRecuperacionContrasena, actualizarContrasena, escucharCambiosAuth, urlLoginConDestino } from './auth.js';
import { CONFIGURACION_PUBLICA } from './config-publica.js';
import { consultarUniversidades, consultarCampus, consultarDominiosUniversitarios, consultarDocumentosLegalesRegistro } from './directorios.js';
import { consultarMiPerfil, completarMiRegistro, actualizarMiPerfil } from './perfiles.js';

/* Elementos: IDs y tipos verificados contra login.html y registro.html */
const SELECTOR_BOTON = 'button[type="submit"].auth-submit';
const CAMPOS_LOGIN = Object.freeze([
  { id: 'correo', etiqueta: 'INPUT', tipo: 'email' },
  { id: 'contrasena', etiqueta: 'INPUT', tipo: 'password' },
]);
const CAMPOS_REGISTRO = Object.freeze([
  { id: 'nombre', etiqueta: 'INPUT', tipo: 'text' },
  { id: 'universidad', etiqueta: 'SELECT' },
  { id: 'campus', etiqueta: 'SELECT' },
  { id: 'correo', etiqueta: 'INPUT', tipo: 'email' },
  { id: 'contrasena', etiqueta: 'INPUT', tipo: 'password' },
  { id: 'confirmar-contrasena', etiqueta: 'INPUT', tipo: 'password' },
  { id: 'terminos', etiqueta: 'INPUT', tipo: 'checkbox' },
  { id: 'privacidad', etiqueta: 'INPUT', tipo: 'checkbox' },
]);
const CAMPOS_PENDIENTE_CONFIRMACION = Object.freeze(['contrasena', 'confirmar-contrasena']);
const CAMPOS_REGISTRO_DEMO = Object.freeze([
  { id: 'campus', etiqueta: 'SELECT' },
  { id: 'nombre', etiqueta: 'INPUT', tipo: 'text' },
  { id: 'universidad', etiqueta: 'SELECT' },
  { id: 'correo', etiqueta: 'INPUT', tipo: 'email' },
  { id: 'contrasena', etiqueta: 'INPUT', tipo: 'password' },
  { id: 'confirmar-contrasena', etiqueta: 'INPUT', tipo: 'password' },
]);

/* Datos */
const DESTINO = '/pages/marketplace/inicio.html'; // SPEC_TB4 §10.1: login → Inicio
// Reglas copiadas de auth.js (correoValido, contrasenaValida, registroValido): mantenerlas alineadas.
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NOMBRE_PROHIBIDO = /[\u0000-\u001f\u007f<>]/;
// Solo formato. No prueba que el ID pertenezca al catálogo: eso corresponde al catálogo de Bernabé y a RLS.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIEMPO_AVISO_MS = 10000;
const TONOS = Object.freeze({ info: 'alert', aviso: 'alert alert-warning', error: 'alert alert-error' });
const MENSAJES = Object.freeze({
  NOMBRE_VACIO: 'Ingresa tu nombre completo.',
  NOMBRE_LONGITUD: 'El nombre debe tener entre 2 y 100 caracteres.',
  NOMBRE_CARACTERES: 'El nombre no puede contener los caracteres < o > ni caracteres de control, como saltos de línea o tabulaciones.',
  UNIVERSIDAD_VACIA: 'Selecciona tu universidad.',
  UNIVERSIDAD_INVALIDA: 'Selecciona una universidad del catálogo.',
  CAMPUS_VACIO: 'Selecciona tu campus.',
  CAMPUS_INVALIDO: 'Selecciona un campus del catálogo.',
  CORREO_VACIO: 'Ingresa tu correo universitario.',
  CORREO_INVALIDO: 'Ingresa un correo válido.',
  CONTRASENA_VACIA: 'Ingresa tu contraseña.',
  CONTRASENA_CORTA: 'La contraseña debe tener al menos 8 caracteres.',
  CONTRASENA_LARGA: 'La contraseña no puede superar 128 caracteres.',
  CONTRASENA_ESPACIOS: 'La contraseña no puede contener solo espacios.',
  CONFIRMAR_VACIA: 'Confirma tu contraseña.',
  CONFIRMAR_DISTINTA: 'Las contraseñas no coinciden.',
  TERMINOS: 'Debes aceptar los Términos y Condiciones y la Política de Privacidad.',
  CATALOGO: 'No pudimos validar el directorio de universidades y campus. Reintenta la consulta.',
  CATALOGO_DOMINIOS: 'El directorio no incluye dominios universitarios verificados. No podemos validar el correo de esta universidad todavía.',
  DOMINIO_NO_ADMITIDO: 'El dominio de este correo no está habilitado para la universidad seleccionada.',
  DOCUMENTOS_CARGANDO: 'Consultando las versiones oficiales de los documentos…',
  DOCUMENTOS_NO_DISPONIBLES: 'El registro está temporalmente deshabilitado hasta que se publiquen los documentos oficiales vigentes.',
  DOCUMENTOS_ERROR: 'No pudimos consultar los documentos oficiales. Reintenta antes de continuar.',
  CATALOGO_ERROR: 'No se pudo cargar el directorio de universidades. Reintenta antes de registrarte.',
  SESION_INDETERMINADA: 'No pudimos comprobar si ya tienes una sesión iniciada. Revisa tu conexión y recarga la página.',
  SESION_DEMORA: 'La comprobación de tu sesión está tardando más de lo habitual.',
  PENDIENTE_CONFIRMACION: 'Si el correo puede registrarse, recibirás un enlace para confirmar tu cuenta. Revísalo antes de iniciar sesión. Después podrás completar tu perfil.',
  REGISTRO_PERFIL_PENDIENTE: 'Confirma tu correo y vuelve a iniciar sesión para guardar el perfil.',
  PERFIL_INCOMPLETO: 'Tu cuenta todavía no tiene un perfil completo. Completa los datos solicitados para continuar.',
  PERFIL_NO_GUARDADO: 'No pudimos confirmar que tu perfil se haya guardado. Inténtalo de nuevo.',
  PERFIL_GUARDADO: 'Tu perfil quedó guardado. Ya puedes continuar.',
  INESPERADO: 'No pudimos completar la operación. Inténtalo más tarde.',
});
const montajes = new WeakMap();
const UUID_RUTA = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export { urlLoginConDestino };

/* Funciones: validación y contrato, sin DOM (exportadas para pruebas offline) */
function errorCorreo(correo) {
  const limpio = correo.trim();
  if (!limpio) return MENSAJES.CORREO_VACIO;
  if (limpio.length > 254 || !CORREO.test(limpio)) return MENSAJES.CORREO_INVALIDO;
  return null;
}

// = auth.js contrasenaValida(contrasena, 1), usada por iniciarSesion().
function errorContrasenaLogin(contrasena) {
  if (!contrasena) return MENSAJES.CONTRASENA_VACIA;
  if (contrasena.length > 128) return MENSAJES.CONTRASENA_LARGA;
  if (!contrasena.trim()) return MENSAJES.CONTRASENA_ESPACIOS;
  return null;
}

// = auth.js contrasenaValida(contrasena, 8), usada por registroValido().
function errorContrasenaRegistro(contrasena) {
  if (!contrasena) return MENSAJES.CONTRASENA_VACIA;
  if (contrasena.length < 8) return MENSAJES.CONTRASENA_CORTA;
  if (contrasena.length > 128) return MENSAJES.CONTRASENA_LARGA;
  if (!contrasena.trim()) return MENSAJES.CONTRASENA_ESPACIOS;
  return null;
}

function sinNulos(errores) {
  return Object.fromEntries(Object.entries(errores).filter(([, mensaje]) => mensaje));
}

export function validarLogin(valores) {
  // Login acepta 1–128 caracteres: no imponer el mínimo de registro a cuentas existentes.
  return sinNulos({
    correo: errorCorreo(valores.correo),
    contrasena: errorContrasenaLogin(valores.contrasena),
  });
}

function documentosLegalesValidos(documentos = []) {
  return Array.isArray(documentos) && documentos.length === 2
    && new Set(documentos.map(item => item?.clave)).size === 2
    && ['TERMINOS_CONDICIONES', 'POLITICA_PRIVACIDAD'].every(clave => documentos.some(item =>
      item?.clave === clave && typeof item.version === 'string'
      && item.version.trim() === item.version && item.version.length >= 1 && item.version.length <= 40));
}

function validarConsentimientos(valores, documentos) {
  const disponibles = documentosLegalesValidos(documentos);
  return {
    terminos: !disponibles ? MENSAJES.DOCUMENTOS_NO_DISPONIBLES
      : valores.terminos === true ? null : 'Debes aceptar los Términos y Condiciones vigentes.',
    privacidad: !disponibles ? MENSAJES.DOCUMENTOS_NO_DISPONIBLES
      : valores.privacidad === true ? null : 'Debes aceptar la Política de Privacidad vigente.',
  };
}

export function validarRegistro(valores, { catalogoDisponible, universidades = [], campusPorId,
  dominiosPorUniversidad = new Map(), documentosLegales = [] } = {}) {
  const nombre = valores.nombre.trim();
  let universidad = null;
  if (!catalogoDisponible) universidad = MENSAJES.CATALOGO;
  else if (!valores.universidad) universidad = MENSAJES.UNIVERSIDAD_VACIA;
  else if (!UUID.test(valores.universidad)) universidad = MENSAJES.UNIVERSIDAD_INVALIDA;
  const universidadCatalogada = universidades.find(item => item.id === valores.universidad);
  if (!universidad && universidades.length && !universidadCatalogada) universidad = MENSAJES.UNIVERSIDAD_INVALIDA;
  let campus = null;
  if (!universidad) {
    if (!valores.campus) campus = MENSAJES.CAMPUS_VACIO;
    else if (!UUID.test(valores.campus)) campus = MENSAJES.CAMPUS_INVALIDO;
    else if (campusPorId && campusPorId.get(valores.campus)?.universidadId !== valores.universidad) campus = MENSAJES.CAMPUS_INVALIDO;
  }
  let confirmar = null;
  if (!valores['confirmar-contrasena']) confirmar = MENSAJES.CONFIRMAR_VACIA;
  else if (valores['confirmar-contrasena'] !== valores.contrasena) confirmar = MENSAJES.CONFIRMAR_DISTINTA;
  let dominio = null;
  const correoNormalizado = typeof valores.correo === 'string' ? valores.correo.trim().toLowerCase() : '';
  const dominioCorreo = correoNormalizado.includes('@') ? correoNormalizado.slice(correoNormalizado.lastIndexOf('@') + 1) : '';
  const dominiosAprobados = dominiosPorUniversidad.get(valores.universidad) ?? [];
  if (!dominio && correoNormalizado && errorCorreo(correoNormalizado) === null) {
    if (!dominiosAprobados.length) dominio = MENSAJES.CATALOGO_DOMINIOS;
    else if (!dominiosAprobados.some(item => item === dominioCorreo)) {
      dominio = MENSAJES.DOMINIO_NO_ADMITIDO;
    }
  }
  return sinNulos({
    nombre: !nombre ? MENSAJES.NOMBRE_VACIO
      : nombre.length < 2 || nombre.length > 100 ? MENSAJES.NOMBRE_LONGITUD
        : NOMBRE_PROHIBIDO.test(valores.nombre) ? MENSAJES.NOMBRE_CARACTERES : null,
    universidad,
    campus,
    correo: errorCorreo(valores.correo) || dominio,
    contrasena: errorContrasenaRegistro(valores.contrasena),
    'confirmar-contrasena': confirmar,
    ...validarConsentimientos(valores, documentosLegales),
  });
}

export function validarCompletarPerfil(valores, { catalogoDisponible, universidades = [], campusPorId,
  dominiosPorUniversidad = new Map(), correo, documentosLegales = [] } = {}) {
  const nombre = typeof valores.nombre === 'string' ? valores.nombre.trim() : '';
  let universidad = null;
  if (!catalogoDisponible) universidad = MENSAJES.CATALOGO;
  else if (!valores.universidad) universidad = MENSAJES.UNIVERSIDAD_VACIA;
  else if (!UUID.test(valores.universidad) || !universidades.some(item => item.id === valores.universidad)) {
    universidad = MENSAJES.UNIVERSIDAD_INVALIDA;
  }
  const correoNormalizado = typeof correo === 'string' ? correo.trim().toLowerCase() : '';
  const dominioCorreo = correoNormalizado.includes('@') ? correoNormalizado.slice(correoNormalizado.lastIndexOf('@') + 1) : '';
  const dominiosAprobados = dominiosPorUniversidad.get(valores.universidad) ?? [];
  if (!universidad && errorCorreo(correoNormalizado)) universidad = MENSAJES.DOMINIO_NO_ADMITIDO;
  else if (!universidad && (!dominiosAprobados.length || !dominiosAprobados.includes(dominioCorreo))) {
    universidad = dominiosAprobados.length ? MENSAJES.DOMINIO_NO_ADMITIDO : MENSAJES.CATALOGO_DOMINIOS;
  }
  let campus = null;
  if (!universidad) {
    const fila = campusPorId?.get(valores.campus);
    if (!valores.campus) campus = MENSAJES.CAMPUS_VACIO;
    else if (!UUID.test(valores.campus) || fila?.universidadId !== valores.universidad) campus = MENSAJES.CAMPUS_INVALIDO;
  }
  return sinNulos({
    nombre: !nombre ? MENSAJES.NOMBRE_VACIO
      : [...nombre].length < 2 || [...nombre].length > 100 ? MENSAJES.NOMBRE_LONGITUD
        : NOMBRE_PROHIBIDO.test(nombre) ? MENSAJES.NOMBRE_CARACTERES : null,
    universidad,
    campus,
    ...validarConsentimientos(valores, documentosLegales),
  });
}

export function clasificarSesion(resultado) {
  if (!resultado || typeof resultado !== 'object') return { tipo: 'INDETERMINADO' };
  if (resultado.ok === true) {
    if (resultado.datos?.estado === 'AUTENTICADO') return { tipo: 'AUTENTICADO' };
    if (resultado.datos?.estado === 'NO_AUTENTICADO') return { tipo: 'NO_AUTENTICADO' };
    return { tipo: 'INDETERMINADO' };
  }
  if (resultado.error?.codigo === 'CONFIGURACION' && typeof resultado.error.mensaje === 'string') {
    return { tipo: 'SIN_CONFIGURACION', mensaje: resultado.error.mensaje };
  }
  // NO_AUTORIZADO incluido: auth.js también lo usa para cualquier 401/403 y no garantiza ausencia de sesión.
  return { tipo: 'INDETERMINADO' };
}

export function datosRegistro(valores, documentosLegales = []) {
  // Contrato de registrar(); la contraseña se envía sin modificar.
  return {
    nombreVisible: valores.nombre.trim(),
    universidadId: valores.universidad,
    campusId: valores.campus,
    correo: valores.correo.trim(),
    contrasena: valores.contrasena,
    confirmarContrasena: valores['confirmar-contrasena'],
    documentosAceptados: documentosLegales.filter(documento =>
      (documento.clave === 'TERMINOS_CONDICIONES' && valores.terminos === true)
      || (documento.clave === 'POLITICA_PRIVACIDAD' && valores.privacidad === true))
      .map(({ clave, version }) => ({ clave, version })),
  };
}

export function datosPerfilPendiente(valores, documentosLegales = []) {
  return {
    nombreVisible: valores.nombre.trim(),
    campusId: valores.campus,
    documentosAceptados: documentosLegales.filter(documento =>
      (documento.clave === 'TERMINOS_CONDICIONES' && valores.terminos === true)
      || (documento.clave === 'POLITICA_PRIVACIDAD' && valores.privacidad === true))
      .map(({ clave, version }) => ({ clave, version })),
  };
}

/* Funciones: DOM */
function buscarElementos(form, definiciones, idMensaje) {
  const documento = form.ownerDocument;
  const dentro = id => {
    const elemento = documento.getElementById(id);
    return elemento && form.contains(elemento) ? elemento : null;
  };
  const botones = form.querySelectorAll(SELECTOR_BOTON);
  const region = dentro(idMensaje);
  if (botones.length !== 1 || region?.tagName !== 'DIV') return null;
  const campos = [];
  for (const definicion of definiciones) {
    const control = dentro(definicion.id);
    const error = dentro(`${definicion.id}-error`);
    if (control?.tagName !== definicion.etiqueta || (definicion.tipo && control.type !== definicion.tipo)
      || error?.tagName !== 'P') return null;
    campos.push({ id: definicion.id, control, error });
  }
  return { boton: botones[0], region, campos, porId: Object.fromEntries(campos.map(campo => [campo.id, campo])) };
}

function leerValores(campos) {
  return Object.fromEntries(campos.map(({ id, control }) => [id, control.type === 'checkbox' ? control.checked : control.value]));
}

function catalogoDisponible(select) {
  return Array.from(select.options).some(opcion => !opcion.disabled && opcion.value !== '');
}

function mostrarErrorCampo({ control, error }, texto) {
  error.textContent = texto;
  error.hidden = false;
  control.setAttribute('aria-invalid', 'true');
}

function limpiarErrorCampo({ control, error }) {
  // aria-describedby lee también el texto oculto: vaciarlo además de ocultarlo.
  error.textContent = '';
  error.hidden = true;
  control.removeAttribute('aria-invalid');
}

function enfocarPrimerInvalido(campos, errores) {
  campos.find(campo => errores[campo.id] && !campo.control.disabled)?.control.focus();
}

function vaciarContrasenas(porId) {
  for (const id of CAMPOS_PENDIENTE_CONFIRMACION) {
    const campo = porId[id];
    if (campo?.control.type !== 'password') continue;
    campo.control.value = '';
    limpiarErrorCampo(campo);
  }
}

function crearRegion(region) {
  const ventana = region.ownerDocument.defaultView;
  const enSiguienteCuadro = ventana?.requestAnimationFrame?.bind(ventana) ?? (funcion => setTimeout(funcion, 0));
  let turno = 0;
  let origen = null; // 'sesion' | 'envio' | null
  const ocultar = () => {
    turno += 1;
    origen = null;
    region.textContent = '';
    // .alert declara display: flex y anula hidden: retirar la clase al ocultar.
    region.removeAttribute('class');
    region.hidden = true;
  };
  const mostrar = (texto, tono, de) => {
    turno += 1;
    const actual = turno;
    origen = de;
    region.textContent = '';
    region.className = TONOS[tono];
    region.hidden = false;
    // Escribir tras mostrar la región para que el lector de pantalla lo anuncie.
    enSiguienteCuadro(() => { if (actual === turno) region.textContent = texto; });
  };
  return {
    mostrar,
    mostrarDeSesion(texto, tono) {
      // Un mensaje de envío visible tiene prioridad sobre los de sesión.
      if (origen === 'envio') return false;
      mostrar(texto, tono, 'sesion');
      return true;
    },
    ocultar,
    ocultarSi(de) { if (origen === de) ocultar(); },
  };
}

function crearEstado(boton, form) {
  const estado = {
    inicializado: false, comprobado: false, enviando: false, redirigiendo: false, finalizado: false, desmontado: false,
    bloqueado: false,
    turnoSesion: 0,
    // Un temporizador por comprobación: cada una limpia el suyo y desmontar() cancela los pendientes.
    avisosSesion: new Set(),
    // Único punto que escribe disabled: ningún finally habilita el botón directamente.
    actualizar() {
      boton.disabled = !(estado.inicializado && estado.comprobado && !estado.enviando && !estado.bloqueado
        && !estado.redirigiendo && !estado.finalizado && !estado.desmontado);
      if (estado.enviando && !estado.desmontado) form.setAttribute('aria-busy', 'true');
      else form.removeAttribute('aria-busy');
    },
  };
  return estado;
}

/* Funciones: redirección */
function redirigir(ctx) {
  if (ctx.estado.desmontado) return;
  ctx.estado.redirigiendo = true;
  ctx.estado.actualizar();
  try {
    ctx.navegar(destinoDespuesDeLogin(ctx.form.ownerDocument.defaultView.location));
  } catch {
    ctx.estado.redirigiendo = false;
    ctx.estado.comprobado = true;
    ctx.estado.actualizar();
    console.error('[acceso] Falló la navegación tras autenticar.');
    ctx.region.mostrar(MENSAJES.INESPERADO, 'error', 'envio');
  }
}

function destinoDespuesDeLogin(ubicacion) {
  const ruta = new URLSearchParams(ubicacion.search).get('returnTo');
  if (!ruta) return DESTINO;
  try {
    const destino = new URL(ruta, ubicacion.origin);
    if (destino.origin !== ubicacion.origin || destino.hash || destino.username || destino.password) return DESTINO;
    const parametrosPermitidos = new Map([
      ['/pages/marketplace/detalle.html', new Set(['id'])],
      ['/pages/vendedor/perfil-vendedor.html', new Set(['id'])],
      ['/pages/reservas/reservas.html', new Set(['conversacionId', 'reservaId'])],
    ]);
    const parametros = parametrosPermitidos.get(destino.pathname);
    const paginasSinParametros = new Set([
      '/pages/marketplace/inicio.html', '/pages/marketplace/explorar.html',
      '/pages/marketplace/publicar.html', '/pages/marketplace/mis-publicaciones.html',
      '/pages/cuenta/cuenta.html', '/pages/vendedor/activar-vendedor.html',
    ]);
    if (parametros) {
      const valores = [...destino.searchParams.entries()];
      if (valores.length !== 1 || !parametros.has(valores[0][0]) || !UUID_RUTA.test(valores[0][1])) return DESTINO;
    } else if (!paginasSinParametros.has(destino.pathname) || destino.search) return DESTINO;
    return destino.pathname + destino.search;
  } catch { return DESTINO; }
}

/* Funciones: comprobación de sesión */
async function comprobarSesion(ctx) {
  const { estado, region } = ctx;
  if (estado.redirigiendo || estado.desmontado) return;
  estado.turnoSesion += 1;
  const turno = estado.turnoSesion;
  const vigente = () => turno === estado.turnoSesion && !estado.redirigiendo && !estado.desmontado;
  estado.comprobado = false;
  estado.actualizar();
  const aviso = setTimeout(() => {
    estado.avisosSesion.delete(aviso);
    if (vigente()) region.mostrarDeSesion(MENSAJES.SESION_DEMORA, 'info');
  }, TIEMPO_AVISO_MS);
  estado.avisosSesion.add(aviso);
  let clasificacion;
  try {
    clasificacion = clasificarSesion(await ctx.servicios.obtenerEstadoAuth());
  } catch {
    clasificacion = { tipo: 'INDETERMINADO' };
  } finally {
    clearTimeout(aviso);
    estado.avisosSesion.delete(aviso);
  }
  // Una comprobación antigua o desmontada no escribe nada.
  if (!vigente()) return;

  if (clasificacion.tipo === 'AUTENTICADO') {
    if (ctx.mantenerEnPagina?.()) {
      estado.comprobado = true;
      estado.actualizar();
      return;
    }
    if (typeof ctx.alAutenticado === 'function') {
      let accion = 'ERROR';
      try { accion = await ctx.alAutenticado(ctx); } catch { /* El callback informa su estado controlado. */ }
      if (!vigente()) return;
      if (accion === 'REDIRIGIDO') return;
      if (accion === 'MANTENER' || accion === 'ERROR') {
        estado.comprobado = true;
        estado.actualizar();
        return;
      }
    }
    redirigir(ctx);
    return;
  }
  if (clasificacion.tipo === 'INDETERMINADO') {
    // comprobado sigue false: el botón permanece deshabilitado.
    region.mostrarDeSesion(MENSAJES.SESION_INDETERMINADA, 'aviso');
    return;
  }
  const avisos = [...(clasificacion.tipo === 'SIN_CONFIGURACION' ? [clasificacion.mensaje] : []), ...ctx.avisosAlCargar()];
  if (avisos.length) region.mostrarDeSesion(avisos.join(' '), 'aviso');
  else region.ocultarSi('sesion');
  estado.comprobado = true;
  estado.actualizar();
}

/* Funciones: procesamiento del envío */
async function procesarEnvio(ctx) {
  const { estado, region, campos, boton } = ctx;
  if (!estado.inicializado || !estado.comprobado || estado.enviando || estado.redirigiendo || estado.finalizado) return;
  region.ocultar();
  campos.forEach(limpiarErrorCampo);
  const valores = leerValores(campos);
  const errores = ctx.validar(valores);
  if (Object.keys(errores).length) {
    for (const campo of campos) if (errores[campo.id]) mostrarErrorCampo(campo, errores[campo.id]);
    enfocarPrimerInvalido(campos, errores);
    return;
  }
  const teniaFoco = boton.ownerDocument.activeElement === boton;
  estado.enviando = true;
  estado.actualizar();
  try {
    const resultado = await ctx.enviar(valores);
    // Tras desmontar no se interpreta: ni mensajes ni redirección.
    if (!estado.desmontado) ctx.interpretar(resultado, ctx);
  } catch {
    // Se conservan los datos del formulario.
    if (!estado.desmontado) region.mostrar(MENSAJES.INESPERADO, 'error', 'envio');
  } finally {
    estado.enviando = false;
    // Un montaje desmontado no vuelve a escribir en el botón: podría pertenecer ya a otro montaje.
    if (!estado.desmontado) {
      estado.actualizar();
      if (teniaFoco && !boton.disabled) boton.focus();
    }
  }
}

function mostrarErrorServicio(ctx, resultado, tono = 'error') {
  if (resultado?.ok === false && typeof resultado.error?.mensaje === 'string') {
    ctx.region.mostrar(resultado.error.mensaje, tono, 'envio');
  } else {
    ctx.region.mostrar(MENSAJES.INESPERADO, 'error', 'envio');
  }
}

/* Funciones: montaje */
function montarFormulario(form, definiciones, idMensaje, crearConfig) {
  if (!form || montajes.has(form)) return null;
  const elementos = buscarElementos(form, definiciones, idMensaje);
  if (!elementos) return null; // El botón conserva el disabled del HTML.
  const ctx = { ...elementos, form, estado: crearEstado(elementos.boton, form), region: crearRegion(elementos.region), limpiezas: [] };
  Object.assign(ctx, crearConfig(elementos, ctx));
  const alEnviar = evento => {
    evento.preventDefault();
    void procesarEnvio(ctx);
  };
  const alEditar = evento => {
    const campo = ctx.campos.find(({ control }) => control === evento.target);
    if (campo) limpiarErrorCampo(campo);
  };
  const montaje = {
    comprobar: () => comprobarSesion(ctx),
    desmontar() {
      if (ctx.estado.desmontado) return;
      ctx.estado.desmontado = true;
      ctx.estado.turnoSesion += 1; // Invalida comprobaciones en curso.
      for (const aviso of ctx.estado.avisosSesion) clearTimeout(aviso);
      ctx.estado.avisosSesion.clear();
      form.removeEventListener('submit', alEnviar);
      form.removeEventListener('input', alEditar);
      form.removeEventListener('change', alEditar);
      for (const limpiar of ctx.limpiezas) { try { limpiar(); } catch { /* La limpieza restante continúa. */ } }
      ctx.limpiezas.length = 0;
      ctx.estado.inicializado = false;
      ctx.region.ocultar(); // También cancela escrituras pendientes de la región.
      ctx.estado.actualizar();
      if (montajes.get(form) === montaje) montajes.delete(form);
    },
  };
  try {
    form.addEventListener('submit', alEnviar);
    form.addEventListener('input', alEditar);
    form.addEventListener('change', alEditar);
    montajes.set(form, montaje);
    ctx.estado.inicializado = true; // El botón sigue deshabilitado hasta comprobar la sesión.
  } catch {
    montaje.desmontar();
    return null;
  }
  void montaje.comprobar();
  return montaje;
}

async function resolverPerfilParaAcceso(servicios) {
  if (CONFIGURACION_PUBLICA.demoAcademica === true) return { tipo: 'COMPLETO' };
  const perfil = await servicios.consultarMiPerfil();
  if (!perfil?.ok) return { tipo: 'ERROR', resultado: perfil };
  if (perfil.datos?.completo === true) return { tipo: 'COMPLETO' };
  const completado = await servicios.completarMiRegistro();
  if (completado?.ok === true && completado.datos?.completo === true) {
    const verificado = await servicios.consultarMiPerfil();
    if (verificado?.ok === true && verificado.datos?.completo === true) return { tipo: 'COMPLETO' };
    return { tipo: 'ERROR', resultado: verificado };
  }
  if (completado?.error?.codigo === 'REGISTRO_PENDIENTE') return { tipo: 'DATOS_PENDIENTES' };
  return { tipo: 'ERROR', resultado: completado };
}

function irACompletarPerfil(ctx) {
  const ubicacion = ctx.form.ownerDocument.defaultView.location;
  const returnTo = destinoDespuesDeLogin(ubicacion);
  const query = new URLSearchParams({ completar: '1', returnTo });
  ctx.navegar(`/pages/auth/registro.html?${query.toString()}`);
}

async function autorizarAccesoCompleto(ctx) {
  const perfil = await resolverPerfilParaAcceso(ctx.servicios);
  if (perfil.tipo === 'COMPLETO') {
    redirigir(ctx);
    return 'REDIRIGIDO';
  }
  if (perfil.tipo === 'DATOS_PENDIENTES') {
    irACompletarPerfil(ctx);
    return 'REDIRIGIDO';
  }
  mostrarErrorServicio(ctx, perfil.resultado || null);
  return 'ERROR';
}

export function montarLogin({
  form,
  servicios = { iniciarSesion, obtenerEstadoAuth, solicitarRecuperacionContrasena, actualizarContrasena,
    escucharCambiosAuth, consultarMiPerfil, completarMiRegistro },
  navegar = url => form.ownerDocument.defaultView.location.replace(url),
} = {}) {
  const montaje = montarFormulario(form, CAMPOS_LOGIN, 'login-mensaje', () => ({
    servicios,
    navegar,
    mantenerEnPagina: () => {
      const ubicacion = form.ownerDocument.defaultView.location;
      const query = new URLSearchParams(ubicacion.search);
      const fragmento = new URLSearchParams((ubicacion.hash || '').replace(/^#/, ''));
      return query.has('code') || fragmento.get('type') === 'recovery';
    },
    alAutenticado: ctx => autorizarAccesoCompleto(ctx),
    avisosAlCargar: () => [],
    validar: validarLogin,
    enviar: async valores => {
      const autenticacion = await servicios.iniciarSesion(valores.correo.trim(), valores.contrasena, {
        recordarme: form.ownerDocument.getElementById('recordarme')?.checked === true,
      });
      if (autenticacion?.ok !== true || autenticacion.datos?.estado !== 'AUTENTICADO') return autenticacion;
      const perfil = await resolverPerfilParaAcceso(servicios);
      if (perfil.tipo === 'COMPLETO') return autenticacion;
      if (perfil.tipo === 'DATOS_PENDIENTES') return { ok: true, datos: { estado: 'PERFIL_PENDIENTE' }, error: null };
      return perfil.resultado?.ok === false ? perfil.resultado
        : { ok: false, datos: null, error: { codigo: 'SERVIDOR', mensaje: MENSAJES.PERFIL_NO_GUARDADO } };
    },
    interpretar(resultado, ctx) {
      if (resultado?.ok === true && resultado.datos?.estado === 'AUTENTICADO') {
        redirigir(ctx);
        return;
      }
      if (resultado?.ok === true && resultado.datos?.estado === 'PERFIL_PENDIENTE') {
        irACompletarPerfil(ctx);
        return;
      }
      mostrarErrorServicio(ctx, resultado, resultado?.error?.codigo === 'CORREO_PENDIENTE' ? 'aviso' : 'error');
    },
  }));
  if (montaje) montarRecuperacion(form.ownerDocument, servicios, () => {});
  return montaje;
}

export function montarRegistro({
  form,
  servicios = { registrar, obtenerEstadoAuth, consultarUniversidades, consultarCampus,
    consultarDominiosUniversitarios, consultarDocumentosLegalesRegistro, consultarMiPerfil, completarMiRegistro,
    obtenerUsuarioActual },
  navegar = url => form.ownerDocument.defaultView.location.replace(url),
} = {}) {
  return montarFormulario(form, CAMPOS_REGISTRO, 'registro-mensaje', ({ porId }, ctx) => {
    const universidad = porId.universidad.control;
    const campus = porId.campus.control;
    const documento = form.ownerDocument;
    const estadoCatalogo = documento.getElementById('registro-catalogo-status');
    const reintentarCatalogo = documento.getElementById('registro-catalogo-reintentar');
    const estadoDocumentos = documento.getElementById('registro-documentos-status');
    const grupoCredenciales = documento.getElementById('registro-credenciales');
    const titulo = documento.getElementById('registro-title');
    const boton = form.querySelector(SELECTOR_BOTON);
    let universidades = [];
    let dominiosPorUniversidad = new Map();
    let documentosLegales = [];
    let correoAutenticado = null;
    let identidadRegistro = null;
    let catalogoListo = false;
    let documentosListos = false;
    let errorCatalogo = false;
    let errorDocumentos = false;
    const ubicacion = documento.defaultView.location;
    const completarSolicitado = new URLSearchParams(ubicacion.search).get('completar') === '1';
    let modoCompletar = false;
    const campusPorId = new Map();
    const limpiezas = [];
    let turnoCatalogo = 0;
    ctx.estado.bloqueado = true;
    ctx.estado.actualizar();
    const actualizarBloqueo = () => {
      ctx.estado.bloqueado = !(catalogoListo && documentosListos);
      ctx.estado.actualizar();
    };
    const actualizarReintento = () => {
      if (reintentarCatalogo) reintentarCatalogo.hidden = !(errorCatalogo || errorDocumentos);
    };
    const rellenar = (select, filas, textoInicial, etiqueta) => {
      const opciones = [new Option(textoInicial, '', true, true)];
      opciones[0].disabled = true;
      for (const fila of filas) {
        const opcion = new Option(etiqueta(fila), fila.id, false, false);
        opciones.push(opcion);
      }
      select.replaceChildren(...opciones);
    };
    async function cargarUniversidades() {
      const turno = ++turnoCatalogo;
      catalogoListo = false;
      errorCatalogo = false;
      actualizarReintento();
      actualizarBloqueo();
      universidad.disabled = true; campus.disabled = true;
      rellenar(universidad, [], 'Cargando universidades…', () => '');
      rellenar(campus, [], 'Primero selecciona una universidad', () => '');
      if (estadoCatalogo) estadoCatalogo.textContent = 'Cargando universidades autorizadas…';
      try {
        const [resultado, dominios] = await Promise.all([
          servicios.consultarUniversidades(), servicios.consultarDominiosUniversitarios(),
        ]);
        if (turno !== turnoCatalogo) return;
        if (!resultado?.ok || !Array.isArray(resultado.datos) || !resultado.datos.length) throw new Error('DIRECTORIO');
        if (!dominios?.ok || !Array.isArray(dominios.datos)) throw new Error('DOMINIOS');
        universidades = resultado.datos;
        dominiosPorUniversidad = new Map();
        for (const fila of dominios.datos) {
          const existentes = dominiosPorUniversidad.get(fila.universidadId) ?? [];
          existentes.push(fila.dominio);
          dominiosPorUniversidad.set(fila.universidadId, existentes);
        }
        catalogoListo = true;
        errorCatalogo = false;
        rellenar(universidad, universidades, 'Selecciona tu universidad', item => item.sigla ? `${item.nombre} (${item.sigla})` : item.nombre);
        universidad.disabled = false;
        if (estadoCatalogo) estadoCatalogo.textContent = 'Universidades y dominios verificados cargados. Selecciona tu universidad.';
        actualizarReintento();
        actualizarBloqueo();
      } catch {
        if (turno !== turnoCatalogo) return;
        universidades = [];
        dominiosPorUniversidad.clear();
        catalogoListo = false;
        errorCatalogo = true;
        if (estadoCatalogo) estadoCatalogo.textContent = MENSAJES.CATALOGO_ERROR;
        actualizarReintento();
        actualizarBloqueo();
      }
    }
    async function cargarDocumentosLegales() {
      errorDocumentos = false;
      actualizarReintento();
      const estado = { terminos: porId.terminos, privacidad: porId.privacidad };
      const enlaces = {
        terminos: documento.getElementById('registro-enlace-terminos'),
        privacidad: documento.getElementById('registro-enlace-privacidad'),
      };
      for (const campo of Object.values(estado)) campo.control.disabled = true;
      if (estadoDocumentos) estadoDocumentos.textContent = MENSAJES.DOCUMENTOS_CARGANDO;
      try {
        const resultado = await servicios.consultarDocumentosLegalesRegistro();
        if (!resultado?.ok || !documentosLegalesValidos(resultado.datos)) {
          documentosLegales = [];
          documentosListos = false;
          errorDocumentos = resultado?.ok !== true;
          if (estadoDocumentos) estadoDocumentos.textContent = resultado?.ok
            ? MENSAJES.DOCUMENTOS_NO_DISPONIBLES : MENSAJES.DOCUMENTOS_ERROR;
          return;
        }
        documentosLegales = resultado.datos;
        errorDocumentos = false;
        for (const [clave, inputId] of [['TERMINOS_CONDICIONES', 'terminos'], ['POLITICA_PRIVACIDAD', 'privacidad']]) {
          const doc = documentosLegales.find(item => item.clave === clave);
          const enlace = enlaces[inputId];
          if (!doc || !enlace) throw new Error('DOCUMENTO_INVALIDO');
          enlace.href = doc.url;
          enlace.textContent = `${clave === 'TERMINOS_CONDICIONES' ? 'Términos y Condiciones' : 'Política de Privacidad'} · versión ${doc.version}`;
          enlace.target = '_blank';
          enlace.rel = 'noopener noreferrer';
          enlace.hidden = false;
          estado[inputId].control.disabled = false;
        }
        documentosListos = true;
        if (estadoDocumentos) estadoDocumentos.textContent = 'Lee cada documento y acepta ambos para continuar.';
      } catch {
        documentosLegales = [];
        documentosListos = false;
        errorDocumentos = true;
        if (estadoDocumentos) estadoDocumentos.textContent = MENSAJES.DOCUMENTOS_ERROR;
      } finally { actualizarReintento(); actualizarBloqueo(); }
    }
    async function cargarCampus() {
      const seleccion = universidad.value;
      const item = universidades.find(fila => fila.id === seleccion);
      const turno = ++turnoCatalogo;
      campusPorId.clear();
      campus.disabled = true;
      rellenar(campus, [], item ? 'Cargando campus…' : 'Primero selecciona una universidad', () => '');
      if (!item) return;
      if (estadoCatalogo) estadoCatalogo.textContent = dominiosPorUniversidad.has(item.id)
        ? `Cargando campus de ${item.nombre}…`
        : `${item.nombre} todavía no tiene un dominio universitario verificado habilitado.`;
      try {
        const resultado = await servicios.consultarCampus(item.id);
        if (turno !== turnoCatalogo || universidad.value !== item.id) return;
        if (!resultado?.ok || !Array.isArray(resultado.datos)) throw new Error('DIRECTORIO');
        const filas = resultado.datos.filter(fila => fila.universidadId === item.id);
        for (const fila of filas) campusPorId.set(fila.id, fila);
        rellenar(campus, filas, filas.length ? 'Selecciona tu campus' : 'No hay campus disponibles', fila =>
          [fila.nombre, fila.distrito, fila.ciudad].filter(Boolean).join(' · '));
        campus.disabled = filas.length === 0;
        if (estadoCatalogo) estadoCatalogo.textContent = filas.length
          ? `Campus cargados para ${item.nombre}.` : `No hay campus activos disponibles para ${item.nombre}.`;
      } catch {
        if (turno !== turnoCatalogo) return;
        campusPorId.clear();
        if (estadoCatalogo) estadoCatalogo.textContent = 'No se pudieron cargar los campus. Cambia de universidad o recarga para reintentar.';
      }
    }
    const cambioUniversidad = () => { campus.value = ''; void cargarCampus(); };
    const reintento = () => { void cargarUniversidades(); void cargarDocumentosLegales(); };
    universidad.addEventListener('change', cambioUniversidad);
    reintentarCatalogo?.addEventListener('click', reintento);
    limpiezas.push(() => universidad.removeEventListener('change', cambioUniversidad));
    if (reintentarCatalogo) limpiezas.push(() => reintentarCatalogo.removeEventListener('click', reintento));
    void cargarUniversidades();
    void cargarDocumentosLegales();
    function mostrarModoCompletar() {
      modoCompletar = true;
      if (grupoCredenciales) grupoCredenciales.hidden = true;
      if (titulo) titulo.textContent = 'Completa tu perfil';
      if (boton) boton.textContent = 'Guardar perfil';
      if (estadoCatalogo) estadoCatalogo.textContent = 'Selecciona la universidad y el campus vinculados a tu correo confirmado.';
      if (estadoDocumentos) estadoDocumentos.textContent = documentosListos
        ? 'Lee y acepta ambos documentos vigentes para completar tu perfil.' : estadoDocumentos.textContent;
    }
    return {
      servicios,
      navegar,
      avisosAlCargar: () => [],
      alAutenticado: async contexto => {
        if (completarSolicitado) {
          const identidad = await servicios.obtenerUsuarioActual({ verificarSesionMemoria: true });
          if (identidad?.ok !== true || typeof identidad.datos?.correo !== 'string'
            || !UUID.test(identidad.datos?.id ?? '') || !UUID.test(identidad.datos?.sesionId ?? '')) {
            contexto.estado.bloqueado = true;
            contexto.estado.actualizar();
            mostrarErrorServicio(contexto, identidad);
            return 'ERROR';
          }
          correoAutenticado = identidad.datos.correo;
          identidadRegistro = { actorEsperado: identidad.datos.id, sesionEsperada: identidad.datos.sesionId };
          const perfil = await servicios.consultarMiPerfil();
          if (!perfil?.ok) {
            contexto.estado.bloqueado = true;
            contexto.estado.actualizar();
            mostrarErrorServicio(contexto, perfil);
            return 'ERROR';
          }
          if (perfil.datos?.completo === true) { redirigir(contexto); return 'REDIRIGIDO'; }
          mostrarModoCompletar();
          return 'MANTENER';
        }
        const perfil = await resolverPerfilParaAcceso(servicios);
        if (perfil.tipo === 'COMPLETO') { redirigir(contexto); return 'REDIRIGIDO'; }
        if (perfil.tipo === 'DATOS_PENDIENTES') { irACompletarPerfil(contexto); return 'REDIRIGIDO'; }
        contexto.estado.bloqueado = true;
        contexto.estado.actualizar();
        mostrarErrorServicio(contexto, perfil.resultado);
        return 'ERROR';
      },
      validar: valores => modoCompletar ? validarCompletarPerfil(valores, {
        catalogoDisponible: catalogoListo, universidades, campusPorId, dominiosPorUniversidad,
        correo: correoAutenticado, documentosLegales,
      }) : validarRegistro(valores, {
        catalogoDisponible: catalogoListo, universidades, campusPorId, dominiosPorUniversidad, documentosLegales,
      }),
      enviar: async valores => {
        if (modoCompletar) {
          const guardado = await servicios.completarMiRegistro(
            datosPerfilPendiente(valores, documentosLegales), identidadRegistro,
          );
          if (!guardado?.ok || guardado.datos?.completo !== true) return guardado;
          const verificado = await servicios.consultarMiPerfil();
          return verificado?.ok === true && verificado.datos?.completo === true
            ? { ok: true, datos: { estado: 'PERFIL_COMPLETADO' }, error: null }
            : { ok: false, datos: null, error: { codigo: 'SERVIDOR', mensaje: MENSAJES.PERFIL_NO_GUARDADO } };
        }
        const registro = await servicios.registrar(datosRegistro(valores, documentosLegales));
        if (registro?.ok !== true || registro.datos?.estado !== 'AUTENTICADO') return registro;
        const perfil = await resolverPerfilParaAcceso(servicios);
        if (perfil.tipo === 'COMPLETO') return { ok: true, datos: { estado: 'PERFIL_COMPLETADO' }, error: null };
        if (perfil.tipo === 'DATOS_PENDIENTES') return { ok: true, datos: { estado: 'PERFIL_PENDIENTE' }, error: null };
        return perfil.resultado;
      },
      limpiezas,
      interpretar(resultado, ctx) {
        if (resultado?.ok === true && resultado.datos?.estado === 'PERFIL_COMPLETADO') {
          vaciarContrasenas(porId);
          ctx.estado.finalizado = true;
          ctx.estado.actualizar();
          ctx.region.mostrar(MENSAJES.PERFIL_GUARDADO, 'info', 'envio');
          redirigir(ctx);
          return;
        }
        if (resultado?.ok === true && resultado.datos?.estado === 'PERFIL_PENDIENTE') {
          irACompletarPerfil(ctx);
          return;
        }
        if (resultado?.ok === true && resultado.datos?.estado === 'PENDIENTE_CONFIRMACION') {
          // No conservar contraseñas para reintentar; evita otro signUp que consuma la cuota de correo.
          vaciarContrasenas(porId);
          ctx.estado.finalizado = true;
          ctx.estado.actualizar();
          ctx.region.mostrar(MENSAJES.PENDIENTE_CONFIRMACION, 'info', 'envio');
          return;
        }
        mostrarErrorServicio(ctx, resultado);
      },
    };
  });
}

function montarRegistroDemostracion({
  form,
  servicios = { registrarDemostracion, obtenerEstadoAuth, consultarUniversidades, consultarDominiosUniversitarios,
    consultarCampus, consultarMiPerfil, actualizarMiPerfil, obtenerUsuarioActual },
  navegar = url => form.ownerDocument.defaultView.location.replace(url),
} = {}) {
  const documento = form.ownerDocument;
  const universidad = documento.getElementById('universidad');
  const campus = documento.getElementById('campus');
  if (universidad) { universidad.required = true; universidad.closest('.auth-field').hidden = false; }
  if (campus) { campus.required = true; campus.closest('.auth-field').hidden = false; }
  for (const id of ['terminos', 'privacidad']) {
    const campo = documento.getElementById(id);
    if (campo) { campo.required = false; campo.closest('.auth-terms').hidden = true; }
  }
  for (const id of ['registro-documentos-status']) {
    const region = documento.getElementById(id);
    if (region) region.hidden = true;
  }
  const encabezado = documento.querySelector('.auth-heading p');
  if (encabezado) encabezado.textContent = 'Regístrate con el correo de una universidad habilitada en CampusLoop.';
  const correo = documento.getElementById('correo');
  if (correo) correo.placeholder = 'nombre@tu-universidad.edu';
  return montarFormulario(form, CAMPOS_REGISTRO_DEMO, 'registro-mensaje', ({ porId }, ctx) => {
    const estadoCatalogo = documento.getElementById('registro-catalogo-status');
    const reintentar = documento.getElementById('registro-catalogo-reintentar');
    let campusDisponibles = [];
    let universidades = [];
    let dominiosPorUniversidad = new Map();
    let catalogoListo = false;
    let turnoCatalogo = 0;
    const rellenarUniversidades = filas => {
      const opciones = [new Option('Selecciona tu universidad', '', true, true)];
      opciones[0].disabled = true;
      for (const fila of filas) opciones.push(new Option(
        fila.sigla ? fila.nombre + ' (' + fila.sigla + ')' : fila.nombre, fila.id));
      universidad.replaceChildren(...opciones);
    };
    const bloquear = valor => { ctx.estado.bloqueado = valor; ctx.estado.actualizar(); };
    async function cargarCatalogo() {
      const turno = ++turnoCatalogo;
      catalogoListo = false;
      dominiosPorUniversidad.clear();
      bloquear(true);
      universidad.disabled = true;
      rellenarUniversidades([]);
      if (estadoCatalogo) { estadoCatalogo.hidden = false; estadoCatalogo.textContent = 'Cargando universidades desde Supabase…'; }
      if (reintentar) reintentar.hidden = true;
      try {
        const resultado = await servicios.consultarUniversidades();
        if (turno !== turnoCatalogo) return;
        if (!resultado?.ok || resultado.error !== null || !Array.isArray(resultado.datos) || !resultado.datos.length) {
          throw new Error('DIRECTORIO');
        }
        universidades = resultado.datos.filter(fila => fila && typeof fila.id === 'string'
          && UUID.test(fila.id) && typeof fila.nombre === 'string' && typeof fila.sigla === 'string');
        if (!universidades.length) throw new Error('DIRECTORIO');
        catalogoListo = true;
        universidad.disabled = false;
        rellenarUniversidades(universidades);
        if (estadoCatalogo) estadoCatalogo.textContent = 'Selecciona la universidad asociada a tu correo institucional.';
      } catch {
        if (turno !== turnoCatalogo) return;
        universidades = [];
        catalogoListo = false;
        universidad.disabled = true;
        if (estadoCatalogo) estadoCatalogo.textContent = 'No se pudo consultar el catálogo universitario. Reintenta antes de registrarte.';
        if (reintentar) reintentar.hidden = false;
      } finally {
        if (turno === turnoCatalogo) bloquear(!catalogoListo);
      }
    }
    async function cargarDominiosSeleccionados() {
      const id = universidad.value;
      campusDisponibles = []; campus.disabled = true;
      campus.replaceChildren(new Option('Selecciona un campus', ''));
      dominiosPorUniversidad.clear();
      const item = universidades.find(fila => fila.id === id);
      if (!catalogoListo || !item) {
        if (estadoCatalogo) estadoCatalogo.textContent = 'Selecciona una universidad.';
        return;
      }
      const turno = ++turnoCatalogo;
      bloquear(true);
      universidad.disabled = true;
      if (estadoCatalogo) estadoCatalogo.textContent = 'Comprobando dominios habilitados para ' + item.nombre + '…';
      try {
        const [respuesta, sedes] = await Promise.all([servicios.consultarDominiosUniversitarios(id), servicios.consultarCampus(id)]);
        if (turno !== turnoCatalogo || universidad.value !== id) return;
        if (!respuesta?.ok || respuesta.error !== null || !Array.isArray(respuesta.datos)) throw new Error('DOMINIOS');
        if (!sedes?.ok || !Array.isArray(sedes.datos)) throw new Error('CAMPUS');
        campusDisponibles = sedes.datos.filter(sede => sede.universidadId === id);
        campus.replaceChildren(new Option('Selecciona un campus', ''), ...campusDisponibles.map(sede => new Option(sede.nombre, sede.id)));
        campus.disabled = false;
        const dominios = respuesta.datos.filter(fila => fila?.universidadId === id
          && typeof fila.dominio === 'string' && fila.dominio === fila.dominio.trim().toLowerCase());
        dominiosPorUniversidad.set(id, dominios.map(fila => fila.dominio));
        if (reintentar) reintentar.hidden = true;
        if (estadoCatalogo) estadoCatalogo.textContent = dominios.length
          ? 'Dominios habilitados: ' + dominios.map(fila => fila.dominio).join(', ') + '.'
          : item.nombre + ' no tiene dominios habilitados para el registro.';
      } catch {
        if (turno === turnoCatalogo) {
          if (estadoCatalogo) estadoCatalogo.textContent = 'No se pudo verificar el dominio. Reintenta la carga antes de registrarte.';
          if (reintentar) reintentar.hidden = false;
        }
      } finally {
        if (turno === turnoCatalogo) {
          universidad.disabled = false;
          bloquear(false);
        }
      }
    }
    const alCambiarUniversidad = () => { void cargarDominiosSeleccionados(); };
    const alReintentar = () => { void cargarCatalogo(); };
    universidad.addEventListener('change', alCambiarUniversidad);
    reintentar?.addEventListener('click', alReintentar);
    void cargarCatalogo();
    const correoNormalizado = valor => typeof valor === 'string' ? valor.trim().toLowerCase() : '';
    const validarDominio = (valorCorreo, universidadId) => {
      const limpio = correoNormalizado(valorCorreo);
      const error = errorCorreo(limpio);
      if (error) return error;
      const dominio = limpio.slice(limpio.lastIndexOf('@') + 1);
      const permitidos = dominiosPorUniversidad.get(universidadId) || [];
      return permitidos.includes(dominio) ? null
        : permitidos.length ? 'El dominio del correo no corresponde a la universidad seleccionada.'
          : 'No hay dominios universitarios habilitados para la universidad seleccionada.';
    };
    return {
    servicios,
    navegar,
    avisosAlCargar: () => [],
    alAutenticado: ctx => { redirigir(ctx); return 'REDIRIGIDO'; },
    validar: valores => {
      const nombre = valores.nombre.trim();
      const universidadValida = catalogoListo && universidades.some(fila => fila.id === valores.universidad);
      return sinNulos({
        nombre: nombre.length < 2 || nombre.length > 100 || NOMBRE_PROHIBIDO.test(nombre)
          ? MENSAJES.NOMBRE_LONGITUD : null,
        universidad: !universidadValida ? MENSAJES.UNIVERSIDAD_INVALIDA : null,
        campus: !campusDisponibles.some(sede => sede.id === valores.campus) ? MENSAJES.CAMPUS_INVALIDO : null,
        correo: validarDominio(valores.correo, valores.universidad),
        contrasena: errorContrasenaRegistro(valores.contrasena),
        'confirmar-contrasena': valores['confirmar-contrasena'] !== valores.contrasena
          ? MENSAJES.CONFIRMAR_DISTINTA : null,
      });
    },
    enviar: async valores => {
      const registro = await servicios.registrarDemostracion({
      nombreVisible: valores.nombre,
      universidadId: valores.universidad,
      correo: correoNormalizado(valores.correo),
      contrasena: valores.contrasena,
      confirmarContrasena: valores['confirmar-contrasena'],
      });
      if (!registro?.ok || registro.datos?.estado !== 'AUTENTICADO') return registro;
      let guardado = false;
      try {
        const actor = await servicios.obtenerUsuarioActual({ verificarSesionMemoria: true });
        const perfil = await servicios.consultarMiPerfil();
        const vigente = await servicios.obtenerUsuarioActual({ verificarSesionMemoria: true });
        if (actor?.ok && actor.datos?.id === registro.datos.usuario.id && actor.datos?.sesionId
          && vigente?.datos?.id === actor.datos.id && vigente.datos.sesionId === actor.datos.sesionId
          && perfil?.ok && perfil.datos.id === actor.datos.id) {
          const r = await servicios.actualizarMiPerfil({ nombreVisible: valores.nombre, universidadId: valores.universidad,
            campusId: valores.campus, versionEsperada: perfil.datos.version }, { actorEsperado: actor.datos.id });
          guardado = r?.ok === true;
        }
      } catch { /* La cuenta ya existe; no repetir signUp para completar el perfil. */ }
      return { ...registro, perfilPendiente: !guardado };
    },
    interpretar(resultado, ctx) {
      if (resultado?.ok && resultado.perfilPendiente) {
        vaciarContrasenas(porId); ctx.estado.finalizado = true; ctx.estado.actualizar();
        ctx.region.mostrar('Tu cuenta fue creada. No pudimos guardar el perfil; complétalo en Mi cuenta.', 'aviso', 'envio');
        const enlace = documento.createElement('a'); enlace.href = '/pages/cuenta/cuenta.html';
        enlace.textContent = 'Completar mi perfil'; enlace.className = 'button button-primary'; form.append(enlace);
        return;
      }
      if (resultado?.ok && resultado.datos?.estado === 'AUTENTICADO') {
        vaciarContrasenas(porId);
        redirigir(ctx);
        return;
      }
      if (resultado?.ok && resultado.datos?.estado === 'PENDIENTE_CONFIRMACION') {
        vaciarContrasenas(porId);
        ctx.estado.finalizado = true;
        ctx.estado.actualizar();
        ctx.region.mostrar('Supabase no devolvió una sesión activa. Comprueba si el proyecto exige confirmar el correo y verifica el registro antes de reintentar.', 'aviso', 'envio');
        return;
      }
      mostrarErrorServicio(ctx, resultado);
    },
    };
  });
}

function instalarAlternanciasContrasena(documento) {
  const oyentes = [];
  for (const boton of documento.querySelectorAll('[data-password-toggle]')) {
    const alPulsar = () => {
      const campo = documento.getElementById(boton.dataset.passwordToggle);
      if (!campo || !['password', 'text'].includes(campo.type)) return;
      const mostrar = campo.type === 'password';
      campo.type = mostrar ? 'text' : 'password';
      boton.textContent = mostrar ? 'Ocultar' : 'Mostrar';
      boton.setAttribute('aria-label', `${mostrar ? 'Ocultar' : 'Mostrar'} contraseña`);
      boton.setAttribute('aria-pressed', String(mostrar));
    };
    boton.addEventListener('click', alPulsar);
    oyentes.push(() => boton.removeEventListener('click', alPulsar));
  }
  return () => { for (const limpiar of oyentes) limpiar(); };
}

function montarRecuperacion(documento, servicios, establecerModoRecuperacion) {
  const abrir = documento.getElementById('recuperacion-abrir');
  const volver = documento.getElementById('recuperacion-volver');
  const login = documento.getElementById('login-form');
  const solicitud = documento.getElementById('recuperacion-form');
  const restablecer = documento.getElementById('restablecer-form');
  const mensajeSolicitud = documento.getElementById('recuperacion-mensaje');
  const mensajeRestablecer = documento.getElementById('restablecer-mensaje');
  const correo = documento.getElementById('recuperacion-correo');
  if (!login || !solicitud || !restablecer || !mensajeSolicitud || !mensajeRestablecer || !correo) return () => {};
  let solicitudPendiente = false, cambioPendiente = false, activa = true, generacion = 0;
  let cancelarAuth = null;
  const mostrarMensaje = (region, texto, error = false) => {
    region.textContent = texto;
    region.className = error ? 'alert alert-error' : 'alert';
    region.hidden = false;
  };
  const limpiarMensaje = region => { region.textContent = ''; region.removeAttribute('class'); region.hidden = true; };
  const mostrarSolicitud = () => {
    login.hidden = true; restablecer.hidden = true; solicitud.hidden = false;
    limpiarMensaje(mensajeSolicitud); correo.focus();
  };
  const mostrarLogin = () => {
    solicitud.hidden = true; restablecer.hidden = true; login.hidden = false;
    limpiarMensaje(mensajeSolicitud); limpiarMensaje(mensajeRestablecer);
    documento.getElementById('correo')?.focus();
  };
  const onAbrir = () => mostrarSolicitud();
  const onVolver = () => mostrarLogin();
  const onSolicitar = async evento => {
    evento.preventDefault();
    if (solicitudPendiente) return;
    const valor = correo.value.trim();
    if (errorCorreo(valor)) {
      mostrarMensaje(mensajeSolicitud, errorCorreo(valor) || MENSAJES.CORREO_INVALIDO, true);
      correo.setAttribute('aria-invalid', 'true'); correo.focus(); return;
    }
    correo.removeAttribute('aria-invalid'); solicitudPendiente = true;
    const boton = solicitud.querySelector('button[type="submit"]');
    boton.disabled = true; solicitud.setAttribute('aria-busy', 'true'); limpiarMensaje(mensajeSolicitud);
    const turno = generacion;
    try {
      const resultado = await servicios.solicitarRecuperacionContrasena(valor);
      if (!activa || turno !== generacion) return;
      if (resultado?.ok) mostrarMensaje(mensajeSolicitud, 'Si el correo puede recuperar una cuenta, recibirás un enlace para cambiar la contraseña.');
      else mostrarMensaje(mensajeSolicitud, resultado?.error?.mensaje || MENSAJES.INESPERADO, true);
    } catch { if (activa && turno === generacion) mostrarMensaje(mensajeSolicitud, MENSAJES.INESPERADO, true); }
    finally { solicitudPendiente = false; if (activa) { boton.disabled = false; solicitud.removeAttribute('aria-busy'); } }
  };
  const onRestablecer = async evento => {
    evento.preventDefault();
    if (cambioPendiente) return;
    const password = documento.getElementById('restablecer-contrasena');
    const confirmar = documento.getElementById('restablecer-confirmacion');
    const error = errorContrasenaRegistro(password.value)
      || (!confirmar.value ? MENSAJES.CONFIRMAR_VACIA : password.value !== confirmar.value ? MENSAJES.CONFIRMAR_DISTINTA : null);
    if (error) { mostrarMensaje(mensajeRestablecer, error, true); (password.value ? confirmar : password).focus(); return; }
    cambioPendiente = true;
    const boton = restablecer.querySelector('button[type="submit"]');
    boton.disabled = true; restablecer.setAttribute('aria-busy', 'true'); limpiarMensaje(mensajeRestablecer);
    const turno = generacion;
    try {
      const resultado = await servicios.actualizarContrasena(password.value, confirmar.value);
      if (!activa || turno !== generacion) return;
      if (resultado?.ok && resultado.datos?.estado === 'ACTUALIZADA') {
        password.value = ''; confirmar.value = '';
        mostrarMensaje(mensajeRestablecer, 'Contraseña actualizada. Ya puedes continuar con tu cuenta.');
      } else mostrarMensaje(mensajeRestablecer, resultado?.error?.mensaje || MENSAJES.INESPERADO, true);
    } catch { if (activa && turno === generacion) mostrarMensaje(mensajeRestablecer, MENSAJES.INESPERADO, true); }
    finally { cambioPendiente = false; if (activa) { boton.disabled = false; restablecer.removeAttribute('aria-busy'); } }
  };
  abrir?.addEventListener('click', onAbrir); volver?.addEventListener('click', onVolver);
  solicitud?.addEventListener('submit', onSolicitar); restablecer?.addEventListener('submit', onRestablecer);
  const observarAuth = () => {
    if (cancelarAuth || typeof servicios.escucharCambiosAuth !== 'function') return;
    cancelarAuth = servicios.escucharCambiosAuth(({ evento }) => {
      if (!activa) return;
      if (evento !== 'PASSWORD_RECOVERY') return;
      establecerModoRecuperacion(true); login.hidden = true; solicitud.hidden = true; restablecer.hidden = false;
      limpiarMensaje(mensajeRestablecer); mostrarMensaje(mensajeRestablecer, 'Enlace verificado. Establece una contraseña nueva.');
      documento.getElementById('restablecer-contrasena').focus();
    });
  };
  const pausar = () => { activa = false; generacion++; try { cancelarAuth?.(); } catch {} cancelarAuth = null; };
  const reanudar = evento => {
    if (!evento.persisted) return;
    activa = true;
    if (!solicitudPendiente) {
      solicitud.querySelector('button[type="submit"]').disabled = false;
      solicitud.removeAttribute('aria-busy');
    }
    if (!cambioPendiente) {
      restablecer.querySelector('button[type="submit"]').disabled = false;
      restablecer.removeAttribute('aria-busy');
    }
    observarAuth();
  };
  observarAuth();
  documento.defaultView.addEventListener('pagehide', pausar);
  documento.defaultView.addEventListener('pageshow', reanudar);
  const limpiar = () => {
    abrir?.removeEventListener('click', onAbrir); volver?.removeEventListener('click', onVolver);
    solicitud?.removeEventListener('submit', onSolicitar); restablecer?.removeEventListener('submit', onRestablecer);
    pausar();
    documento.defaultView.removeEventListener('pagehide', pausar);
    documento.defaultView.removeEventListener('pageshow', reanudar);
  };
  return limpiar;
}

/* Eventos: el módulo se evalúa una sola vez por página */
if (typeof document !== 'undefined') {
  instalarAlternanciasContrasena(document);
  const FORMULARIOS = Object.freeze({
    'registro-form': CONFIGURACION_PUBLICA.demoAcademica === true ? montarRegistroDemostracion : montarRegistro,
    'login-form': montarLogin,
  });
  for (const [id, montar] of Object.entries(FORMULARIOS)) {
    const form = document.getElementById(id);
    if (!form) continue;
    try {
      montar({ form });
    } catch {
      // El botón conserva el disabled del HTML.
    }
  }
  // Al volver desde el bfcache, otra pestaña pudo iniciar sesión.
  window.addEventListener('pageshow', evento => {
    if (!evento.persisted) return;
    for (const id of Object.keys(FORMULARIOS)) {
      const form = document.getElementById(id);
      if (form) void montajes.get(form)?.comprobar();
    }
  });
}
