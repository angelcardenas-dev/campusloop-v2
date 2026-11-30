import { obtenerClienteSupabase } from './supabase-cliente.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const esId = valor => typeof valor === 'string' && UUID.test(valor);
const texto = valor => typeof valor === 'string' && valor.trim().length > 0;
const textoOpcional = valor => valor === null || texto(valor);

const fallo = (codigo, mensaje) => ({ ok: false, datos: null, error: { codigo, mensaje } });
const errorServidor = () => fallo('SERVIDOR', 'No se pudo consultar el directorio.');

function errorConsulta(status, error) {
  if (status === 401 || status === 403 || error?.code === '42501') {
    return fallo('NO_AUTORIZADO', 'El servidor denegó el acceso al directorio.');
  }
  if (status === 429) return fallo('LIMITE', 'Espera antes de volver a consultar el directorio.');
  if (status === 0 || error instanceof TypeError) {
    return fallo('RED', 'No se pudo conectar al directorio.');
  }
  return errorServidor();
}

async function consultar(crearConsulta, convertir) {
  try {
    const cliente = await obtenerClienteSupabase();
    if (!cliente.ok) return cliente;

    const { data, error, status } = await crearConsulta(cliente.datos);
    if (error) return errorConsulta(status, error);
    if (!Array.isArray(data)) return errorServidor();

    const datos = [];
    for (const fila of data) {
      const dto = esId(fila?.id) && texto(fila.nombre) ? convertir(fila) : null;
      if (!dto) return errorServidor();
      datos.push(dto);
    }
    return { ok: true, datos, error: null };
  } catch (error) {
    return errorConsulta(undefined, error);
  }
}

async function consultarListaPublica(crearConsulta, convertir) {
  try {
    const cliente = await obtenerClienteSupabase();
    if (!cliente.ok) return cliente;
    const { data, error, status } = await crearConsulta(cliente.datos);
    if (error) return errorConsulta(status, error);
    if (!Array.isArray(data)) return errorServidor();
    const datos = [];
    for (const fila of data) {
      const dto = convertir(fila);
      if (!dto) return errorServidor();
      datos.push(dto);
    }
    return { ok: true, datos, error: null };
  } catch (error) {
    return errorConsulta(undefined, error);
  }
}

// RLS resuelve visibilidad. Las columnas activa y activo no están concedidas.
export function consultarUniversidades() {
  return consultar(
    cliente => cliente.from('universidades').select('id,nombre,sigla').order('nombre').order('id'),
    ({ id, nombre, sigla }) => texto(sigla) ? { id, nombre, sigla } : null,
  );
}

export async function consultarCampus(universidadId) {
  if (!esId(universidadId)) return fallo('VALIDACION', 'Selecciona una universidad válida.');
  const universidad = universidadId.toLowerCase();
  return consultar(
    cliente => cliente.from('campus').select('id,universidad_id,nombre,distrito,ciudad')
      .eq('universidad_id', universidad).order('nombre').order('id'),
    ({ id, universidad_id, nombre, distrito, ciudad }) =>
      universidad_id === universidad && textoOpcional(distrito) && textoOpcional(ciudad)
        ? { id, universidadId: universidad_id, nombre, distrito, ciudad } : null,
  );
}

export async function consultarCampusPorId(campusId) {
  if (!esId(campusId)) return fallo('VALIDACION', 'Selecciona un campus válido.');
  const id = campusId.toLowerCase();
  return consultar(
    cliente => cliente.from('campus').select('id,universidad_id,nombre,distrito,ciudad').eq('id', id).limit(1),
    ({ id: campus, universidad_id, nombre, distrito, ciudad }) =>
      campus === id && esId(universidad_id) && textoOpcional(distrito) && textoOpcional(ciudad)
        ? { id: campus, universidadId: universidad_id, nombre, distrito, ciudad } : null,
  ).then(resultado => {
    if (resultado?.ok && resultado.datos.length === 0) return fallo('NO_ENCONTRADO', 'No encontramos el campus.');
    return resultado;
  });
}

export function consultarCategorias() {
  return consultar(
    cliente => cliente.from('categorias').select('id,nombre,descripcion,orden')
      .order('orden').order('nombre').order('id'),
    ({ id, nombre, descripcion, orden }) => textoOpcional(descripcion) && Number.isInteger(orden) && orden >= 0
      ? { id, nombre, descripcion, orden } : null,
  );
}

// Los puntos oficiales provienen del directorio público filtrado por RLS.
// Las zonas personalizadas se validan en la RPC de acuerdo de entrega.
export function consultarLugaresPublicos(campusId = null) {
  if (campusId !== null && !esId(campusId)) {
    return Promise.resolve(fallo('VALIDACION', 'Selecciona un campus válido.'));
  }
  return consultar(cliente => {
    let consulta = cliente.from('lugares_publicos')
      .select('id,campus_id,nombre,referencia_publica')
      .order('nombre').order('id').limit(100);
    if (campusId) consulta = consulta.or(`campus_id.is.null,campus_id.eq.${campusId.toLowerCase()}`);
    return consulta;
  }, ({ id, campus_id, nombre, referencia_publica }) =>
    (campus_id === null || esId(campus_id)) && textoOpcional(referencia_publica)
      ? { id, campusId: campus_id, nombre, referenciaPublica: referencia_publica } : null);
}

// La lista pública solo contiene dominios activados por coordinación. El
// trigger de Auth y la RPC de finalización vuelven a validarlos en PostgreSQL.
export async function consultarDominiosUniversitarios(universidadId = null) {
  if (universidadId !== null && !esId(universidadId)) {
    return fallo('VALIDACION', 'Selecciona una universidad válida.');
  }
  const universidad = universidadId?.toLowerCase() ?? null;
  return consultarListaPublica(cliente => {
    let consulta = cliente.from('dominios_universitarios')
      .select('universidad_id,dominio').order('dominio').order('universidad_id');
    if (universidad) consulta = consulta.eq('universidad_id', universidad);
    return consulta;
  }, fila => esId(fila?.universidad_id)
    && typeof fila.dominio === 'string' && fila.dominio === fila.dominio.trim().toLowerCase()
    && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(fila.dominio)
    ? { universidadId: fila.universidad_id, dominio: fila.dominio } : null);
}

export function consultarDocumentosLegalesRegistro() {
  return consultarListaPublica(cliente => cliente.from('documentos_legales_registro')
    .select('id,clave,version,url').order('clave').order('version').order('id'), fila => {
    const claves = new Set(['TERMINOS_CONDICIONES', 'POLITICA_PRIVACIDAD']);
    if (!esId(fila?.id) || !claves.has(fila.clave) || !texto(fila.version)
      || fila.version.length > 40 || /[\u0000-\u001f\u007f]/u.test(fila.version)
      || typeof fila.url !== 'string' || fila.url.length > 2048 || fila.url.trim() !== fila.url
      || !/^https:\/\//i.test(fila.url)) return null;
    try {
      const url = new URL(fila.url, globalThis.location?.origin ?? 'https://campusloop.invalid');
      if (url.protocol !== 'https:' || url.username || url.password) return null;
    } catch { return null; }
    return { id: fila.id, clave: fila.clave, version: fila.version, url: fila.url };
  }).then(resultado => {
    if (!resultado?.ok) return resultado;
    const claves = resultado.datos.map(documento => documento.clave);
    if (new Set(claves).size !== claves.length) return errorServidor();
    return resultado;
  });
}
