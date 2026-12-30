import test from 'node:test';
import assert from 'node:assert/strict';
import { newClip, newComposition } from '../app/js/model.js';
import { Commands, knobToSpeed, speedToKnob } from '../app/js/commands.js';
import { Shortcuts, modesFor, noteName, parseMidi, sourceLabel } from '../app/js/shortcuts.js';
import { decodeKey, decodeMidi } from '../app/js/shortcuts-import.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

const setup = () => {
  const comp = newComposition();
  const calls = [];
  const engine = new Proxy({ clock: { nudge: 0, paused: false, metronome: false } }, { get: (o, k) => (k in o ? o[k] : (...a) => { calls.push([k, ...a]); return { dir: 1 }; }), set: (o, k, v) => { o[k] = v; return true; } });
  const app = { comp, engine, calls, onCommand() {}, tapTempo() {}, setLayerFader: (l, k, v) => { l[k] = v; }, ui: { sel: { layer: comp.layers[1].id } } };
  app.commands = new Commands(app);
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const osc = [];
  const s = new Shortcuts(app.commands, { storage, onOutput: (list) => osc.push(...list) });
  return { app, comp, calls, store, storage, s, osc };
};
const put = (comp, layer, column, name = 'a') => (comp.decks[0].clips[`${comp.layers[layer].id}:${column}`] = newClip({ type: 'image', path: `${name}.png` }, name));

test('un control se nombra por posición, por lo seleccionado o por sí mismo', () => {
  const { app, comp } = setup();
  const [a, b] = comp.layers;
  app.commands.run('layer.sel.master', 0.25);
  assert.equal(b.master, 0.25);
  assert.equal(app.commands.canonical('layer.sel.master'), 'layer.2.master');
  comp.layers.reverse();
  assert.equal(app.commands.canonical(`layer.@${a.id}.master`), 'layer.3.master');
  assert.deepEqual(app.commands.variants('layer.3.master').map(([id]) => id), ['layer.3.master', 'layer.sel.master', `layer.@${a.id}.master`]);
  const clip = put(comp, 0, 4);
  app.ui.sel.clip = clip.id;
  assert.equal(app.commands.canonical('clip.sel.opacity'), 'clip.1:5.opacity');
  assert.deepEqual(app.commands.variants('clip.1:5.connect').map(([id]) => id), ['clip.1:5.connect', 'clip.sel:5.connect', `clip.@${clip.id}.connect`]);
});

test('un comando sin destino no rompe nada', () => {
  const { app, comp } = setup();
  comp.layers.length = 1;
  for (const id of ['layer.3.master', 'layer.1.nada', 'no.existe', 'clip.1:99.connect', 'clip.1:1.opacity', 'comp.fx.1.1', 'toString', 'layer', '', 'clip.x.y.z']) assert.equal(app.commands.run(id, 1), false, id);
  assert.equal(app.commands.run('clip.1:1.connect', 1), true, 'una celda vacía expulsa');
  app.commands.run('comp.master', Number.NaN);
  assert.equal(comp.master, 0);
});

test('cada dirección OSC vuelve a su comando', () => {
  const { app, comp } = setup();
  const clip = put(comp, 1, 1);
  app.ui.sel.clip = clip.id;
  const ids = ['comp.master', 'comp.blackout', 'crossfader', 'bpm.tap', 'column.3', 'deck.2', 'layer.2.opacity', 'layer.sel.master', 'clip.2:2.connect', 'clip.sel:2.connect', 'clip.sel.x', `clip.@${clip.id}.speed`, `layer.@${comp.layers[0].id}.solo`];
  for (const id of ids) assert.equal(app.commands.fromPath(app.commands.resolve(id).path), id);
  assert.equal(app.commands.fromPath('/composition/layers/3/clips/2/connect'), 'clip.3:2.connect');
  assert.equal(app.commands.fromPath('/composition/selectedlayer/connectnextclip'), 'layer.sel.next');
  assert.equal(app.commands.fromPath('/composition/inventado'), null);
  assert.equal(app.commands.fromPath('/otra/cosa'), null);
});

test('la velocidad 1 queda a un cuarto del mando', () => {
  near(knobToSpeed(0.25), 1);
  assert.equal(knobToSpeed(1), 10);
  for (const x of [0, 0.3, 1, 4, 10]) near(knobToSpeed(speedToKnob(x)), x);
});

test('los mensajes MIDI y sus nombres', () => {
  assert.deepEqual(parseMidi([0x90, 60, 127]), { source: 'midi:note:1:60', kind: 'button', value: 1 });
  assert.equal(parseMidi([0x90, 60, 0]).value, 0);
  assert.equal(parseMidi([0x81, 60, 64]).value, 0);
  assert.deepEqual(parseMidi([0xb2, 7, 127]), { source: 'midi:cc:3:7', kind: 'knob', value: 1 });
  assert.equal(parseMidi([0xe0, 127, 127]).value, 1);
  assert.equal(parseMidi([0xf8]), null);
  assert.equal(sourceLabel('midi:note:1:75'), '1/D#5');
  assert.equal(noteName(60, 3), 'C3');
  assert.equal(sourceLabel('key:Mayús+KeyM', { layout: new Map([['KeyM', 'm']]) }), 'Mayús + M');
  assert.equal(sourceLabel('dmx:1:20'), '1/20');
});

test('asignar otra señal conserva los ajustes y no duplica el atajo', () => {
  const { s } = setup();
  s.assign('midi', 'layer.2.opacity', 'midi:cc:1:7', 'Fire');
  Object.assign(s.list('midi')[0], { min: 0.2, command: 'layer.sel.opacity' });
  s.assign('midi', 'layer.2.opacity', 'midi:cc:1:8', 'Fire');
  assert.equal(s.list('midi').length, 1, 'layer.sel y layer.2 son hoy el mismo control');
  assert.deepEqual([s.list('midi')[0].source, s.list('midi')[0].min], ['midi:cc:1:8', 0.2]);
  assert.equal(s.remove('midi', 'layer.2.opacity'), 1);
  assert.equal(s.list('midi').length, 0);
});

test('un mando absoluto respeta rango e inversión; uno relativo suma pasos y da la vuelta', () => {
  const { s, comp } = setup();
  const cc = (v) => s.message([0xb0, 7, v], 'Fire');
  const entry = s.assign('midi', 'comp.master', 'midi:cc:1:7');
  Object.assign(entry, { min: 0.25, max: 0.75 });
  cc(127); near(comp.master, 0.75);
  cc(0); near(comp.master, 0.25);
  entry.invert = true;
  cc(0); near(comp.master, 0.75);
  Object.assign(entry, { mode: 'relative', invert: false, min: 0, max: 1, step: 0.1 });
  cc(1); near(comp.master, 0.85);
  cc(126); near(comp.master, 0.65);
  cc(20); near(comp.master, 1);
  entry.loop = true;
  comp.master = 0.95;
  cc(1); near(comp.master, 0.05);
});

test('una tecla alterna, fija un valor o arrastra con el ratón', () => {
  const { s, comp } = setup();
  const tap = () => { s.keyDown({ code: 'KeyM' }); s.keyUp({ code: 'KeyM' }); };
  const entry = s.assign('key', 'comp.master', 'key:KeyM');
  tap(); assert.equal(comp.master, 0);
  tap(); assert.equal(comp.master, 1);
  Object.assign(entry, { mode: 'value', value: 0.3 });
  tap(); assert.equal(comp.master, 0.3);
  entry.mode = 'mouse';
  s.mouseMove(100, 0);
  assert.equal(comp.master, 0.3, 'sin la tecla el ratón no hace nada');
  s.keyDown({ code: 'KeyM' });
  s.mouseMove(100, 40); near(comp.master, 0.5);
  Object.assign(entry, { axis: 'v', invert: true });
  s.mouseMove(0, -50); near(comp.master, 0.6);
  s.releaseAll();
  s.mouseMove(300, 300); near(comp.master, 0.6);
  assert.deepEqual(modesFor('key:KeyM', 'value'), ['toggle', 'mouse', 'value']);
});

test('una tecla mantenida se suelta aunque cambien los modificadores', () => {
  const { s, calls } = setup();
  s.assign('key', 'crossfader.b', 'key:KeyB');
  s.keyDown({ code: 'KeyB' });
  s.keyDown({ code: 'KeyB', repeat: true });
  s.keyUp({ code: 'KeyB', shiftKey: true });
  assert.deepEqual(calls, [['pressSide', 'B', true], ['pressSide', 'B', false]]);
});

test('un control usado como botón solo actúa al cruzar la mitad', () => {
  const { s, comp } = setup();
  s.assign('dmx', 'comp.blackout', 'dmx:1:5');
  for (const v of [200, 220, 255]) s.dmx([[1, 5, v]]);
  assert.equal(comp.bypass, true);
  s.dmx([[1, 5, 10], [1, 6, 255], [2, 5, 255]]);
  assert.equal(comp.bypass, true, 'soltar no alterna, y otro canal o universo no cuenta');
  s.dmx([[1, 5, 200]]);
  assert.equal(comp.bypass, false);
});

test('solo responde el aparato asignado', () => {
  const { s, comp } = setup();
  s.assign('midi', 'comp.master', 'midi:cc:1:7', 'Fire');
  s.message([0xb0, 7, 0], 'Otro');
  assert.equal(comp.master, 1);
  s.message([0xb0, 7, 0], 'Fire');
  assert.equal(comp.master, 0);
});

test('mientras se edita, las señales no mueven nada', () => {
  const { s, comp } = setup();
  s.assign('midi', 'comp.master', 'midi:cc:1:7');
  const seen = [];
  s.capture = (...a) => seen.push(a);
  s.message([0xb0, 7, 0], 'Fire');
  s.dmx([[1, 9, 50]]);
  assert.equal(comp.master, 1);
  assert.deepEqual(seen, [['midi', 'midi:cc:1:7', 'Fire'], ['dmx', 'dmx:1:9', null]]);
});

test('la luz del pad sigue el estado del clip y solo se envía al cambiar', () => {
  const { s, comp, app } = setup();
  const sent = [];
  s.outputs = [{ name: 'Sintetizador', send: () => assert.fail('solo suena o se enciende lo que se eligió') }, { name: 'Fire', send: (m) => sent.push(m) }];
  s.settings.midi.outputs.push('Fire');
  s.assign('midi', 'clip.1:2.connect', 'midi:note:1:60', 'Fire');
  s.sendLights(); s.sendLights();
  assert.deepEqual(sent, [[0x90, 60, 0]], 'celda vacía');
  const clip = put(comp, 0, 1);
  s.sendLights();
  comp.layers[0].activeClip = clip.id;
  s.sendLights();
  app.engine.previewTarget = { clip };
  s.list('midi')[0].out = { lights: { both: 0.1 } };
  s.sendLights();
  assert.deepEqual(sent.map((m) => m[2]), [0, 32, 95, 13]);
  s.settings.midi.outputs.length = 0;
  comp.layers[0].activeClip = null;
  s.sendLights();
  assert.equal(sent.length, 4);
});

test('OSC: valores, interruptores, opciones, consultas y salida por cambios', () => {
  const { s, comp, osc } = setup();
  assert.equal(s.osc('/composition/layers/1/video/opacity', [0.25]), true);
  assert.equal(comp.layers[0].opacity, 0.25);
  s.osc('/composition/bypassed', [1]); s.osc('/composition/bypassed', [1]);
  assert.equal(comp.bypass, true, 'con valor fija el estado, no alterna');
  s.osc('/composition/bypassed'); assert.equal(comp.bypass, false, 'sin valor alterna');
  s.osc('/composition/layers/1/video/mixer/blendmode', ['multiply']); assert.equal(comp.layers[0].blend, 'Multiply');
  s.osc('/composition/layers/1/video/mixer/blendmode', [1]); assert.equal(comp.layers[0].blend, 'Add');
  assert.equal(s.osc('/composition/layers/1/video/mixer/blendmode', ['nada']), false);
  assert.equal(s.osc('/composition/layers/9/master', [1]), false);
  s.osc('/composition/master', ['?']);
  assert.deepEqual(osc.pop(), { path: '/composition/master', value: 1, type: 'f' });
  Object.assign(s.settings.osc, { output: true, all: true });
  s.sendOsc();
  const total = osc.length;
  assert.ok(total > 60 && osc.some((m) => m.path === '/composition/layers/3/clips/9/connect'));
  comp.master = 0.5;
  s.sendOsc();
  assert.deepEqual(osc.slice(total), [{ path: '/composition/master', value: 0.5, type: 'f' }]);
});

test('los juegos se guardan, y un archivo dañado no impide arrancar', () => {
  const { s, app, storage, store } = setup();
  s.assign('key', 'comp.master', 'key:KeyM');
  assert.equal(s.addPreset('key', 'Show'), 'Show');
  assert.equal(s.list('key').length, 0);
  assert.equal(s.addPreset('key', 'Show'), 'Show 2');
  assert.equal(s.renamePreset('key', 'Show'), false);
  s.selectPreset('key', 'Principal');
  s.settings.dmx.inputs.push({ subnet: 0, universe: 1, offset: 0 });
  s.save();
  const again = new Shortcuts(app.commands, { storage });
  assert.equal(again.list('key').length, 1);
  assert.equal(again.settings.dmx.inputs[0].universe, 1);
  assert.equal(again.settings.osc.inPort, 7000);
  for (const bad of ['{dañado', 'null', '[]', '{"presets":{"key":{"active":"x","sets":{"a":[1,{"source":5}]}}},"settings":{"midi":null}}']) {
    store.set('realumen-control', bad);
    assert.deepEqual(new Shortcuts(app.commands, { storage }).list('key'), [], bad);
  }
  again.removePreset('key'); again.removePreset('key'); again.removePreset('key');
  assert.deepEqual(Object.keys(again.presets.key.sets), ['Principal']);
});

test('los códigos del archivo de atajos se traducen como los muestra la app de referencia', () => {
  // Códigos observados en juegos del usuario y su rótulo en pantalla.
  assert.equal(decodeMidi(98722966224784272n), 'midi:note:1:75');
  assert.equal(sourceLabel(decodeMidi(98722966224784272n)), '1/D#5');
  assert.equal(sourceLabel(decodeMidi(98722966224790160n)), '1/D7');
  assert.equal(decodeMidi(144115188075856304n), 'midi:cc:1:1');
  assert.equal(decodeKey(0x4d00000001n), 'key:Mayús+KeyM');
  assert.equal(decodeKey(0x3100000001n), 'key:Mayús+Digit1');
  assert.equal(decodeKey(0x1002700000003n), 'key:Ctrl+Mayús+ArrowRight');
  assert.equal(decodeKey(0x2000000000n), 'key:Space');
  assert.equal(decodeKey(0x2f00000000n), 'key:Slash');
  assert.equal(decodeKey(0x2f00000000n, new Map([['NumpadDivide', '/']])), 'key:NumpadDivide');
  assert.equal(decodeKey(0n), null);
});

// Puerto MIDI como el del navegador; `taken` simula que otro programa lo tiene abierto.
const fakePort = (name, taken = false) => ({
  name, state: 'connected', connection: 'closed', onmidimessage: null, taken,
  async open() { if (this.taken) throw new Error('ocupado'); this.connection = 'open'; return this; },
  async close() { this.connection = 'closed'; return this; },
  send() {},
});
const fakeAccess = (inputs, outputs) => ({ inputs: new Map(inputs.map((p) => [p, p])), outputs: new Map(outputs.map((p) => [p, p])) });

test('un controlador se usa solo después de elegirlo, y se recuerda al desenchufarlo', async () => {
  const { s, comp, app, storage } = setup();
  const [pad, light, synth] = [fakePort('Fire'), fakePort('Fire'), fakePort('Sintetizador')];
  await s.connectMidi(async () => fakeAccess([pad], [light, synth]));
  assert.deepEqual(s.devices(), [{ name: 'Fire', inputs: 'free', outputs: 'free' }, { name: 'Sintetizador', inputs: null, outputs: 'free' }]);
  assert.equal(pad.onmidimessage, null);
  s.useDevice('Fire', 'inputs', true);
  assert.equal(pad.connection, 'open');
  assert.equal(light.connection, 'closed', 'la salida se elige aparte');
  s.assign('midi', 'comp.master', 'midi:cc:1:7', 'Fire');
  pad.onmidimessage({ data: [0xb0, 7, 0] });
  assert.equal(comp.master, 0);

  pad.state = 'disconnected';
  s.access.onstatechange({ port: pad });
  assert.equal(s.devices()[0].inputs, 'gone');
  const again = new Shortcuts(app.commands, { storage });
  assert.deepEqual(again.settings.midi.inputs, ['Fire']);
  const back = fakePort('Fire');
  await again.connectMidi(async () => fakeAccess([back], []));
  assert.equal(back.connection, 'open', 'al volver a enchufarlo se abre solo');
  again.useDevice('Fire', 'inputs', false);
  assert.deepEqual([back.connection, back.onmidimessage], ['closed', null]);
});

test('un controlador tomado por otro programa se avisa y se puede reintentar', async () => {
  const { s } = setup();
  const pad = fakePort('Fire', true);
  s.settings.midi.inputs.push('Fire');
  await s.connectMidi(async () => fakeAccess([pad], []));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.devices()[0].inputs, 'busy');
  pad.taken = false;
  await s.connectMidi(async () => fakeAccess([pad], []));
  assert.equal(s.devices()[0].inputs, 'open');
  await s.connectMidi(async () => { throw new Error('sin permiso'); });
  assert.equal(s.error, 'sin permiso');
});
