import { consultarCatalogoConToken } from '../../../js/articulos.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const correcto = datos => ({ ok: true, datos, error: null });
const error = codigo => ({ ok: false, datos: null, error: { codigo } });

function entornoValido(env) {
  if (typeof env?.SUPABASE_URL !== 'string'
    || !/^sb_publishable_[A-Za-z0-9_-]{16,256}$/.test(env?.SUPABASE_PUBLISHABLE_KEY ?? '')) return null;
  try {
    const url = new URL(env.SUPABASE_URL);
    return url.protocol === 'https:' && url.href === `${url.origin}/` ? url.origin : null;
  } catch { return null; }
}

async function jsonLimitado(response, signal, maximo = 65536) {
  const longitud = response.headers.get('content-length');
  if (longitud !== null && (!/^\d+$/.test(longitud) || Number(longitud) > maximo)) return null;
  const reader = response.body?.getReader();
  if (!reader) return null;
  const partes = [];
  let bytes = 0;
  try {
    while (true) {
      if (signal?.aborted) return null;
      const parte = await reader.read();
      if (parte.done) break;
      bytes += parte.value.byteLength;
      if (bytes > maximo) { void reader.cancel().catch(() => {}); return null; }
      partes.push(Buffer.from(parte.value));
    }
    return JSON.parse(Buffer.concat(partes, bytes).toString('utf8'));
  } catch { return null; }
  finally { if (!signal?.aborted) reader.releaseLock(); }
}

function crearRest({ env, actor, token, signal, fetchImpl, solicitudId }) {
  const base = entornoValido(env);
  if (!base || !UUID.test(actor ?? '') || typeof token !== 'string' || !token.trim()) return null;
  const diagnosticar = (ruta, status) => {
    const etapa = ruta.startsWith('rpc/reservar_cuota_ia_tb4') ? 'cuotas'
      : /^(?:categorias|universidades|campus)\?/.test(ruta) ? 'directorios' : 'herramientas';
    if (UUID.test(solicitudId ?? '')) console.warn(JSON.stringify({ etapa, codigoHttp: status, solicitudId }));
  };
  return async (ruta, { metodo = 'GET', cuerpo, maximo = 65536, signal: requestSignal } = {}) => {
    const activeSignal = requestSignal ?? signal;
    if (activeSignal?.aborted) return { ok: false, status: 0, datos: null };
    let response;
    try {
      response = await fetchImpl(`${base}/rest/v1/${ruta}`, {
        method: metodo, redirect: 'error', signal: activeSignal,
        headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, authorization: `Bearer ${token}`,
          accept: 'application/json', ...(cuerpo === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
      });
    } catch { diagnosticar(ruta, 0); return { ok: false, status: 0, datos: null }; }
    if (!response.ok) { diagnosticar(ruta, response.status); void response.body?.cancel().catch(() => {}); return { ok: false, status: response.status, datos: null }; }
    const datos = await jsonLimitado(response, activeSignal, maximo);
    if (datos === null) diagnosticar(ruta, 502);
    return datos === null ? { ok: false, status: 502, datos: null } : { ok: true, status: response.status, datos };
  };
}

export async function reservarCuotaIa({ env = process.env, actor, solicitudId, operacion, token, signal,
  fetchImpl = globalThis.fetch } = {}) {
  if (!UUID.test(actor ?? '') || !UUID.test(solicitudId ?? '') || !['AGENTE', 'ASISTENTE'].includes(operacion)) return null;
  const rest = crearRest({ env, actor, token, signal, fetchImpl, solicitudId });
  if (!rest) return null;
  const r = await rest('rpc/reservar_cuota_ia_tb4', { metodo: 'POST', cuerpo: {
    p_solicitud_id: solicitudId, p_actor_esperado: actor, p_operacion: operacion,
  }, maximo: 4096 });
  const d = r.datos;
  if (!r.ok || !d || typeof d.permitida !== 'boolean' || typeof d.nueva !== 'boolean'
    || d.reservaId !== solicitudId.toLowerCase()) return null;
  return { permitida: d.permitida, nueva: d.nueva, reservaId: d.reservaId };
}

export async function consultarVendedorAutorizado({ env = process.env, actor, token, signal, solicitudId,
  fetchImpl = globalThis.fetch } = {}) {
  if (!UUID.test(actor ?? '')) return null;
  const rest = crearRest({ env, actor, token, signal, fetchImpl, solicitudId });
  if (!rest) return null;
  const r = await rest('rpc/consultar_estado_vendedor_tb4', { metodo: 'POST', cuerpo: { p_actor_esperado: actor }, maximo: 4096 });
  if (!r.ok || r.datos?.actorId !== actor.toLowerCase()
    || !['APROBADO', 'PENDIENTE', 'RECHAZADO', 'NO_SOLICITADO'].includes(r.datos?.estado)) return null;
  return { vendedorActivado: r.datos.estado === 'APROBADO', estado: r.datos.estado };
}

export async function crearServiciosAutorizados({ env = process.env, actor, token, signal, solicitudId,
  fetchImpl = globalThis.fetch } = {}) {
  const rest = crearRest({ env, actor, token, signal, fetchImpl, solicitudId });
  if (!rest) return null;
  const catalogos = await Promise.all([
    rest('categorias?select=id,nombre&order=nombre.asc,id.asc&limit=100'),
    rest('universidades?select=id,nombre,sigla&limit=100'),
    rest(`perfiles?select=campus_id&id=eq.${actor}&limit=1`),
  ]);
  if (catalogos.some(r => !r.ok || !Array.isArray(r.datos))) return null;
  const categorias = catalogos[0].datos.filter(r => r && typeof r === 'object'
    && typeof r.id === 'string' && UUID.test(r.id) && typeof r.nombre === 'string');
  const categoriasPermitidas = categorias.map(r => r.id.toLowerCase());
  const universidadesPermitidas = catalogos[1].datos
    .map(r => r && typeof r === 'object' && typeof r.id === 'string' ? r.id : null)
    .filter(id => id !== null && UUID.test(id)).map(id => id.toLowerCase());
  const perfil = catalogos[2].datos.length === 1 ? catalogos[2].datos[0] : null;
  let campusPermitidos = [], campusVendedorPermitidos = [], campusPublicos = [];
  const campusActivos = await rest('campus?select=id,nombre,universidad_id&order=nombre.asc,id.asc&limit=200');
  if (!campusActivos.ok || !Array.isArray(campusActivos.datos)) return null;
  const campusValidos = campusActivos.datos.filter(r => r && typeof r === 'object'
    && typeof r.id === 'string' && UUID.test(r.id)
    && typeof r.universidad_id === 'string' && UUID.test(r.universidad_id));
  campusPermitidos = campusValidos.filter(r => universidadesPermitidas.includes(r.universidad_id.toLowerCase()))
    .map(r => ({ id: r.id.toLowerCase(), universidadId: r.universidad_id.toLowerCase() }));
  if (typeof perfil?.campus_id === 'string' && UUID.test(perfil.campus_id)) {
    const campusActual = campusValidos.find(r => r.id.toLowerCase() === perfil.campus_id.toLowerCase()
      && universidadesPermitidas.includes(r.universidad_id.toLowerCase()));
    if (campusActual) {
      campusVendedorPermitidos = campusPermitidos.filter(r => r.universidadId === campusActual.universidad_id.toLowerCase());
      campusPublicos = campusValidos.filter(r => typeof r.nombre === 'string'
        && r.universidad_id.toLowerCase() === campusActual.universidad_id.toLowerCase())
      .map(r => ({ id: r.id.toLowerCase(), nombre: r.nombre }));
    }
  }
  const opcionesPublicacion = { categorias: categorias.map(r => ({ id: r.id.toLowerCase(), nombre: r.nombre })),
    campus: campusPublicos };
  return {
    categoriasPermitidas, universidadesPermitidas, campusPermitidos, campusVendedorPermitidos, opcionesPublicacion,
    opcionesBusqueda: { categorias: opcionesPublicacion.categorias,
      universidades: catalogos[1].datos.filter(r => UUID.test(r?.id ?? '') && typeof r.nombre === 'string')
        .map(r => ({ id: r.id.toLowerCase(), nombre: r.nombre, sigla: typeof r.sigla === 'string' ? r.sigla : '' })),
      campus: campusValidos.filter(r => typeof r.nombre === 'string')
        .map(r => ({ id: r.id.toLowerCase(), nombre: r.nombre, universidadId: r.universidad_id.toLowerCase() })) },
    campusPropioId: typeof perfil?.campus_id === 'string' && UUID.test(perfil.campus_id)
      && campusVendedorPermitidos.some(c => c.id === perfil.campus_id.toLowerCase())
      ? perfil.campus_id.toLowerCase() : null,
    consultarCatalogo: (filtros, opciones = {}) => consultarCatalogoConToken(filtros, {
      token, signal: opciones.signal ?? signal,
      configuracion: { supabaseUrl: env.SUPABASE_URL, supabasePublishableKey: env.SUPABASE_PUBLISHABLE_KEY },
      fetchImpl,
    }),
    consultarMisReservas: async (actorSolicitado, opciones = {}) => {
      if (actorSolicitado !== actor) return error('NO_AUTORIZADO');
      const f = opciones.signal ?? signal;
      const ruta = `reservas?select=id,articulo_id,comprador_id,vendedor_id,estado,actualizado_en&or=(comprador_id.eq.${actor},vendedor_id.eq.${actor})&order=creado_en.desc,id.desc&limit=24`;
      const r = await rest(ruta, { signal: f });
      if (f?.aborted) return error('CANCELADA');
      if (!r.ok) return error(r.status === 401 || r.status === 403 ? 'NO_AUTORIZADO' : 'SERVIDOR');
      if (!Array.isArray(r.datos) || r.datos.length > 24
        || r.datos.some(x => !UUID.test(x?.id ?? '') || !UUID.test(x?.articulo_id ?? '')
          || ![x.comprador_id, x.vendedor_id].every(id => UUID.test(id ?? ''))
          || ![x.comprador_id, x.vendedor_id].includes(actor)
          || !['pendiente', 'confirmada', 'cancelada', 'rechazada', 'expirada', 'completada'].includes(x.estado)
          || typeof x.actualizado_en !== 'string' || !Number.isFinite(Date.parse(x.actualizado_en)))) return error('RESPUESTA_INVALIDA');
      const ids = [...new Set(r.datos.map(x => x.articulo_id.toLowerCase()))];
      const articulos = ids.length ? await rest(`articulos?select=id,titulo,precio_centimos&id=in.(${ids.join(',')})&limit=24`, { signal: f })
        : { ok: true, datos: [] };
      if (f?.aborted) return error('CANCELADA');
      if (!articulos.ok || !Array.isArray(articulos.datos)
        || articulos.datos.some(a => !UUID.test(a?.id ?? '') || typeof a.titulo !== 'string'
          || !Number.isSafeInteger(Number(a.precio_centimos)) || Number(a.precio_centimos) < 0)) return error('SERVIDOR');
      const titulos = new Map(articulos.datos.map(a => [a.id.toLowerCase(), a]));
      return correcto(r.datos.map(x => {
        const articulo = titulos.get(x.articulo_id.toLowerCase());
        return { id: x.id.toLowerCase(), titulo: articulo?.titulo ?? null,
          precioCentimos: articulo ? Number(articulo.precio_centimos) : null,
          estado: x.estado, rol: x.comprador_id === actor ? 'comprador' : 'vendedor', fecha: x.actualizado_en,
          enlace: `/pages/reservas/reservas.html?reservaId=${x.id.toLowerCase()}` };
      }));
    },
    consultarEstadoVendedor: async (actorSolicitado, opciones = {}) => {
      if (actorSolicitado !== actor) return error('NO_AUTORIZADO');
      const f = opciones.signal ?? signal;
      if (f?.aborted) return error('CANCELADA');
      const estado = await consultarVendedorAutorizado({ env, actor, token, signal: f, fetchImpl, solicitudId });
      if (f?.aborted) return error('CANCELADA');
      return estado ? correcto(estado) : error('SERVIDOR');
    },
    consultarMiCuenta: async (actorSolicitado, opciones = {}) => {
      if (actorSolicitado !== actor) return error('NO_AUTORIZADO');
      const f = opciones.signal ?? signal;
      if (f?.aborted) return error('CANCELADA');
      const perfil = await rest(`perfiles?select=nombre_visible,campus_id&id=eq.${actor}&limit=1`, { signal: f });
      if (f?.aborted) return error('CANCELADA');
      if (!perfil.ok || !Array.isArray(perfil.datos) || perfil.datos.length !== 1) return error('SERVIDOR');
      const p = perfil.datos[0];
      let campus = null, universidad = null;
      if (UUID.test(p.campus_id ?? '')) {
        const c = await rest(`campus?select=nombre,universidad_id&id=eq.${p.campus_id}&limit=1`, { signal: f });
        if (f?.aborted) return error('CANCELADA');
        if (!c.ok || !Array.isArray(c.datos) || c.datos.length !== 1) return error('SERVIDOR');
        campus = c.datos[0].nombre;
        const u = await rest(`universidades?select=nombre&id=eq.${c.datos[0].universidad_id}&limit=1`, { signal: f });
        if (f?.aborted) return error('CANCELADA');
        if (!u.ok || !Array.isArray(u.datos) || u.datos.length !== 1) return error('SERVIDOR');
        universidad = u.datos[0].nombre;
      }
      const vendedor = await consultarVendedorAutorizado({ env, actor, token, signal: f, fetchImpl, solicitudId });
      if (f?.aborted) return error('CANCELADA');
      if (!vendedor) return error('SERVIDOR');
      const datos = { nombre: typeof p.nombre_visible === 'string' ? p.nombre_visible : null,
        universidad, campus, estadoVendedor: vendedor.estado };
      return correcto(datos);
    },
    consultarPublicacionesPropias: async (actorSolicitado, opciones = {}) => {
      if (actorSolicitado !== actor) return error('NO_AUTORIZADO');
      const f = opciones.signal ?? signal;
      if (f?.aborted) return error('CANCELADA');
      const r = await rest(`articulos?select=id,titulo,precio_centimos,estado,creado_en&vendedor_id=eq.${actor}&eliminado_en=is.null&order=creado_en.desc,id.desc&limit=24`, { signal: f });
      if (f?.aborted) return error('CANCELADA');
      if (!r.ok || !Array.isArray(r.datos) || r.datos.length > 24
        || r.datos.some(x => !UUID.test(x?.id ?? '') || typeof x.titulo !== 'string'
          || !Number.isSafeInteger(Number(x.precio_centimos)) || !['disponible', 'reservado', 'vendido'].includes(x.estado))) return error('SERVIDOR');
      return correcto(r.datos.map(x => ({ id: x.id.toLowerCase(), titulo: x.titulo,
        precioCentimos: Number(x.precio_centimos), moneda: 'PEN', estado: x.estado })));
    },
  };
}
