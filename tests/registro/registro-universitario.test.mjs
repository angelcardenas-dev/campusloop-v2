import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

const UPC = '486a935d-f0f9-4437-891e-62bc48bde10a';
const CAMPUS_UPC = '82d7186a-920c-49e2-bcc5-9aaa03ad655e';
const ACTOR_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESION_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SESION_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const OTRA_UNIVERSIDAD = '11111111-1111-4111-8111-111111111111';
const CAMPUS_OTRA = '22222222-2222-4222-8222-222222222222';
const DOCUMENTOS = [
  { id: '33333333-3333-4333-8333-333333333333', clave: 'TERMINOS_CONDICIONES', version: 'TEST-SYNTHETIC' },
  { id: '44444444-4444-4444-8444-444444444444', clave: 'POLITICA_PRIVACIDAD', version: 'TEST-SYNTHETIC' },
];

async function cargarModulo() {
  const source = await readFile(new URL('../../js/acceso-ui.js', import.meta.url), 'utf8');
  const context = createContext({});
  const mocks = {
    './auth.js': ['registrar', 'registrarDemostracion', 'iniciarSesion', 'obtenerEstadoAuth', 'obtenerUsuarioActual', 'solicitarRecuperacionContrasena',
      'actualizarContrasena', 'escucharCambiosAuth', 'urlLoginConDestino'],
    './directorios.js': ['consultarUniversidades', 'consultarCampus', 'consultarDominiosUniversitarios',
      'consultarDocumentosLegalesRegistro'],
    './perfiles.js': ['consultarMiPerfil', 'completarMiRegistro', 'actualizarMiPerfil'],
    './config-publica.js': ['CONFIGURACION_PUBLICA'],
  };
  const modulo = new SourceTextModule(source, { context, identifier: 'acceso-ui.js' });
  await modulo.link(specifier => {
    const exports = mocks[specifier];
    assert.ok(exports, `Import no esperado: ${specifier}`);
    return new SyntheticModule(exports, function () {
      for (const nombre of exports) this.setExport(nombre,
        nombre === 'CONFIGURACION_PUBLICA' ? { demoAcademica: false } : () => {});
    }, { context });
  });
  await modulo.evaluate();
  return modulo.namespace;
}

async function cargarPerfiles({ identidad, llamadasRpc }) {
  const source = await readFile(new URL('../../js/perfiles.js', import.meta.url), 'utf8');
  const context = createContext({});
  const cliente = {
    auth: { getUser: async () => ({ data: { user: { id: identidad.datos.id, is_anonymous: false,
      email_confirmed_at: '2026-01-01T00:00:00Z' } }, error: null }) },
    rpc: async () => { llamadasRpc.count += 1; return { data: null, error: null }; },
  };
  const mocks = {
    './supabase-cliente.js': { obtenerClienteSupabase: async () => ({ ok: true, datos: cliente, error: null }) },
    './auth.js': { obtenerUsuarioActual: async () => identidad },
  };
  const modulo = new SourceTextModule(source, { context, identifier: 'perfiles.js' });
  await modulo.link(specifier => {
    const exports = mocks[specifier];
    assert.ok(exports, `Import no esperado: ${specifier}`);
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [nombre, valor] of Object.entries(exports)) this.setExport(nombre, valor);
    }, { context });
  });
  await modulo.evaluate();
  return modulo.namespace;
}

const base = correo => ({
  nombre: 'Estudiante de prueba', universidad: UPC, campus: CAMPUS_UPC,
  correo, contrasena: 'ClaveSegura123', 'confirmar-contrasena': 'ClaveSegura123',
  terminos: true, privacidad: true,
});
const contexto = () => ({
  catalogoDisponible: true,
  universidades: [{ id: UPC, nombre: 'Universidad registrada', sigla: 'UPC' }],
  campusPorId: new Map([[CAMPUS_UPC, { id: CAMPUS_UPC, universidadId: UPC }]]),
  dominiosPorUniversidad: new Map([[UPC, ['upc.edu.pe']]]),
  documentosLegales: DOCUMENTOS,
});

test('UPC acepta solo upc.edu.pe verificado y normaliza mayúsculas/espacios', async () => {
  const { validarRegistro } = await cargarModulo();
  assert.equal(Object.keys(validarRegistro(base('  ALUMNA@UPC.EDU.PE  '), contexto())).length, 0);
});

test('Gmail y dominios de otras universidades no coinciden con UPC', async () => {
  const { validarRegistro } = await cargarModulo();
  assert.match(validarRegistro(base('alumna@gmail.com'), contexto()).correo, /dominio.*no está habilitado/i);
  assert.match(validarRegistro(base('alumna@pucp.edu.pe'), contexto()).correo, /dominio.*no está habilitado/i);
  assert.match(validarRegistro(base('alumna@campus.invalid'), contexto()).correo, /dominio.*no está habilitado/i);
});

test('universidad inactiva o fuera del directorio y campus de otra universidad se rechazan', async () => {
  const { validarRegistro } = await cargarModulo();
  const sinUniversidadActiva = contexto();
  // El selector solo contiene universidades activas; la seleccionada queda fuera.
  assert.match(validarRegistro({ ...base('alumna@upc.edu.pe'), universidad: OTRA_UNIVERSIDAD }, sinUniversidadActiva).universidad,
    /catálogo/i);
  const campusCruzado = contexto();
  campusCruzado.campusPorId.set(CAMPUS_OTRA, { id: CAMPUS_OTRA, universidadId: OTRA_UNIVERSIDAD });
  assert.match(validarRegistro({ ...base('alumna@upc.edu.pe'), campus: CAMPUS_OTRA }, campusCruzado).campus,
    /catálogo/i);
});

test('cada documento vigente requiere aceptación explícita', async () => {
  const { validarRegistro } = await cargarModulo();
  const valores = base('alumna@upc.edu.pe');
  valores.terminos = false;
  valores.privacidad = false;
  const errores = validarRegistro(valores, contexto());
  assert.match(errores.terminos, /Términos/i);
  assert.match(errores.privacidad, /Privacidad/i);
});

test('el registro permanece bloqueado si no hay documentos legales oficiales activos', async () => {
  const { validarRegistro } = await cargarModulo();
  const errores = validarRegistro(base('alumna@upc.edu.pe'), { ...contexto(), documentosLegales: [] });
  assert.match(errores.terminos, /documentos oficiales vigentes/i);
  assert.match(errores.privacidad, /documentos oficiales vigentes/i);
});

test('el formulario de recuperación valida el correo confirmado contra el dominio del campus', async () => {
  const { validarCompletarPerfil } = await cargarModulo();
  const valores = { nombre: 'Estudiante de prueba', universidad: UPC, campus: CAMPUS_UPC,
    terminos: true, privacidad: true };
  assert.equal(Object.keys(validarCompletarPerfil(valores, { ...contexto(), correo: 'alumna@upc.edu.pe' })).length, 0);
  assert.match(validarCompletarPerfil(valores, { ...contexto(), correo: 'alumna@gmail.com' }).universidad,
    /dominio.*no está habilitado/i);
});

test('el registro transporta solo claves y versiones aceptadas para validación del servidor', async () => {
  const { datosRegistro } = await cargarModulo();
  const datos = datosRegistro(base('alumna@upc.edu.pe'), DOCUMENTOS);
  assert.deepEqual(JSON.parse(JSON.stringify(datos.documentosAceptados)), [
    { clave: 'TERMINOS_CONDICIONES', version: 'TEST-SYNTHETIC' },
    { clave: 'POLITICA_PRIVACIDAD', version: 'TEST-SYNTHETIC' },
  ]);
  assert.equal('aceptaTerminos' in datos, false);
});

test('la finalización del perfil no envía datos si cambió la identidad o la sesión del formulario', async () => {
  for (const identidadActual of [
    { ok: true, datos: { id: ACTOR_B, sesionId: SESION_B }, error: null },
    { ok: true, datos: { id: ACTOR_A, sesionId: SESION_B }, error: null },
  ]) {
    const llamadasRpc = { count: 0 };
    const { completarMiRegistro } = await cargarPerfiles({ identidad: identidadActual, llamadasRpc });
    const resultado = await completarMiRegistro(null, { actorEsperado: ACTOR_A, sesionEsperada: SESION_A });
    assert.equal(resultado.ok, false);
    assert.equal(resultado.error.codigo, 'NO_AUTORIZADO');
    assert.equal(llamadasRpc.count, 0);
  }
});
