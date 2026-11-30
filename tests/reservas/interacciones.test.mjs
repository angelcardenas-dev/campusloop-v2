import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const comprador = '11111111-1111-4111-8111-111111111111';
const vendedor = '22222222-2222-4222-8222-222222222222';
const articulo = '33333333-3333-4333-8333-333333333333';
const conversacion = '44444444-4444-4444-8444-444444444444';
const reserva = '55555555-5555-4555-8555-555555555555';

async function servicio(archivo, sdk) {
  const modulo = new vm.SourceTextModule(await readFile(new URL(`../../js/${archivo}`, import.meta.url), 'utf8'));
  await modulo.link(async () => new vm.SyntheticModule(['obtenerClienteSupabase'], function () {
    this.setExport('obtenerClienteSupabase', async () => ({ ok: true, datos: sdk }));
  }));
  await modulo.evaluate();
  return modulo.namespace;
}

function cliente(rpc) {
  return { auth: { getUser: async () => ({ data: { user: { id: comprador, is_anonymous: false } } }) }, rpc };
}

test('crear reserva reutiliza la conversación y exige su UUID en el DTO', async () => {
  const llamadas = [];
  const modulo = await servicio('reservas.js', cliente(async (nombre, args) => {
    llamadas.push({ nombre, args });
    return { data: { id: reserva, articuloId: articulo, compradorId: comprador,
      vendedorId: vendedor, conversacionId: conversacion, estado: 'pendiente', version: 1 } };
  }));
  const respuesta = await modulo.crearMiReserva({ articuloId: articulo, versionArticulo: 2 }, { actorEsperado: comprador });
  assert.equal(respuesta.ok, true);
  assert.equal(respuesta.datos.conversacionId, conversacion);
  assert.deepEqual(llamadas, [{ nombre: 'crear_mi_reserva', args: {
    p_articulo_id: articulo, p_version_articulo: 2, p_actor_esperado: comprador,
  } }]);
});

test('rechaza una reserva sin conversación vinculada', async () => {
  const modulo = await servicio('reservas.js', cliente(async () => ({ data: {
    id: reserva, articuloId: articulo, compradorId: comprador, vendedorId: vendedor,
    estado: 'pendiente', version: 1,
  } })));
  assert.equal((await modulo.crearMiReserva({ articuloId: articulo, versionArticulo: 2 },
    { actorEsperado: comprador })).error.codigo, 'SERVIDOR');
});

test('un actor discrepante no ejecuta RPC de reserva ni de identidad', async () => {
  let llamadas = 0;
  const sdk = cliente(async () => { llamadas++; return { data: null }; });
  const reservas = await servicio('reservas.js', sdk);
  const mensajes = await servicio('mensajeria.js', sdk);
  assert.equal((await reservas.crearMiReserva({ articuloId: articulo, versionArticulo: 2 },
    { actorEsperado: vendedor })).error.codigo, 'NO_AUTORIZADO');
  assert.equal((await mensajes.consultarInterlocutor(conversacion,
    { actorEsperado: vendedor })).error.codigo, 'NO_AUTORIZADO');
  assert.equal(llamadas, 0);
});

test('la identidad autorizada del interlocutor se limita a nombre y campus', async () => {
  const mensajes = await servicio('mensajeria.js', cliente(async (nombre, args) => {
    assert.equal(nombre, 'consultar_interlocutor_tb4');
    assert.deepEqual(args, { p_conversacion_id: conversacion, p_actor_esperado: comprador });
    return { data: { id: vendedor, nombreVisible: 'Vendedor real', campusId: null } };
  }));
  assert.deepEqual((await mensajes.consultarInterlocutor(conversacion,
    { actorEsperado: comprador })).datos,
  { id: vendedor, nombreVisible: 'Vendedor real', campusId: null });
});

test('una propuesta aceptada solo se confirma con respuesta del servidor', async () => {
  const reservas = await servicio('reservas.js', cliente(async (nombre, args) => {
    assert.equal(nombre, 'acordar_entrega_mi_reserva');
    assert.equal(args.p_aceptar, true);
    return { data: { id: reserva, version: 3, estado: 'confirmada', estadoPunto: 'aceptado', accion: 'aceptada' } };
  }));
  const respuesta = await reservas.acordarEntregaMiReserva({ id: reserva, versionEsperada: 2, accion: 'aceptar' },
    { actorEsperado: comprador });
  assert.equal(respuesta.ok, true);
});

test('rechazar y contrapropuesta conservan la reserva pendiente y validan la respuesta', async () => {
  const llamadas = [];
  const reservas = await servicio('reservas.js', cliente(async (nombre, args) => {
    llamadas.push({ nombre, args });
    return { data: { id: reserva, version: args.p_version + 1, estado: 'pendiente',
      estadoPunto: args.p_entrega_en ? 'propuesto' : 'sin_proponer',
      accion: args.p_entrega_en ? 'contrapropuesta' : 'rechazada' } };
  }));
  assert.equal((await reservas.acordarEntregaMiReserva({ id: reserva, versionEsperada: 2,
    accion: 'rechazar' }, { actorEsperado: comprador })).ok, true);
  assert.equal((await reservas.acordarEntregaMiReserva({ id: reserva, versionEsperada: 3,
    accion: 'contraproponer', lugarNombre: 'Zona pública', referencia: 'Entrada principal',
    entregaEn: '2026-12-02T15:00:00.000Z' }, { actorEsperado: comprador })).ok, true);
  assert.equal(llamadas.length, 2);
  assert.equal(llamadas[0].args.p_aceptar, false);
  assert.equal(llamadas[1].args.p_aceptar, false);
});

test('señales Realtime de ambas tablas reconcilian y se limpian al cambiar de sesión', async () => {
  const handlers = [];
  let callbackAuth;
  let eliminados = 0;
  let cambios = 0;
  let errores = [];
  let sesionId = comprador;
  const canal = {
    on(tipo, filtro, callback) { handlers.push({ tipo, filtro, callback }); return this; },
    subscribe(callback) { callback('SUBSCRIBED'); return this; },
  };
  const sdk = {
    channel() { return canal; },
    removeChannel: async () => { eliminados++; },
    auth: { onAuthStateChange(callback) {
      callbackAuth = callback;
      return { data: { subscription: { unsubscribe() {} } } };
    } },
  };
  const source = await readFile(new URL('../../js/mensajeria-tiempo-real.js', import.meta.url), 'utf8');
  const modulo = new vm.SourceTextModule(source);
  await modulo.link(async identificador => {
    const valores = identificador.endsWith('supabase-cliente.js')
      ? { obtenerClienteSupabase: async () => ({ ok: true, datos: sdk }) }
      : identificador.endsWith('auth.js')
        ? { obtenerUsuarioActual: async () => ({ ok: true, datos: { id: comprador, sesionId } }) }
        : { consultarMensajes: async () => ({ ok: true, datos: [] }) };
    return new vm.SyntheticModule(Object.keys(valores), function () {
      for (const [clave, valor] of Object.entries(valores)) this.setExport(clave, valor);
    });
  });
  await modulo.evaluate();
  const resultado = await modulo.namespace.suscribirInteracciones({ actorEsperado: comprador,
    alCambio: async () => { cambios++; }, alError: codigo => { errores.push(codigo); }, intervaloMs: 60000 });
  assert.equal(resultado.ok, true);
  assert.equal(handlers.length, 6);
  assert.deepEqual(new Set(handlers.map(item => item.filtro.table)), new Set(['conversaciones', 'reservas']));
  handlers[0].callback();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(cambios >= 1);
  sesionId = vendedor;
  callbackAuth('SIGNED_IN', { user: { id: comprador } });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(errores, ['NO_AUTORIZADO']);
  assert.equal(eliminados, 1);
  const antes = cambios;
  handlers[1].callback();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(cambios, antes);
  resultado.datos.desmontar();
  assert.equal(eliminados, 1);
});
