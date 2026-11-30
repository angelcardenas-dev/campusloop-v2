import test from 'node:test';
import assert from 'node:assert/strict';
import { clasificarIntencionAgente, continuarBusquedaAgente, descartarPreparacionGuardadaAgente,
  filtrosBusquedaAgente } from '../js/agente-herramientas.js';
import { validarResultado } from '../js/agente-cliente.js';
import { consultarCatalogoConToken } from '../js/articulos.js';
import { crearHandlerAgente } from '../netlify/functions/agente.mjs';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ARTICULO = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CATEGORIA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CAMPUS = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const UNIVERSIDAD = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const RESERVA = '11111111-1111-4111-8111-111111111111';
const SOLICITUD = '22222222-2222-4222-8222-222222222222';
const bien = datos => ({ ok: true, datos, error: null });
const fallo = codigo => ({ ok: false, datos: null, error: { codigo } });
const articulo = { id: ARTICULO, titulo: 'Libro de Física Universitaria', precioCentimos: 7000,
  moneda: 'PEN', estado: 'disponible' };
const opcionesBusqueda = { categorias: [{ id: CATEGORIA, nombre: 'Académico' }],
  universidades: [{ id: UNIVERSIDAD, nombre: 'Universidad de prueba', sigla: 'UP' }],
  campus: [{ id: CAMPUS, universidadId: UNIVERSIDAD, nombre: 'Campus Norte' }] };

function preparar({ errorCatalogo = false, modelo } = {}) {
  const consultas = [], modelos = [];
  const llamadas = { cuenta: [], publicaciones: [], vendedor: [], reservas: [] };
  const handler = crearHandlerAgente({ env: { IA_HABILITADA: 'true' }, origenPermitido: 'https://campusloop.test',
    verificarUsuario: async ({ token }) => ({ ok: true, actor: token === 'cuenta-b' ? B : A }),
    reservarCuota: async () => ({ permitida: true, nueva: true }),
    proveedor: { completar: async args => { modelos.push(args); return modelo?.(args)
      ?? { ok: true, mensaje: { content: 'Respuesta general.', tool_calls: [] } }; } },
    crearServiciosAutorizados: async ({ actor }) => ({
      categoriasPermitidas: [CATEGORIA], universidadesPermitidas: [UNIVERSIDAD],
      campusPermitidos: [{ id: CAMPUS, universidadId: UNIVERSIDAD }],
      campusVendedorPermitidos: [{ id: CAMPUS, universidadId: UNIVERSIDAD }], campusPropioId: CAMPUS,
      opcionesBusqueda, opcionesPublicacion: { categorias: opcionesBusqueda.categorias,
        campus: [{ id: CAMPUS, nombre: 'Campus Norte' }] },
      consultarCatalogo: async filtros => { consultas.push({ actor, filtros }); return errorCatalogo ? fallo('SERVICIO') : bien([articulo]); },
      consultarMiCuenta: async id => { llamadas.cuenta.push(id); return bien({ nombre: id === A ? 'Ana' : 'Beatriz', universidad: null,
        campus: id === A ? 'Campus Norte' : null, estadoVendedor: 'APROBADO' }); },
      consultarPublicacionesPropias: async id => { llamadas.publicaciones.push(id); return bien(id === A ? [articulo] : []); },
      consultarMisReservas: async id => { llamadas.reservas.push(id); return bien([{ id: RESERVA, titulo: id === A ? articulo.titulo : null,
        precioCentimos: id === A ? 7000 : null, estado: 'pendiente', rol: 'comprador',
        fecha: '2026-11-29T10:00:00Z', enlace: `/pages/reservas/reservas.html?reservaId=${RESERVA}` }]); },
      consultarEstadoVendedor: async () => { llamadas.vendedor.push(actor); return bien({ vendedorActivado: true, estado: 'APROBADO' }); },
    }),
  });
  const enviar = async (mensaje, { actor = A, contexto = [] } = {}) => {
    const request = new Request('https://campusloop.test/api/agente', { method: 'POST',
      headers: { origin: 'https://campusloop.test', 'content-type': 'application/json',
        authorization: `Bearer ${actor === B ? 'cuenta-b' : 'cuenta-a'}` },
      body: JSON.stringify({ schemaVersion: 1, solicitudId: SOLICITUD, mensaje, contexto }) });
    const response = await handler(request);
    return { status: response.status, body: await response.json() };
  };
  return { enviar, consultas, modelos, llamadas };
}

test('búsqueda de calculadoras entre S/ 50 y S/ 100 conserva filtros abiertos', async () => {
  const e = preparar(); const r = await e.enviar('Busca calculadoras entre S/ 50 y S/ 100');
  assert.equal(r.status, 200); assert.equal(r.body.datos.tipo, 'resultado_catalogo');
  assert.equal(e.consultas[0].filtros.busqueda, 'calculadora');
  assert.equal(e.consultas[0].filtros.precioMinimoCentimos, 5000);
  assert.equal(e.consultas[0].filtros.precioMaximoCentimos, 10000);
  assert.deepEqual(e.consultas[0].filtros.categorias, []);
  assert.equal(e.consultas[0].filtros.campus, ''); assert.equal(e.modelos.length, 0);
});

test('las frases reales de producción envían términos limpios y filtros explícitos al catálogo', async () => {
  const casos = [
    ['busco una calculadora, sin categoria, sin campus en particular, rango de precio s/ 50 a s/ 100',
      { busqueda: 'calculadora', precioMinimoCentimos: 5000, precioMaximoCentimos: 10000 }],
    ['estoy buscando un libro de fisica universitaria, sin preferencias de categoria, precio, estado, condicion',
      { busqueda: 'libro de fisica universitaria', precioMinimoCentimos: null, precioMaximoCentimos: null }],
    ['que articulos existen en Explorar?', { busqueda: '', precioMinimoCentimos: null, precioMaximoCentimos: null }],
    ['quiero buscar calculadoras en el catalogo', { busqueda: 'calculadora', precioMinimoCentimos: null, precioMaximoCentimos: null }],
    ['En explorar veo una calculadora de S/ 70 publicado por Matias',
      { busqueda: 'calculadora', precioMinimoCentimos: 7000, precioMaximoCentimos: 7000 }],
  ];
  for (const [mensaje, esperado] of casos) {
    const e = preparar(); const r = await e.enviar(mensaje);
    assert.equal(r.status, 200, mensaje);
    assert.equal(e.consultas.length, 1, mensaje);
    const f = e.consultas[0].filtros;
    for (const [clave, valor] of Object.entries(esperado)) assert.equal(f[clave], valor, `${mensaje}: ${clave}`);
    assert.deepEqual(f.categorias, []); assert.equal(f.universidad, ''); assert.equal(f.campus, '');
    assert.deepEqual(f.estados, []); assert.deepEqual(f.condiciones, []);
    assert.equal(e.modelos.length, 0);
  }
});

test('las variaciones de condición aplican filtros estructurados y salen del término de búsqueda', async () => {
  for (const [mensaje, condicion] of [
    ['Busca calculadoras en buen estado', 'buen_estado'],
    ['Busca calculadoras como nuevas', 'como_nuevo'],
    ['Busca calculadoras usadas', 'usado'],
    ['Busca calculadoras usadas', 'usado'],
  ]) {
    const e = preparar(); const r = await e.enviar(mensaje);
    assert.equal(r.status, 200);
    assert.equal(e.consultas[0].filtros.busqueda, 'calculadora');
    assert.deepEqual(e.consultas[0].filtros.condiciones, [condicion]);
  }
  const singularFemenino = filtrosBusquedaAgente('Busca calculadoras como nueva');
  assert.deepEqual(singularFemenino.condiciones, ['como_nuevo']);
  assert.equal(singularFemenino.busqueda, 'calculadora');
});

test('tres turnos de búsqueda conservan el producto y añaden precio sin arrastrar una venta', async () => {
  const e = preparar(); let contextoBusqueda = [];
  for (const mensaje of ['Busca calculadoras.', 'Entre 50 y 100 soles.', 'Sin preferencias de campus.']) {
    assert.equal(clasificarIntencionAgente(mensaje, { busquedaActiva: contextoBusqueda.length > 0,
      preparacionActiva: true, pausada: true }), 'busqueda');
    contextoBusqueda = continuarBusquedaAgente(contextoBusqueda, mensaje);
    const r = await e.enviar(contextoBusqueda.join(' '), { contexto: [{ role: 'user', content: 'Quiero vender un libro.' }] });
    assert.equal(r.status, 200);
    assert.equal(e.consultas.at(-1).filtros.busqueda, 'calculadora');
  }
  assert.equal(e.consultas.at(-1).filtros.precioMinimoCentimos, 5000);
  assert.equal(e.consultas.at(-1).filtros.precioMaximoCentimos, 10000);
  assert.deepEqual(e.consultas.at(-1).filtros.categorias, []);
  assert.equal(e.consultas.at(-1).filtros.campus, '');
  assert.equal(e.modelos.length, 0);
});

test('los filtros nuevos reemplazan el valor previo y limpian los filtros que el usuario abre', async () => {
  let turns = ['Busca calculadoras entre 50 y 100 soles.'];
  turns = continuarBusquedaAgente(turns, 'Entre 70 y 90 soles.');
  let filtros = filtrosBusquedaAgente(turns.join(' '));
  assert.equal(filtros.busqueda, 'calculadora');
  assert.equal(filtros.precioMinimoCentimos, 7000);
  assert.equal(filtros.precioMaximoCentimos, 9000);
  const rangoEfectivo = preparar(); await rangoEfectivo.enviar(turns.join(' '));
  assert.equal(rangoEfectivo.consultas[0].filtros.precioMinimoCentimos, 7000);
  assert.equal(rangoEfectivo.consultas[0].filtros.precioMaximoCentimos, 9000);

  turns = continuarBusquedaAgente(turns, 'Hasta S/ 80.');
  filtros = filtrosBusquedaAgente(turns.join(' '));
  assert.equal(filtros.precioMinimoCentimos, null);
  assert.equal(filtros.precioMaximoCentimos, 8000);
  const hastaEfectivo = preparar(); await hastaEfectivo.enviar(turns.join(' '));
  assert.equal(hastaEfectivo.consultas[0].filtros.precioMaximoCentimos, 8000);
  turns = continuarBusquedaAgente(turns, 'Sin preferencias de precio.');
  filtros = filtrosBusquedaAgente(turns.join(' '));
  assert.equal(filtros.precioMinimoCentimos, null);
  assert.equal(filtros.precioMaximoCentimos, null);
  const precioAbierto = preparar(); await precioAbierto.enviar(turns.join(' '));
  assert.equal(precioAbierto.consultas[0].filtros.precioMinimoCentimos, null);
  assert.equal(precioAbierto.consultas[0].filtros.precioMaximoCentimos, null);

  turns = continuarBusquedaAgente(turns, 'Sin preferencias de campus.');
  filtros = filtrosBusquedaAgente(turns.join(' '));
  assert.equal(filtros.busqueda, 'calculadora');
  assert.equal(filtros.campus, '');

  turns = ['Busca calculadoras como nuevas.'];
  turns = continuarBusquedaAgente(turns, 'Cambia la condición a usado.');
  filtros = filtrosBusquedaAgente(turns.join(' '));
  assert.equal(filtros.busqueda, 'calculadora');
  assert.deepEqual(filtros.condiciones, ['usado']);
  const condicionEfectiva = preparar(); await condicionEfectiva.enviar(turns.join(' '));
  assert.deepEqual(condicionEfectiva.consultas[0].filtros.condiciones, ['usado']);
});

test('consulta general y libro de física consultan el catálogo sin inventar filtros', async () => {
  const e = preparar();
  const general = await e.enviar('Consulta general del catálogo');
  assert.equal(general.status, 200); assert.equal(e.consultas[0].filtros.busqueda, '');
  const libro = await e.enviar('Busca libros de física universitaria');
  assert.equal(libro.status, 200);
  assert.equal(e.consultas[1].filtros.busqueda, 'libro de física universitaria');
  assert.equal(libro.body.datos.articulos[0].titulo, articulo.titulo);
  assert.equal(e.modelos.length, 0);
});

test('una búsqueda compleja requiere filtros validados y nunca acepta un vacío inventado por el modelo', async () => {
  const filtros = { busqueda: 'calculadora', categorias: [], universidad: '', campus: '',
    estados: [], condiciones: ['nuevo'], precioMinimoCentimos: null,
    precioMaximoCentimos: 10000, orden: 'recientes' };
  const conHerramienta = preparar({ modelo: () => ({ ok: true, mensaje: { content: null,
    tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'buscar_articulos',
      arguments: JSON.stringify(filtros) } }] } }) });
  const frase = 'Busca calculadoras que cuesten menos de S/ 100 y sean nuevas';
  const r = await conHerramienta.enviar(frase);
  assert.equal(r.status, 200); assert.equal(r.body.datos.tipo, 'resultado_catalogo');
  assert.deepEqual(conHerramienta.consultas[0].filtros, filtros);
  assert.deepEqual(conHerramienta.modelos[0].herramientas.map(h => h.function.name), ['buscar_articulos']);
  const sinHerramienta = preparar({ modelo: () => ({ ok: true,
    mensaje: { content: 'No hay resultados.', tool_calls: [] } }) });
  const respuestaSinConsulta = await sinHerramienta.enviar(frase);
  assert.notEqual(respuestaSinConsulta.status, 200);
  assert.equal(sinHerramienta.consultas.length, 0);
});

test('búsqueda posterior a una venta antigua no altera el precio de publicación', async () => {
  const e = preparar();
  const contexto = [{ role: 'user', content: 'Quiero publicar una calculadora a 80 soles.' }];
  const r = await e.enviar('Existe una calculadora de S/ 70 en Explorar', { contexto });
  assert.equal(r.status, 200); assert.equal(e.consultas[0].filtros.precioMinimoCentimos, 7000);
  assert.equal(e.consultas[0].filtros.precioMaximoCentimos, 7000);
  assert.equal(clasificarIntencionAgente('Existe una calculadora de S/ 70 en Explorar', { preparacionActiva: true }), 'busqueda');
  assert.equal(e.modelos.length, 0);
});

test('cancelar o informar una publicación manual no reactiva la venta en una búsqueda posterior', async () => {
  const e = preparar();
  for (const frase of ['No quiero publicar', 'Cierra la publicación', 'Ya hice la publicación manualmente']) {
    assert.equal(clasificarIntencionAgente(frase, { preparacionActiva: true }), 'cancelar_publicacion');
    const r = await e.enviar(frase); assert.equal(r.status, 200);
    assert.match(r.body.datos.mensaje, /descartó la preparación/);
  }
  const r = await e.enviar('Busca calculadoras', { contexto: [{ role: 'user', content: 'Quiero vender una calculadora' }] });
  assert.equal(r.status, 200); assert.equal(e.consultas.length, 1); assert.equal(e.modelos.length, 0);
});

test('la cancelación borra la preparación de la sesión correcta y conserva la de otra cuenta', () => {
  const clave = 'campusloop.agente.preparacion.v1';
  const datos = new Map([[clave, JSON.stringify({ actor: A, sesion: SOLICITUD,
    vence: Date.now() + 10000, datos: { producto: 'Calculadora' } })]]);
  const storage = { getItem: k => datos.get(k) ?? null, removeItem: k => datos.delete(k) };
  assert.equal(descartarPreparacionGuardadaAgente(storage, B, SOLICITUD), false);
  assert.equal(datos.has(clave), true);
  assert.equal(descartarPreparacionGuardadaAgente(storage, A, SOLICITUD), true);
  assert.equal(datos.has(clave), false);
});

test('consultas propias naturales devuelven datos de cada actor sin acudir al modelo', async () => {
  const e = preparar({ modelo: () => ({ ok: true, mensaje: { content: 'Paulo Valdez tiene dos publicaciones.', tool_calls: [] } }) });
  for (const frase of ['¿Cómo me llamo?', '¿Cuál es mi nombre?', 'Usa la herramienta de consulta de cuenta y dime cómo me llamo', 'Dime información de mi cuenta', '¿Quién soy?']) {
    const r = await e.enviar(frase); assert.equal(r.body.datos.cuenta.nombre, 'Ana');
  }
  for (const frase of ['¿Puedes ver mis publicaciones activas?', 'Revisa mis publicaciones existentes', '¿Qué artículos he publicado?', '¿Qué artículos tengo publicados?', '¿Qué productos he publicado?', '¿Qué publicaciones tengo?', '¿Qué artículos estoy vendiendo?', '¿Cuáles son mis publicaciones?', '¿Qué productos tengo en venta?', '¿Cuántos artículos he publicado?', '¿Cuántas publicaciones tengo?']) {
    const r = await e.enviar(frase); assert.equal(r.body.datos.tipo, 'publicaciones_propias');
    assert.equal(r.body.datos.articulos.length, 1);
  }
  for (const frase of ['Consulta mis reservas', '¿Tengo reservas pendientes?', '¿Cuántas reservas tengo?']) {
    const r = await e.enviar(frase); assert.equal(r.body.datos.tipo, 'resultado_titular');
  }
  assert.equal((await e.enviar('¿Tengo perfil vendedor?')).body.datos.tipo, 'estado_vendedor');
  assert.equal((await e.enviar('¿Cuál es mi campus?')).body.datos.tipo, 'cuenta_propietaria');
  assert.equal(clasificarIntencionAgente('Usa la herramienta de consulta de cuenta y dime cómo me llamo'), 'consulta_propia');
  assert.equal((await e.enviar('¿Cómo me llamo?', { actor: B })).body.datos.cuenta.nombre, 'Beatriz');
  assert.equal((await e.enviar('Revisa mis publicaciones existentes', { actor: B })).body.datos.articulos.length, 0);
  assert.equal(e.modelos.length, 0);
});

test('una respuesta libre sin herramienta no puede afirmar datos privados inventados', async () => {
  const e = preparar({ modelo: () => ({ ok: true,
    mensaje: { content: '**Tu nombre:** Paulo Valdez\\n**Campus asignado:** Villa\\n**Tus publicaciones activas:** Libro de programación en Python.', tool_calls: [] } }) });
  const r = await e.enviar('Háblame de CampusLoop');
  assert.notEqual(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.equal(e.consultas.length, 0);
});

test('publicar prevalece sobre la referencia incidental a mi campus', () => {
  assert.equal(clasificarIntencionAgente('Quiero publicar un libro en mi campus'), 'publicacion');
});

test('el handler preserva la intención explícita antes de ejecutar consultas directas', async () => {
  const respuestaBusqueda = () => ({ ok: true, mensaje: { content: null, tool_calls: [{ id: 'call_busqueda',
    type: 'function', function: { name: 'buscar_articulos', arguments: JSON.stringify({ busqueda: 'calculadora',
      categorias: [], universidad: '', campus: CAMPUS, estados: [], condiciones: [],
      precioMinimoCentimos: null, precioMaximoCentimos: null, orden: 'recientes' }) } }] } });

  for (const mensaje of ['Quiero publicar una calculadora en mi campus', 'Quiero publicar un libro en mi campus']) {
    const e = preparar({ modelo: () => ({ ok: true, mensaje: { content: 'Empecemos a preparar la publicación.', tool_calls: [] } }) });
    const r = await e.enviar(mensaje);
    assert.equal(r.status, 200, mensaje);
    assert.notEqual(r.body.datos.tipo, 'cuenta_propietaria', mensaje);
    assert.deepEqual(e.llamadas.vendedor, [A], mensaje);
    assert.deepEqual(e.llamadas.cuenta, [], mensaje);
    assert.equal(e.modelos.length, 1, mensaje);
  }

  const busqueda = preparar({ modelo: respuestaBusqueda });
  const resultadoBusqueda = await busqueda.enviar('Busca calculadoras en mi campus');
  assert.equal(resultadoBusqueda.status, 200);
  assert.equal(resultadoBusqueda.body.datos.tipo, 'resultado_catalogo');
  assert.equal(busqueda.consultas.length, 1);
  assert.equal(busqueda.consultas[0].filtros.busqueda, 'calculadora');
  assert.equal(busqueda.consultas[0].filtros.campus, CAMPUS);
  assert.deepEqual(busqueda.llamadas.cuenta, []);

  const campus = preparar();
  const resultadoCampus = await campus.enviar('¿Cuál es mi campus?');
  assert.equal(resultadoCampus.status, 200);
  assert.equal(resultadoCampus.body.datos.tipo, 'cuenta_propietaria');
  assert.deepEqual(campus.llamadas.cuenta, [A]);
  assert.equal(campus.modelos.length, 0);

  const publicaciones = preparar();
  const resultadoPublicaciones = await publicaciones.enviar('¿Cuáles son mis publicaciones?');
  assert.equal(resultadoPublicaciones.status, 200);
  assert.equal(resultadoPublicaciones.body.datos.tipo, 'publicaciones_propias');
  assert.deepEqual(publicaciones.llamadas.publicaciones, [A]);
  assert.equal(publicaciones.modelos.length, 0);
});

test('fallo de búsqueda devuelve error y nunca cero resultados', async () => {
  const e = preparar({ errorCatalogo: true }); const r = await e.enviar('Busca libros');
  assert.notEqual(r.status, 200); assert.equal(r.body.ok, false);
  assert.equal(e.modelos.length, 0);
});

test('reservas usan títulos, fecha, rol y enlace controlado; el DTO no admite rutas ajenas', async () => {
  const e = preparar(); const r = await e.enviar('Consulta mis reservas');
  assert.equal(r.status, 200); assert.equal(validarResultado(r.body.datos), true);
  const reserva = r.body.datos.datos.reservas[0];
  assert.equal(reserva.titulo, articulo.titulo); assert.equal(reserva.rol, 'comprador');
  assert.match(reserva.enlace, /reservaId=/);
  assert.equal(validarResultado({ ...r.body.datos, datos: { destino: 'titular', reservas: [{ ...reserva,
    enlace: 'https://otro-sitio.test' }] } }), false);
});

test('preparación válida conserva revisión humana y la navegación no usa el modelo', async () => {
  const e = preparar({ modelo: () => ({ ok: true, mensaje: { content: '', tool_calls: [{ id: 'call_1', type: 'function',
    function: { name: 'preparar_borrador_publicacion', arguments: JSON.stringify({ titulo: 'Libro de cálculo',
      descripcion: 'Libro usado durante un año.', categoriaId: CATEGORIA, precioCentimos: 4000,
      condicion: 'usado', campusId: CAMPUS }) } }] } }) });
  const r = await e.enviar('Quiero publicar un libro. Producto: Libro de cálculo. Titulo: Libro de cálculo. Categoria: Académico. Precio: 40 soles. Condicion: usado.');
  assert.equal(r.status, 200); assert.equal(r.body.datos.tipo, 'borrador_revisable');
  assert.equal(r.body.datos.datos.requiereRevisionHumana, true);
  assert.equal(validarResultado(r.body.datos), true);
  const n = await e.enviar('Abre Explorar');
  assert.equal(n.body.datos.tipo, 'navegacion'); assert.equal(n.body.datos.destino, 'explorar');
});

test('las órdenes de navegación prevalecen sobre las consultas de cuenta', async () => {
  const e = preparar();
  for (const [mensaje, destino] of [
    ['Llévame a mi cuenta', 'cuenta'], ['Abre mis publicaciones', 'publicaciones'],
    ['Llévame a Reservas', 'reservas'], ['Abre Explorar', 'explorar'], ['Quiero ir a Inicio', 'inicio'],
  ]) {
    assert.equal(clasificarIntencionAgente(mensaje, { preparacionActiva: true }), 'navegacion');
    const r = await e.enviar(mensaje);
    assert.equal(r.status, 200, mensaje);
    assert.equal(r.body.datos.tipo, 'navegacion');
    assert.equal(r.body.datos.destino, destino);
  }
  assert.equal(e.modelos.length, 0);
});

test('las respuestas breves continúan la preparación, pero una búsqueda y cancelación no la reactivan', async () => {
  for (const mensaje of ['Sí', 'Es correcto', 'Confirmo', 'Monterrico']) {
    assert.equal(clasificarIntencionAgente(mensaje, { preparacionActiva: true }), 'publicacion');
  }
  const e = preparar({ modelo: () => ({ ok: true, mensaje: { content: 'Revisemos el borrador.', tool_calls: [] } }) });
  const preparado = await e.enviar('Sí\nPreparar publicación en curso.\nDatos parciales aportados durante esta sesión:\nproducto: Calculadora Casio\nprecioCentimos: 8000\ncondicion: usado');
  assert.equal(preparado.status, 200);
  assert.equal(e.modelos.length, 1);
  assert.ok(e.modelos[0].herramientas.every(h => h.function.name !== 'preparar_borrador_publicacion'));
  const cancelado = await e.enviar('Ya hice la publicación manualmente');
  assert.equal(cancelado.status, 200);
  assert.equal(e.modelos.length, 1);
  const buscar = await e.enviar('Busca calculadoras');
  assert.equal(buscar.body.datos.tipo, 'resultado_catalogo');
  assert.equal(e.modelos.length, 1);
});

test('confirmar brevemente un borrador completo mantiene la revisión humana', async () => {
  const e = preparar({ modelo: () => ({ ok: true, mensaje: { content: null, tool_calls: [{ id: 'call_1',
    type: 'function', function: { name: 'preparar_borrador_publicacion', arguments: JSON.stringify({
      titulo: 'Calculadora Casio', descripcion: 'Calculadora usada en buen estado.', categoriaId: CATEGORIA,
      precioCentimos: 8000, condicion: 'usado', campusId: CAMPUS,
    }) } }] } }) });
  const r = await e.enviar('Confirmo\nPreparar publicación en curso.\nDatos parciales aportados durante esta sesión:\nproducto: Calculadora Casio\ncategoria: Académico\nprecioCentimos: 8000\ncondicion: usado');
  assert.equal(r.status, 200);
  assert.equal(r.body.datos.tipo, 'borrador_revisable');
  assert.equal(r.body.datos.datos.requiereRevisionHumana, true);
});

test('sugerir un precio consulta comparables sin preparar un borrador ni asumir el importe', async () => {
  const e = preparar();
  const r = await e.enviar('Sugiere un precio para mi publicación.\nPreparar publicación en curso.\nDatos parciales aportados durante esta sesión:\nproducto: Libro de Física Universitaria');
  assert.equal(r.status, 200);
  assert.equal(r.body.datos.tipo, 'mensaje');
  assert.equal(e.consultas.length, 1);
  assert.equal(e.consultas[0].filtros.busqueda, 'Libro de Física Universitaria');
  assert.equal(e.modelos.length, 1);
  assert.ok(e.modelos[0].mensajes[0].content.includes('Referencias públicas reales'));
  assert.ok(e.modelos[0].herramientas.every(h => h.function.name !== 'preparar_borrador_publicacion'));
});

test('el clasificador separa pausa, continuación y filtros universitarios verificables', () => {
  assert.equal(clasificarIntencionAgente('Pausa la publicación', { preparacionActiva: true }), 'pausar_publicacion');
  assert.equal(clasificarIntencionAgente('S/ 70', { preparacionActiva: true, pausada: true }), 'general');
  assert.equal(clasificarIntencionAgente('Retoma la publicación', { preparacionActiva: true, pausada: true }), 'retomar_publicacion');
  const f = filtrosBusquedaAgente('Busca libros en UP, campus Norte, categoría Académico', opcionesBusqueda);
  assert.deepEqual(f.categorias, [CATEGORIA]); assert.equal(f.universidad, UNIVERSIDAD);
  assert.equal(f.campus, CAMPUS); assert.equal(f.busqueda, 'libro');
  assert.equal(filtrosBusquedaAgente('¿Hay laptops disponibles?').busqueda, 'laptop');
  assert.equal(filtrosBusquedaAgente('Busca calculadoras científicas').busqueda, 'calculadora científica');
  const precioSolo = filtrosBusquedaAgente('Busca artículos por menos de S/ 100');
  assert.equal(precioSolo.busqueda, '');
  assert.equal(precioSolo.precioMinimoCentimos, null);
  assert.equal(precioSolo.precioMaximoCentimos, 10000);
  assert.equal(clasificarIntencionAgente('¿Tengo reservas pendientes?', { preparacionActiva: true }), 'consulta_propia');
});

test('la búsqueda compartida con Explorar conserva el escape y compara vocales con y sin tilde', async () => {
  let ruta = null;
  const filtros = filtrosBusquedaAgente('Busca libros de fisica universitaria');
  const r = await consultarCatalogoConToken(filtros, { token: 'jwt-sintetico',
    configuracion: { supabaseUrl: 'https://supabase.test', supabasePublishableKey: 'sb_publishable_abcdefghijklmnop' },
    fetchImpl: async url => { ruta = url; return { ok: true, json: async () => [] }; } });
  assert.equal(r.ok, true);
  assert.match(new URL(ruta).searchParams.get('or'), /\[ií\]/);
  assert.match(new URL(ruta).searchParams.get('or'), /\[aá\]/);
});
