import { obtenerClienteSupabase, configurarPersistenciaAuth, finalizarPersistenciaAuth } from './supabase-cliente.js';
import { CONFIGURACION_PUBLICA, validarDestinoConfirmacion } from './config-publica.js';
import { crearAlmacenamientoLocal } from './localstorage.js';
import { crearClaveMemoria, CLAVE_CONSENTIMIENTO_MEMORIA } from './agente-memoria.js';
import { revocarMemoriaCuenta } from './agente-memoria-lock.js';
import { consultarDominiosUniversitarios } from './directorios.js';

/* Datos */
const MENSAJES = Object.freeze({
  VALIDACION: 'Revisa los datos ingresados, la confirmación de contraseña y los términos.',
  CREDENCIALES_INVALIDAS: 'No pudimos iniciar sesión. Revisa tu correo y contraseña.',
  NO_AUTORIZADO: 'Necesitas iniciar sesión para continuar.',
  CORREO_PENDIENTE: 'Confirma tu correo antes de iniciar sesión.',
  RED: 'No pudimos conectar con el servicio. Revisa tu conexión e inténtalo de nuevo.',
  LIMITE: 'Se alcanzó el límite de solicitudes. Espera antes de volver a intentarlo.',
  CONFIGURACION: 'El acceso todavía no está configurado. Comunícalo al equipo de CampusLoop.',
  SERVIDOR: 'El servicio de acceso no pudo completar la operación. Inténtalo más tarde.',
  MEMORIA_NO_BORRADA: 'Se cerró la sesión, pero no se pudo confirmar el borrado del contexto recordado en este navegador.',
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const escuchasCierreLocal = new Set();

// Invalida operaciones del agente antes del borrado, incluso si Auth difiere SIGNED_OUT.
export function escucharCierreSesionLocal(callback) {
  if (typeof callback !== 'function') return () => {};
  escuchasCierreLocal.add(callback);
  return () => escuchasCierreLocal.delete(callback);
}

/* Funciones */
const exito = datos => ({ ok: true, datos, error: null });
function fallo(codigo) {
  const seguro = Object.hasOwn(MENSAJES, codigo) ? codigo : 'SERVIDOR';
  return { ok: false, datos: null, error: { codigo: seguro, mensaje: MENSAJES[seguro] } };
}

function normalizarError(error) {
  // Nunca devolver error.message, details, response ni el error original.
  const codigo = error?.code;
  if (codigo === 'invalid_credentials') return fallo('CREDENCIALES_INVALIDAS');
  if (codigo === 'email_not_confirmed') return fallo('CORREO_PENDIENTE');
  if (['signup_disabled', 'email_provider_disabled'].includes(codigo)) return fallo('CONFIGURACION');
  if (['weak_password', 'email_address_invalid', 'validation_failed', 'user_already_exists', 'email_exists'].includes(codigo)) {
    return fallo('VALIDACION');
  }
  if (['bad_jwt', 'session_not_found', 'refresh_token_not_found', 'refresh_token_already_used'].includes(codigo)) {
    return fallo('NO_AUTORIZADO');
  }
  if (error?.status === 429 || ['over_request_rate_limit', 'over_email_send_rate_limit', 'over_sms_send_rate_limit'].includes(codigo)) {
    return fallo('LIMITE');
  }
  // El SDK identifica sus fallos de transporte con este tipo. Un TypeError
  // genérico (o status 0 aislado) también puede ser un fallo interno de lógica.
  if (error?.name === 'AuthRetryableFetchError') return fallo('RED');
  if (error?.status === 401 || error?.status === 403) return fallo('NO_AUTORIZADO');
  if (error?.status === 422) return fallo('VALIDACION');
  return fallo('SERVIDOR');
}

function correoValido(correo) {
  return typeof correo === 'string' && correo.trim().length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo.trim());
}

function contrasenaValida(contrasena, minimo) {
  return typeof contrasena === 'string' && contrasena.length >= minimo
    && contrasena.length <= 128 && contrasena.trim().length > 0;
}

function registroValido(datos) {
  const documentos = datos?.documentosAceptados;
  const claves = Array.isArray(documentos) ? documentos.map(documento => documento?.clave) : [];
  return datos !== null && typeof datos === 'object' && !Array.isArray(datos)
    && typeof datos.nombreVisible === 'string'
    && datos.nombreVisible.trim().length >= 2 && datos.nombreVisible.trim().length <= 100
    && !/[\u0000-\u001f\u007f<>]/.test(datos.nombreVisible)
    && typeof datos.universidadId === 'string' && UUID.test(datos.universidadId)
    && typeof datos.campusId === 'string' && UUID.test(datos.campusId)
    && correoValido(datos.correo) && contrasenaValida(datos.contrasena, 8)
    && datos.contrasena === datos.confirmarContrasena
    && documentos?.length === 2 && new Set(claves).size === 2
    && ['TERMINOS_CONDICIONES', 'POLITICA_PRIVACIDAD'].every(clave => documentos.some(documento =>
      documento?.clave === clave && typeof documento.version === 'string'
      && documento.version.trim() === documento.version && documento.version.length >= 1 && documento.version.length <= 40));
}

function reducirUsuario(usuario) {
  if (!usuario || typeof usuario.id !== 'string' || !usuario.id || usuario.is_anonymous === true) return null;
  return { id: usuario.id, correo: typeof usuario.email === 'string' ? usuario.email : null };
}

function estadoSesion(sesion) {
  if (!sesion) return exito({ estado: 'NO_AUTENTICADO', usuario: null });
  if (sesion.user?.is_anonymous === true) return exito({ estado: 'NO_AUTENTICADO', usuario: null });
  const usuario = reducirUsuario(sesion.user);
  return usuario ? exito({ estado: 'AUTENTICADO', usuario }) : fallo('SERVIDOR');
}

async function ejecutar(operacion) {
  try {
    const cliente = await obtenerClienteSupabase();
    if (!cliente.ok) return fallo(cliente.error?.codigo ?? 'CONFIGURACION');
    return await operacion(cliente.datos.auth);
  } catch (error) {
    return normalizarError(error);
  }
}

function comprobarRespuesta(respuesta) {
  if (respuesta?.error) throw respuesta.error;
  return respuesta?.data;
}

export async function registrar(datosRegistro) {
  if (!registroValido(datosRegistro)) return fallo('VALIDACION');
  const destino = validarDestinoConfirmacion(CONFIGURACION_PUBLICA);
  if (!destino.ok) return fallo('CONFIGURACION');
  return ejecutar(async auth => {
    const solicitud = {
      email: datosRegistro.correo.trim().toLowerCase(),
      password: datosRegistro.contrasena,
    };
    solicitud.options = {
      ...(destino.datos.emailRedirectTo ? { emailRedirectTo: destino.datos.emailRedirectTo } : {}),
      // Estos valores son entrada no confiable. El trigger PostgreSQL los
      // valida contra campus, dominio y versiones legales antes de copiarlos
      // a las tablas privadas del registro pendiente.
      data: {
        campusloop_nombre_visible: datosRegistro.nombreVisible.trim(),
        campusloop_campus_id: datosRegistro.campusId.toLowerCase(),
        campusloop_documentos_aceptados: datosRegistro.documentosAceptados.map(({ clave, version }) => ({ clave, version })),
      },
    };
    const datos = comprobarRespuesta(await auth.signUp(solicitud));
    const usuario = reducirUsuario(datos?.user);
    if (!usuario) return fallo('SERVIDOR');
    // No se presenta el registro completo hasta guardar el perfil tras confirmar.
    if (!datos.session || !datos.user?.email_confirmed_at) return exito({ estado: 'PENDIENTE_CONFIRMACION', usuario });
    if (datos.session.user?.id !== usuario.id) return fallo('SERVIDOR');
    return estadoSesion(datos.session);
  });
}

// Registro breve para la exposición. Supabase Auth sigue creando la cuenta;
// esta entrada no concede perfiles, permisos de vendedor ni confirmación local.
export async function registrarDemostracion(datos) {
  const nombre = typeof datos?.nombreVisible === 'string' ? datos.nombreVisible.trim() : '';
  const correo = typeof datos?.correo === 'string' ? datos.correo.trim().toLowerCase() : '';
  const universidadId = typeof datos?.universidadId === 'string' ? datos.universidadId.toLowerCase() : '';
  if (nombre.length < 2 || nombre.length > 100 || /[\u0000-\u001f\u007f<>]/.test(nombre)
    || !UUID.test(universidadId) || correo.length > 254 || !correoValido(correo)
    || !contrasenaValida(datos?.contrasena, 8) || datos.contrasena !== datos.confirmarContrasena) {
    return fallo('VALIDACION');
  }
  const dominios = await consultarDominiosUniversitarios(universidadId);
  if (!dominios?.ok || !Array.isArray(dominios.datos)) {
    const codigo = dominios?.error?.codigo;
    return fallo(['CONFIGURACION', 'RED', 'LIMITE', 'NO_AUTORIZADO'].includes(codigo) ? codigo : 'SERVIDOR');
  }
  const dominio = correo.slice(correo.lastIndexOf('@') + 1);
  if (!dominios.datos.some(item => item?.universidadId === universidadId && item.dominio === dominio)) {
    return fallo('VALIDACION');
  }
  return ejecutar(async auth => {
    const respuesta = comprobarRespuesta(await auth.signUp({
      email: correo, password: datos.contrasena,
      options: { data: { campusloop_nombre_visible: nombre } },
    }));
    const usuario = reducirUsuario(respuesta?.user);
    if (!usuario) return fallo('SERVIDOR');
    if (!respuesta?.session) return exito({ estado: 'PENDIENTE_CONFIRMACION', usuario });
    if (respuesta.session.user?.id !== usuario.id) return fallo('SERVIDOR');
    return estadoSesion(respuesta.session);
  });
}

export async function iniciarSesion(correo, contrasena, { recordarme = true } = {}) {
  // Permitir cuentas existentes con otra política de longitud mínima.
  if (!correoValido(correo) || !contrasenaValida(contrasena, 1) || typeof recordarme !== 'boolean') return fallo('VALIDACION');
  configurarPersistenciaAuth(recordarme);
  const resultado = await ejecutar(async auth => {
    const datos = comprobarRespuesta(await auth.signInWithPassword({
      email: correo.trim().toLowerCase(), password: contrasena,
    }));
    if (!datos?.session) return fallo('SERVIDOR');
    return estadoSesion(datos.session);
  });
  finalizarPersistenciaAuth(resultado?.ok === true && resultado.datos?.estado === 'AUTENTICADO');
  return resultado;
}

export async function solicitarRecuperacionContrasena(correo) {
  if (!correoValido(correo)) return fallo('VALIDACION');
  const destino = validarDestinoConfirmacion(CONFIGURACION_PUBLICA);
  if (!destino.ok) return fallo('CONFIGURACION');
  return ejecutar(async auth => {
    const opciones = destino.datos.emailRedirectTo ? { redirectTo: destino.datos.emailRedirectTo } : undefined;
    comprobarRespuesta(await auth.resetPasswordForEmail(correo.trim().toLowerCase(), opciones));
    // Auth no revela si la dirección existe; el mensaje genérico evita enumerar cuentas.
    return exito({ estado: 'ENLACE_SOLICITADO' });
  });
}

export async function actualizarContrasena(contrasena, confirmarContrasena) {
  if (!contrasenaValida(contrasena, 8) || contrasena !== confirmarContrasena) return fallo('VALIDACION');
  return ejecutar(async auth => {
    const datos = comprobarRespuesta(await auth.updateUser({ password: contrasena }));
    return datos?.user ? exito({ estado: 'ACTUALIZADA' }) : fallo('SERVIDOR');
  });
}

export async function obtenerUsuarioActual({ verificarSesionMemoria = false } = {}) {
  return ejecutar(async auth => {
    try {
      const datos = comprobarRespuesta(await auth.getUser());
      if (!datos) return fallo('SERVIDOR');
      if (!datos.user) return exito(null);
      if (datos.user.is_anonymous === true) return exito(null);
      const usuario = reducirUsuario(datos.user);
      if (!usuario) return fallo('SERVIDOR');
      if (!verificarSesionMemoria) return exito(usuario);
      const claims = comprobarRespuesta(await auth.getClaims())?.claims;
      if (claims?.is_anonymous === true) return exito(null);
      if (claims?.sub !== usuario.id || claims.is_anonymous !== false || !UUID.test(claims.session_id)) {
        return fallo('NO_AUTORIZADO');
      }
      return exito({ id: usuario.id, sesionId: claims.session_id });
    } catch (error) {
      // Coherente tanto si getUser devuelve el error como si lo lanza.
      if (error?.name === 'AuthSessionMissingError') return exito(null);
      throw error;
    }
  });
}

export async function obtenerEstadoAuth() {
  return ejecutar(async auth => {
    // getSession espera la restauración inicial y gestiona refresh con el SDK.
    // Este estado es para la UI, no una autorización de datos o del servidor.
    const datos = comprobarRespuesta(await auth.getSession());
    return datos ? estadoSesion(datos.session) : fallo('SERVIDOR');
  });
}

export async function cerrarSesion() {
  return ejecutar(async auth => {
    // getUser verifica la cuenta antes de que signOut descarte su identidad.
    // Si falla, el cierre continúa, pero no se afirma un borrado que no se pudo verificar.
    let usuarioId = null, identidadIncierta = false;
    try {
      const respuesta = comprobarRespuesta(await auth.getUser());
      if (respuesta?.user) {
        const id = respuesta.user.id;
        if (respuesta.user.is_anonymous === true || !crearClaveMemoria(id).ok) identidadIncierta = true;
        else usuarioId = id;
      } else if (!respuesta) identidadIncierta = true;
    } catch (error) { if (error?.name !== 'AuthSessionMissingError') identidadIncierta = true; }
    // Cerrar la sesión actual, sin cerrar otros dispositivos del usuario.
    const respuesta = await auth.signOut({ scope: 'local' });
    if (!respuesta || respuesta.error) {
      if (respuesta?.error) throw respuesta.error;
      return fallo('SERVIDOR');
    }
    for (const escuchar of escuchasCierreLocal) {
      try { escuchar(); } catch { /* Un consumidor no impide el cierre. */ }
    }
    let borrado = !identidadIncierta;
    if (usuarioId) {
      const almacenamiento = crearAlmacenamientoLocal();
      borrado = (await revocarMemoriaCuenta({ locks: globalThis.navigator?.locks, almacenamiento, usuarioId })).ok && borrado;
    }
    try { globalThis.sessionStorage?.removeItem(CLAVE_CONSENTIMIENTO_MEMORIA); } catch { borrado = false; }
    if (!borrado) return fallo('MEMORIA_NO_BORRADA');
    return exito({ estado: 'NO_AUTENTICADO', usuario: null });
  });
}

export async function requerirAutenticacion() {
  const resultado = await obtenerUsuarioActual();
  if (!resultado.ok) return resultado;
  return resultado.datos
    ? exito({ estado: 'AUTENTICADO', usuario: resultado.datos })
    : fallo('NO_AUTORIZADO');
}

export function urlLoginConDestino(ubicacion = globalThis.location) {
  let destino = '/';
  try {
    const actual = new URL(`${ubicacion?.pathname || '/'}${ubicacion?.search || ''}`, ubicacion?.origin);
    if (ubicacion?.origin && actual.origin === ubicacion.origin && !actual.hash) {
      destino = actual.pathname + actual.search;
    }
  } catch { /* Si la ubicación no se puede validar, se regresa al inicio. */ }
  return `/pages/auth/login.html?returnTo=${encodeURIComponent(destino)}`;
}

// Guardia de navegación: los datos siguen dependiendo de los servicios y RLS;
// esta función solo evita mostrar páginas de cuenta sin sesión verificada.
export async function protegerRutaAutenticada({ ubicacion = globalThis.location, navegar } = {}) {
  let resultado;
  let temporizador;
  try {
    resultado = await Promise.race([
      obtenerUsuarioActual({ verificarSesionMemoria: true }).catch(() => null),
      new Promise(resolve => { temporizador = setTimeout(() => resolve(null), 8000); }),
    ]);
  }
  catch { return null; }
  finally { clearTimeout(temporizador); }
  const usuario = resultado?.ok ? resultado.datos : null;
  if (UUID.test(usuario?.id || '') && UUID.test(usuario?.sesionId || '')) return true;
  const ausente = (resultado?.ok && usuario === null) || resultado?.error?.codigo === 'NO_AUTORIZADO';
  if (!ausente) return null;
  const reemplazar = navegar || (url => ubicacion?.replace?.(url));
  try { reemplazar(urlLoginConDestino(ubicacion)); } catch { /* La guardia no expone información privada. */ }
  return false;
}

/* Eventos */
export function escucharCambiosAuth(callback) {
  if (typeof callback !== 'function') return () => {};
  let activa = true;
  let suscripcion;
  const pendientes = new Set();

  function entregar(notificacion) {
    if (!activa) return;
    // Macrotarea: el consumidor se ejecuta FUERA del callback/lock del SDK.
    const temporizador = setTimeout(() => {
      pendientes.delete(temporizador);
      if (!activa) return;
      try {
        Promise.resolve(callback(notificacion)).catch(() => {});
      } catch {
        // Un error del consumidor no expone datos ni rompe el cliente compartido.
      }
    }, 0);
    pendientes.add(temporizador);
  }

  async function iniciar() {
    try {
      const cliente = await obtenerClienteSupabase();
      if (!activa) return;
      if (!cliente.ok) {
        entregar({ evento: 'ERROR', estado: fallo(cliente.error?.codigo).error.codigo, usuario: null });
        return;
      }
      const resultado = cliente.datos.auth.onAuthStateChange((evento, sesion) => {
        const estado = estadoSesion(sesion);
        entregar(estado.ok
          ? { evento, ...estado.datos }
          : { evento: 'ERROR', estado: estado.error.codigo, usuario: null });
      });
      suscripcion = resultado?.data?.subscription;
      if (typeof suscripcion?.unsubscribe !== 'function') {
        entregar({ evento: 'ERROR', estado: 'SERVIDOR', usuario: null });
      }
    } catch (error) {
      entregar({ evento: 'ERROR', estado: normalizarError(error).error.codigo, usuario: null });
    }
  }

  void iniciar();
  return function cancelar() {
    if (!activa) return;
    activa = false;
    for (const pendiente of pendientes) clearTimeout(pendiente);
    pendientes.clear();
    suscripcion?.unsubscribe();
  };
}
