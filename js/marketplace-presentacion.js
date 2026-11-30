import { adaptarArticulo, crearRutaDetalle, crearTarjeta } from './catalogo.js';
import { consultarCategorias, consultarCampus, consultarUniversidades } from './directorios.js';
import { resolverFotoPrivada } from './operaciones-tb4.js';
import { CONFIGURACION_PUBLICA, validarConfiguracionPublica } from './config-publica.js';

export const UUID_MARKETPLACE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function cargarPresentacionMarketplace() {
  const [categorias, universidades, configuracion] = await Promise.all([
    consultarCategorias(), consultarUniversidades(), Promise.resolve(validarConfiguracionPublica(CONFIGURACION_PUBLICA)),
  ]);
  const listasCampus = universidades?.ok
    ? await Promise.all(universidades.datos.map(universidad => consultarCampus(universidad.id))) : [];
  const mapaUniversidades = new Map(universidades?.ok ? universidades.datos.map(item => [item.id, item]) : []);
  const campus = listasCampus.flatMap(resultado => resultado?.ok ? resultado.datos : []);
  const mapaCampus = new Map(campus.map(item => [item.id, item]));
  const mapaCategorias = new Map(categorias?.ok ? categorias.datos.map(item => [item.id, item.nombre]) : []);
  return {
    origenesImagen: configuracion.ok ? [configuracion.datos.supabaseUrl] : [],
    configuracionOk: configuracion.ok,
    categoriasOk: Boolean(categorias?.ok),
    campusOk: Boolean(universidades?.ok && listasCampus.every(resultado => resultado?.ok)),
    mapaCategorias,
    mapaCampus,
    mapaUniversidades,
  };
}

export function textoCampus(campusId, contexto) {
  const campus = contexto?.mapaCampus?.get(campusId);
  const universidad = campus && contexto.mapaUniversidades.get(campus.universidadId);
  if (!campus || !universidad) return 'Campus no disponible';
  const institucion = universidad.sigla || universidad.nombre;
  return [institucion, campus.nombre, campus.distrito, campus.ciudad].filter(Boolean).join(' · ');
}

export async function crearTarjetaMarketplace(documento, articulo, contexto, { clase = '', vendedorTexto = '' } = {}, signal) {
  const privada = articulo.imagen?.acceso === 'privado';
  signal?.throwIfAborted();
  const datosPresentacion = { ...articulo,
    categoriaNombre: contexto.mapaCategorias.get(articulo.categoriaId) || 'Categoría no disponible',
    ubicacionTexto: textoCampus(articulo.campusId, contexto),
    vendedorNombre: vendedorTexto || null,
  };
  const opcionesFoto = { origenesImagen: contexto.origenesImagen };
  const vista = adaptarArticulo(datosPresentacion, opcionesFoto);
  const tarjeta = crearTarjeta(documento, { ...vista, detalle: crearRutaDetalle(articulo.id, 'id') });
  if (!tarjeta) throw new TypeError('No se pudo presentar el artículo.');
  if (clase) tarjeta.classList.add(clase);
  if (privada) {
    const media = tarjeta.querySelector('.product-card-media');
    const placeholder = media?.firstElementChild;
    if (placeholder?.classList.contains('explore-photo-empty')) placeholder.textContent = 'Cargando fotografía…';
    void resolverFotoPrivada(articulo.id, { signal, versionFoto: articulo.imagen.ruta }).then(firma => {
      if (signal?.aborted) return;
      const conFirma = adaptarArticulo(datosPresentacion, { ...opcionesFoto,
        presentacionPrivada: firma?.ok ? firma.datos : null });
      const foto = conFirma.foto;
      const actual = media?.firstElementChild;
      if (!foto) {
        if (actual?.classList.contains('explore-photo-empty')) actual.textContent = 'Fotografía no disponible';
        return;
      }
      if (!actual?.classList.contains('explore-photo-empty')) return;
      const img = documento.createElement('img');
      img.src = foto.url; img.alt = foto.alt; img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => {
        const vacio = documento.createElement('div'); vacio.className = 'explore-photo-empty'; vacio.textContent = 'Fotografía no disponible';
        img.replaceWith(vacio);
      }, { once: true });
      actual.replaceWith(img);
    }).catch(() => {
      if (!signal?.aborted && placeholder?.isConnected) placeholder.textContent = 'Fotografía no disponible';
    });
  }
  return tarjeta;
}
