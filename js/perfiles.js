import { obtenerClienteSupabase } from './supabase-cliente.js';
import { obtenerUsuarioActual } from './auth.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COLUMNAS = 'id,nombre_visible,campus_id,vendedor_activado,creado_en,actualizado_en,version';
const MENSAJES = {
  VALIDACION: 'Revisa el nombre y la selección de universidad y campus.',
  NO_AUTORIZADO: 'Inicia sesión con una cuenta registrada para continuar.',
  CORREO_PENDIENTE: 'Confirma tu correo antes de guardar el perfil.',
  NO_ENCONTRADO: 'No encontramos tu perfil.',
  CONFLICTO: 'Tu perfil cambió. Vuelve a consultarlo antes de guardar.',
  RED: 'No pudimos conectar con el servicio de perfiles.',
  LIMITE: 'Espera antes de volver a consultar el servicio de perfiles.',
  SERVIDOR: 'No pudimos completar la operación de perfil.',
  REGISTRO_PENDIENTE: 'No encontramos los datos pendientes del registro. Completa tu nombre, universidad y campus para continuar.',
};
const fallo = codigo => ({ ok: false, datos: null, error: { codigo, mensaje: MENSAJES[codigo] } });
const esId = valor => typeof valor === 'string' && UUID.test(valor);
const versionValida = valor => Number.isInteger(valor) && valor > 0 && valor <= 2147483647;

function errorPerfil(error, status = error?.status) {
  if (status === 401 || status === 403 || error?.code === '42501'
    || ['AuthSessionMissingError', 'AuthInvalidJwtError'].includes(error?.name)) return fallo('NO_AUTORIZADO');
  if (error?.code === 'PT404' && error?.message === 'REGISTRO_PENDIENTE_NO_ENCONTRADO') return fallo('REGISTRO_PENDIENTE');
  if (error?.code === 'PT404') return fallo('NO_ENCONTRADO');
  if (error?.code === 'PT409') return fallo('CONFLICTO');
  if (['22023', '22P02'].includes(error?.code)) return fallo('VALIDACION');
  if (status === 429) return fallo('LIMITE');
  if (status === 0 || error?.name === 'AuthRetryableFetchError') return fallo('RED');
  return fallo('SERVIDOR');
}

async function conPerfil(operacion, { guardar = false, actorEsperado } = {}) {
  try {
    const cliente = await obtenerClienteSupabase();
    if (!cliente.ok) return cliente;
    const { data, error } = await cliente.datos.auth.getUser();
    if (error) return errorPerfil(error);
    const usuario = data?.user;
    if (!esId(usuario?.id) || usuario.is_anonymous !== false) return fallo('NO_AUTORIZADO');
    if (guardar && usuario.id.toLowerCase() !== actorEsperado.toLowerCase()) return fallo('NO_AUTORIZADO');
    if (guardar && !usuario.email_confirmed_at) return fallo('CORREO_PENDIENTE');

    const respuesta = await operacion(cliente.datos, usuario.id);
    if (respuesta.error) return errorPerfil(respuesta.error, respuesta.status);
    const fila = respuesta.data;
    if (fila === null) return fallo(guardar ? 'SERVIDOR' : 'NO_ENCONTRADO');
    if (fila?.id !== usuario.id || !versionValida(fila.version)
      || (fila.nombre_visible !== null && typeof fila.nombre_visible !== 'string')
      || (fila.campus_id !== null && !esId(fila.campus_id))
      || typeof fila.vendedor_activado !== 'boolean'
      || typeof fila.creado_en !== 'string' || typeof fila.actualizado_en !== 'string') return fallo('SERVIDOR');

    const datos = {
      id: fila.id,
      nombreVisible: fila.nombre_visible || (!guardar && typeof usuario.user_metadata?.campusloop_nombre_visible === 'string'
        ? usuario.user_metadata.campusloop_nombre_visible.trim().slice(0, 100) : null),
      campusId: fila.campus_id,
      vendedorActivado: fila.vendedor_activado,
      creadoEn: fila.creado_en,
      actualizadoEn: fila.actualizado_en,
      version: fila.version,
    };
    if (typeof fila.estado === 'string') datos.estado = fila.estado;
    if (!guardar) datos.completo = fila.nombre_visible !== null && datos.campusId !== null;
    return { ok: true, datos, error: null };
  } catch (error) {
    return errorPerfil(error);
  }
}

function datosRegistroCompletables(datos) {
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return false;
  const nombre = datos.nombreVisible;
  const documentos = datos.documentosAceptados;
  return typeof nombre === 'string' && [...nombre.trim()].length >= 2 && [...nombre.trim()].length <= 100
    && !/[\u0000-\u001f\u007f-\u009f<>]/u.test(nombre)
    && esId(datos.campusId)
    && Array.isArray(documentos) && documentos.length === 2
    && new Set(documentos.map(documento => documento?.clave)).size === 2
    && ['TERMINOS_CONDICIONES', 'POLITICA_PRIVACIDAD'].every(clave => documentos.some(documento =>
      documento?.clave === clave && typeof documento.version === 'string'
      && documento.version.trim() === documento.version && documento.version.length >= 1 && documento.version.length <= 40));
}

// Completa únicamente el perfil del actor de la sesión verificada. La RPC
// revalida el correo confirmado, dominio, universidad, campus y documentos.
// Sin datos usa el registro privado capturado al crear la cuenta, para permitir
// confirmar el correo desde otro dispositivo.
export async function completarMiRegistro(datosPendientes = null, opciones = {}) {
  if (datosPendientes !== null && !datosRegistroCompletables(datosPendientes)) return fallo('VALIDACION');
  const requiereSesionEsperada = opciones?.actorEsperado !== undefined || opciones?.sesionEsperada !== undefined;
  if (requiereSesionEsperada && (!esId(opciones.actorEsperado) || !esId(opciones.sesionEsperada))) {
    return fallo('NO_AUTORIZADO');
  }
  const identidad = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  const actor = identidad?.datos;
  if (!identidad?.ok || !esId(actor?.id) || !esId(actor?.sesionId)) return fallo('NO_AUTORIZADO');
  const actorId = actor.id.toLowerCase();
  const sesionId = actor.sesionId.toLowerCase();
  if (requiereSesionEsperada && (actorId !== opciones.actorEsperado.toLowerCase()
    || sesionId !== opciones.sesionEsperada.toLowerCase())) return fallo('NO_AUTORIZADO');
  const entrada = {
    p_actor_esperado: actorId,
    p_sesion_esperada: sesionId,
    ...(datosPendientes === null ? {} : {
    p_nombre_visible: datosPendientes.nombreVisible.trim(),
    p_campus_id: datosPendientes.campusId.toLowerCase(),
    p_documentos_aceptados: datosPendientes.documentosAceptados.map(({ clave, version }) => ({ clave, version })),
    }),
  };
  const resultado = await conPerfil(cliente => cliente.rpc('completar_mi_registro', entrada).single(), {
    guardar: true, actorEsperado: actor.id,
  });
  if (!resultado.ok) return resultado;
  const vigente = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  if (!vigente?.ok || vigente.datos?.id?.toLowerCase() !== actorId
    || vigente.datos?.sesionId?.toLowerCase() !== sesionId) {
    return fallo('NO_AUTORIZADO');
  }
  if (!resultado.datos.completo) return fallo('SERVIDOR');
  return resultado;
}

export function consultarMiPerfil() {
  return conPerfil((cliente, id) => cliente.from('perfiles').select(COLUMNAS).eq('id', id).maybeSingle());
}

export async function actualizarMiPerfil(entrada, opciones = {}) {
  const actorEsperado = opciones?.actorEsperado;
  if (!esId(actorEsperado)) return fallo('NO_AUTORIZADO');
  const { nombreVisible, universidadId, campusId, versionEsperada } = entrada ?? {};
  const nombre = typeof nombreVisible === 'string' ? nombreVisible.trim() : '';
  if ([...nombre].length < 2 || [...nombre].length > 100 || /[\u0000-\u001f\u007f-\u009f<>]/u.test(nombreVisible)
    || !esId(universidadId) || !esId(campusId) || !versionValida(versionEsperada)) return fallo('VALIDACION');

  return conPerfil(cliente => cliente.rpc('actualizar_mi_perfil', {
    p_nombre_visible: nombre,
    p_universidad_id: universidadId,
    p_campus_id: campusId,
    p_version_esperada: versionEsperada,
    p_actor_esperado: actorEsperado,
  }).single(), { guardar: true, actorEsperado });
}

export async function consultarPerfilVendedor(usuarioId) {
  if (!esId(usuarioId)) return fallo('VALIDACION');
  const inicial = await obtenerUsuarioActual({ verificarSesionMemoria: true });
  if (!inicial?.ok || !esId(inicial.datos?.id) || !esId(inicial.datos?.sesionId)) return fallo('NO_AUTORIZADO');
  try {
    const cliente = await obtenerClienteSupabase();
    if (!cliente.ok) return cliente;
    const respuesta = await cliente.datos.rpc('consultar_perfil_vendedor_tb4', { p_usuario: usuarioId.toLowerCase() });
    if (respuesta.error) return errorPerfil(respuesta.error, respuesta.status);
    const vigente = await obtenerUsuarioActual({ verificarSesionMemoria: true });
    if (!vigente?.ok || vigente.datos?.id !== inicial.datos.id || vigente.datos?.sesionId !== inicial.datos.sesionId) {
      return fallo('NO_AUTORIZADO');
    }
    const fila = respuesta.data;
    if (fila === null) return fallo('NO_ENCONTRADO');
    if (!fila || fila.id !== usuarioId.toLowerCase() || !esId(fila.campusId)
      || typeof fila.nombreVisible !== 'string' || fila.nombreVisible.trim().length < 2
      || fila.nombreVisible.length > 100 || /[\u0000-\u001f\u007f<>]/.test(fila.nombreVisible)
      || fila.vendedorActivado !== true) return fallo('SERVIDOR');
    return { ok: true, datos: { id: fila.id, nombreVisible: fila.nombreVisible,
      campusId: fila.campusId, vendedorActivado: true }, error: null };
  } catch (error) { return errorPerfil(error); }
}
