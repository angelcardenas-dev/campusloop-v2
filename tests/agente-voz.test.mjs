import test from 'node:test';
import assert from 'node:assert/strict';
import { montarAgente } from '../js/agente-ui.js';

class Nodo {
  constructor(tag, documento) {
    this.tag = tag; this.documento = documento; this.hijos = []; this.padre = null;
    this.eventos = new Map(); this.atributos = new Map(); this.dataset = {};
    this.style = { setProperty() {} }; this.hidden = false; this.disabled = false;
    this.value = ''; this.className = ''; this.texto = '';
    this.scrollHeight = 0; this.scrollTop = 0; this.clientHeight = 0;
  }
  get children() { return this.hijos; }
  get textContent() { return this.texto + this.hijos.map(h => h.textContent).join(''); }
  set textContent(valor) { this.replaceChildren(); this.texto = String(valor); }
  get isConnected() { let n = this; while (n) { if (n === this.documento.body) return true; n = n.padre; } return false; }
  append(...nodos) { for (const n of nodos) { n.remove?.(); n.padre = this; this.hijos.push(n); } }
  replaceChildren(...nodos) { for (const n of this.hijos) n.padre = null; this.hijos = []; this.texto = ''; this.append(...nodos); }
  remove() { if (!this.padre) return; this.padre.hijos = this.padre.hijos.filter(n => n !== this); this.padre = null; }
  setAttribute(k, v) { this.atributos.set(k, String(v)); }
  getAttribute(k) { return this.atributos.get(k) ?? null; }
  addEventListener(k, f) { if (!this.eventos.has(k)) this.eventos.set(k, new Set()); this.eventos.get(k).add(f); }
  removeEventListener(k, f) { this.eventos.get(k)?.delete(f); }
  disparar(k, extra = {}) { for (const f of this.eventos.get(k) ?? []) f({ type: k, preventDefault() {}, ...extra }); }
  focus() { this.documento.activeElement = this; }
  contains(n) { for (let p = n; p; p = p.padre) if (p === this) return true; return false; }
  querySelector(selector) { return buscar(this, selector); }
}
function buscar(raiz, selector) {
  const cola = [...raiz.hijos];
  while (cola.length) {
    const n = cola.shift();
    if (selector.startsWith('.') && n.className.split(' ').includes(selector.slice(1))) return n;
    cola.push(...n.hijos);
  }
  return null;
}
function preparar(Reconocimiento = null, { sinVoz = false, bloquear = false } = {}) {
  const d = { activeElement: null, eventos: new Map(), hidden: false };
  d.body = new Nodo('body', d);
  const temporizadores = new Map(); let secuencia = 0;
  d.defaultView = { innerHeight: 800, location: { pathname: '/pages/marketplace/inicio.html', search: '', assign() {} },
    setTimeout: fn => { const id = ++secuencia; temporizadores.set(id, fn); return id; },
    clearTimeout: id => temporizadores.delete(id),
    addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({ display: 'none' }) };
  d.createElement = tag => new Nodo(tag, d);
  d.createElementNS = (_, tag) => new Nodo(tag, d);
  d.createTextNode = texto => { const n = new Nodo('#text', d); n.textContent = texto; return n; };
  d.getElementById = id => {
    const cola = [d.body];
    while (cola.length) { const n = cola.shift(); if (n.id === id) return n; cola.push(...n.hijos); }
    return null;
  };
  d.querySelector = selector => buscar(d.body, selector);
  d.addEventListener = (k, f) => { if (!d.eventos.has(k)) d.eventos.set(k, new Set()); d.eventos.get(k).add(f); };
  d.removeEventListener = (k, f) => d.eventos.get(k)?.delete(f);
  d.disparar = k => { for (const f of d.eventos.get(k) ?? []) f(); };
  class Locucion { constructor(texto) { this.text = texto; } }
  const sintesis = { dichas: [], cancelaciones: 0, speaking: false,
    speak(locucion) { this.dichas.push(locucion); this.speaking = !bloquear; }, cancel() { this.cancelaciones++; this.speaking = false; },
    getVoices: () => [{ lang: 'es-ES', localService: true }, { lang: 'es-PE', localService: true }],
  };
  const widget = montarAgente({ documento: d, Reconocimiento, sintesis: sinVoz ? null : sintesis,
    Locucion: sinVoz ? null : Locucion });
  widget.abrir();
  const opcion = d.querySelector('.cl-agente-lectura-automatica').children[0];
  return { d, widget, sintesis, opcion, activar: () => { opcion.checked = true; opcion.disparar('change'); },
    avanzarTemporizadores: () => { for (const [id, fn] of [...temporizadores]) { temporizadores.delete(id); fn(); } } };
}

test('lectura manual, selección de voz peruana y detención desde el mismo botón', () => {
  const e = preparar();
  assert.equal(e.opcion.checked, false);
  assert.equal(e.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Hola desde CampusLoop.' }), true);
  assert.equal(e.sintesis.dichas.length, 0);
  const respuesta = e.d.querySelector('.cl-agente-leer-respuesta');
  respuesta.disparar('click');
  assert.equal(e.sintesis.dichas.at(-1).text, 'Hola desde CampusLoop.');
  assert.equal(e.sintesis.dichas.at(-1).lang, 'es-PE');
  assert.equal(e.sintesis.dichas.at(-1).voice.lang, 'es-PE');
  assert.equal(respuesta.getAttribute('aria-pressed'), 'true');
  respuesta.disparar('click');
  assert.equal(respuesta.getAttribute('aria-pressed'), 'false');
  assert.ok(e.sintesis.cancelaciones > 0);
  e.widget.desmontar();
});

test('lectura automática solo de respuestas nuevas, sin superposición y sin leer errores o datos técnicos', () => {
  const e = preparar(); e.activar();
  e.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Primera respuesta.' });
  e.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Segunda respuesta.' });
  assert.deepEqual(e.sintesis.dichas.map(x => x.text), ['Primera respuesta.', 'Segunda respuesta.']);
  assert.ok(e.sintesis.cancelaciones >= 1);
  e.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Error de infraestructura: token secreto' });
  assert.equal(e.sintesis.dichas.length, 2);
  e.widget.borrarHistorial();
  assert.equal(e.sintesis.dichas.length, 2);
  e.widget.desmontar();
});

test('restauración conserva botones manuales sin reproducción automática; identidad limpia voz y opción', () => {
  const origen = preparar(); origen.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Respuesta guardada.' });
  const estado = origen.widget.obtenerEstadoConversacion(); origen.widget.desmontar();
  const e = preparar(); e.activar();
  assert.equal(e.widget.restaurarEstadoConversacion(estado), true);
  assert.equal(e.sintesis.dichas.length, 0);
  e.d.querySelector('.cl-agente-leer-respuesta').disparar('click');
  assert.equal(e.sintesis.dichas.length, 1);
  e.widget.limpiarPorIdentidad();
  assert.equal(e.opcion.checked, false);
  assert.ok(e.sintesis.cancelaciones > 0);
  e.widget.desmontar();
});

test('borrador y navegación siguen operativos con una descripción hablada sin UUID ni JSON', () => {
  const e = preparar(); e.activar();
  const id = '11111111-1111-4111-8111-111111111111';
  const borrador = { titulo: 'Libro de cálculo', descripcion: 'Usado durante un año.', categoriaId: id,
    categoriaNombre: 'Académico', campusId: id, campusNombre: 'Monterrico', condicion: 'buen_estado', precioCentimos: 4000 };
  assert.equal(e.widget.presentarSalida({ tipo: 'borrador_revisable', datos: { tipo: 'borrador_publicacion', borrador, requiereRevisionHumana: true } }), true);
  assert.match(e.sintesis.dichas.at(-1).text, /Libro de cálculo/);
  assert.doesNotMatch(e.sintesis.dichas.at(-1).text, /11111111|\{|http/);
  assert.equal(e.d.querySelector('.cl-agente-borrador-titulo').value, 'Libro de cálculo');
  assert.equal(e.widget.presentarSalida({ tipo: 'navegacion', destino: 'inicio' }), true);
  assert.match(e.d.querySelector('.cl-agente-mensajes').textContent, /Abrir página/);
  assert.doesNotMatch(e.sintesis.dichas.at(-1).text, /http|pages\//);
  e.widget.desmontar();
});

test('al cerrar, ocultar pestaña y desmontar se interrumpe la lectura', () => {
  const e = preparar(); e.activar();
  e.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Leyendo.' });
  const antes = e.sintesis.cancelaciones;
  e.d.hidden = true; e.d.disparar('visibilitychange');
  assert.ok(e.sintesis.cancelaciones > antes);
  e.d.hidden = false; e.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Otra respuesta.' });
  e.widget.cerrar();
  assert.equal(e.d.querySelector('.cl-agente-leer-respuesta').getAttribute('aria-pressed'), 'false');
  e.widget.desmontar();
});

test('la bienvenida conserva lectura manual y el micrófono detiene la respuesta hablada', () => {
  class Reconocimiento {
    constructor() { Reconocimiento.actual = this; }
    start() { this.onstart?.(); }
    abort() { this.abortada = true; }
  }
  const e = preparar(Reconocimiento);
  e.d.querySelector('.cl-agente-leer').disparar('click');
  assert.match(e.sintesis.dichas.at(-1).text, /Soy el asistente de CampusLoop/);
  e.activar(); e.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Respuesta dictada después.' });
  const cancelaciones = e.sintesis.cancelaciones;
  e.d.querySelector('.cl-agente-micro').disparar('click');
  assert.ok(e.sintesis.cancelaciones > cancelaciones);
  Reconocimiento.actual.onresult({ results: [[{ transcript: 'Consulta de voz' }]] });
  assert.equal(e.d.querySelector('.cl-agente-texto').value, 'Consulta de voz');
  assert.equal(e.sintesis.dichas.length, 2);
  e.widget.desmontar();
});

test('sin síntesis o con audio bloqueado el texto sigue disponible y la lectura manual se ofrece cuando procede', () => {
  const sinVoz = preparar(null, { sinVoz: true });
  assert.equal(sinVoz.opcion.disabled, true);
  sinVoz.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Respuesta escrita.' });
  assert.match(sinVoz.d.querySelector('.cl-agente-mensajes').textContent, /Respuesta escrita/);
  assert.equal(sinVoz.d.querySelector('.cl-agente-leer-respuesta'), null);
  sinVoz.widget.desmontar();

  const bloqueado = preparar(null, { bloquear: true }); bloqueado.activar();
  bloqueado.widget.presentarSalida({ tipo: 'mensaje', mensaje: 'Respuesta visible.' });
  bloqueado.avanzarTemporizadores();
  const altavoz = bloqueado.d.querySelector('.cl-agente-leer-respuesta');
  assert.equal(altavoz.getAttribute('aria-pressed'), 'false');
  assert.match(bloqueado.d.querySelector('.cl-agente-mensajes').textContent, /Respuesta visible/);
  altavoz.disparar('click');
  assert.equal(bloqueado.sintesis.dichas.length, 2);
  bloqueado.widget.desmontar();
});

test('reservas estructuradas muestran título y enlace sin leer ni mostrar el UUID', () => {
  const e = preparar(); e.activar();
  const id = '11111111-1111-4111-8111-111111111111';
  assert.equal(e.widget.presentarSalida({ tipo: 'resultado_titular', datos: { destino: 'titular', reservas: [{
    id, titulo: 'Libro de Física Universitaria', precioCentimos: 7000, estado: 'pendiente',
    rol: 'comprador', fecha: '2026-11-29T10:00:00Z', enlace: `/pages/reservas/reservas.html?reservaId=${id}`,
  }] } }), true);
  const visual = e.d.querySelector('.cl-agente-mensajes').textContent;
  assert.match(visual, /Libro de Física Universitaria/);
  assert.match(visual, /Abrir reserva/);
  assert.doesNotMatch(visual, /11111111/);
  assert.doesNotMatch(e.sintesis.dichas.at(-1).text, /11111111/);
  e.widget.desmontar();
});

test('descartar un borrador elimina la acción revisable sin borrar el formulario manual', () => {
  const e = preparar();
  const id = '11111111-1111-4111-8111-111111111111';
  const borrador = { titulo: 'Libro de cálculo', descripcion: 'Usado durante un año.', categoriaId: id,
    categoriaNombre: 'Académico', campusId: id, campusNombre: 'Monterrico', condicion: 'buen_estado', precioCentimos: 4000 };
  e.widget.presentarSalida({ tipo: 'borrador_revisable', datos: { tipo: 'borrador_publicacion', borrador,
    requiereRevisionHumana: true } });
  assert.ok(e.widget.obtenerEstadoConversacion().borrador);
  e.widget.descartarBorrador();
  assert.equal(e.widget.obtenerEstadoConversacion().borrador, null);
  assert.equal(e.d.querySelector('.cl-agente-borrador-titulo'), null);
  assert.equal(e.widget.obtenerEstadoConversacion().visual.some(x => x.tipo === 'borrador'), false);
  e.widget.desmontar();
});
