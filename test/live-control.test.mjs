import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CLIP_VOLUME, MIX_MODES, audioLevels, crossfadeWeight, migrateComposition, newClip, newComposition, resizeFactors, startTime,
} from '../app/js/model.js';
import { duplicateDeck, insertDeck, removeDeck } from '../app/js/grid-ops.js';
import { Commands, knobToSpeed, speedToKnob } from '../app/js/commands.js';
import { Shortcuts, parseMidi, sourceLabel } from '../app/js/shortcuts.js';

const near = (a, b, eps = 0.004) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('las curvas del crossfader dan los pesos medidos en la app de referencia', () => {
  // Fase -> peso de B, capturado por NDI con tools/oracle-crossfader.mjs.
  const measured = {
    linear: { '-1': 0, '-0.75': 0.126, '-0.5': 0.251, 0: 0.498, 0.5: 0.747, 0.75: 0.872, 1: 1 },
    gentle: { '-1': 0, '-0.75': 0.038, '-0.5': 0.147, '-0.25': 0.308, 0: 0.498, 0.25: 0.69, 0.75: 0.96, 1: 1 },
    fast: { '-0.75': 0, '-0.5': 0, '-0.25': 0.147, 0: 0.498, 0.25: 0.851, 0.5: 1 },
    cut: { '-1': 0, '-0.25': 0, 0: 1, 0.5: 1 },
  };
  for (const [curve, points] of Object.entries(measured)) for (const [phase, b] of Object.entries(points)) near(crossfadeWeight(Number(phase), curve), b);
});

test('el crossfader mezcla con 49 modos, como la app de referencia', () => assert.equal(MIX_MODES.length, 49));

test('un clip arranca según lo elegido para cuando vuelve', () => {
  const t = (away) => ({ in: 0.1, out: 0.9, away });
  assert.equal(startTime(t('restart'), 10, 5, 3), 1);
  assert.equal(startTime(t('continue'), 10, 5, 3), 5);
  assert.equal(startTime(t('relative'), 10, 5, 3), 3);
  assert.equal(startTime(t('continue'), 10, 9, 3), 1, 'si había terminado, empieza de nuevo');
  assert.equal(startTime(t('relative'), 10, 5, null), 1, 'sin clip anterior, empieza de nuevo');
  assert.equal(startTime(t('relative'), 10, 5, 40), 1, 'un tiempo fuera del clip no sirve');
});

test('los cuatro tamaños encajan un medio en la composición', () => {
  assert.deepEqual(resizeFactors('original', 960, 960, 1920, 1080), [1, 1]);
  assert.deepEqual(resizeFactors('fit', 960, 960, 1920, 1080), [1.125, 1.125]);
  assert.deepEqual(resizeFactors('fill', 960, 960, 1920, 1080), [2, 2]);
  assert.deepEqual(resizeFactors('stretch', 960, 960, 1920, 1080), [2, 1.125]);
});

test('el clip puede subir 12 dB y nada pasa de ahí', () => {
  const comp = newComposition();
  const clip = newClip({ type: 'video', path: 'a.mp4' }, 'a');
  clip.volume = MAX_CLIP_VOLUME;
  near(audioLevels(comp, comp.layers[0], clip).volume, 3.981);
  comp.master = 0.5;
  near(audioLevels(comp, comp.layers[0], clip).volume, 1.99);
  clip.volume = 100;
  comp.master = 1;
  near(audioLevels(comp, comp.layers[0], clip).volume, MAX_CLIP_VOLUME);
});

test('una composición anterior recibe los controles nuevos sin cambiar su aspecto', () => {
  const comp = newComposition();
  const clip = newClip({ type: 'image', path: 'a.png' }, 'a');
  for (const k of ['blend', 'resize', 'scaleW', 'scaleH', 'channels']) delete clip[k];
  delete clip.transport.away;
  for (const k of ['master', 'speed', 'pan', 'bypass', 'xfade']) delete comp[k];
  comp.decks[0].clips[`${comp.layers[0].id}:0`] = clip;
  migrateComposition(comp);
  assert.deepEqual([comp.master, comp.speed, comp.bypass, comp.xfade.curve], [1, 1, false, 'linear']);
  assert.deepEqual([clip.blend, clip.resize, clip.scaleW, clip.transport.away, clip.channels.a], ['layer', 'fit', 1, 'restart', true]);
});

test('duplicar y quitar decks conserva el deck a la vista', () => {
  const comp = newComposition();
  comp.decks[0].clips['x:0'] = newClip({ type: 'image', path: 'a.png' }, 'a');
  const copy = duplicateDeck(comp, 0);
  assert.equal(comp.activeDeck, 1);
  assert.notEqual(copy.clips['x:0'].id, comp.decks[0].clips['x:0'].id);
  insertDeck(comp, 0);
  comp.activeDeck = 3;
  assert.equal(removeDeck(comp, 0).length, 0);
  assert.equal(comp.activeDeck, 2);
  while (comp.decks.length > 1) removeDeck(comp, 0);
  assert.deepEqual(removeDeck(comp, 0), []);
  assert.equal(comp.activeDeck, 0);
});

const fakeApp = () => {
  const comp = newComposition();
  const calls = [];
  const engine = new Proxy({ clock: { nudge: 0 } }, { get: (o, k) => (k in o ? o[k] : (...a) => calls.push([k, ...a])) });
  const app = { comp, engine, calls, onCommand() {}, tapTempo() {}, setLayerFader: (l, k, v) => { l[k] = v; }, ui: { sel: {} } };
  app.commands = new Commands(app);
  return app;
};

test('los comandos por capa siguen a la rejilla y uno inexistente no rompe nada', () => {
  const app = fakeApp();
  assert.equal(app.commands.run('layer.3.master', 0.25), true);
  assert.equal(app.comp.layers[2].master, 0.25);
  app.comp.layers.pop();
  assert.equal(app.commands.run('layer.3.master', 1), false);
  assert.equal(app.commands.run('no.existe'), false);
  app.commands.run('comp.master', Number.NaN);
  assert.equal(app.comp.master, 0);
});

test('la velocidad queda en 1 con el mando al centro', () => {
  assert.equal(knobToSpeed(0.5), 1);
  assert.equal(knobToSpeed(1), 10);
  for (const s of [0, 0.3, 1, 4, 10]) near(knobToSpeed(speedToKnob(s)), s, 1e-9);
});

test('los mensajes MIDI se traducen a controles', () => {
  assert.deepEqual(parseMidi([0x90, 60, 127]), { source: 'midi:note:1:60', kind: 'button', value: 1 });
  assert.equal(parseMidi([0x90, 60, 0]).value, 0);
  assert.equal(parseMidi([0x81, 60, 64]).value, 0);
  assert.deepEqual(parseMidi([0xb2, 7, 127]), { source: 'midi:cc:3:7', kind: 'knob', value: 1 });
  assert.equal(parseMidi([0xe0, 127, 127]).value, 1);
  assert.equal(parseMidi([0xf8]), null);
  assert.equal(sourceLabel('midi:note:1:60'), 'MIDI nota Do4 · canal 1');
});

test('un atajo aprendido se guarda, actúa y suelta lo que mantiene', () => {
  const app = fakeApp();
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const s = new Shortcuts(app.commands, { storage });
  s.learn('layer.1.opacity');
  s.message([0xb0, 7, 10]);
  s.message([0xb0, 7, 127]);
  assert.equal(app.comp.layers[0].opacity, 1);

  s.learn('crossfader.b');
  s.keyDown({ code: 'KeyB' });
  app.calls.length = 0;
  s.keyDown({ code: 'KeyB' });
  s.keyDown({ code: 'KeyB', repeat: true });
  s.keyUp({ code: 'KeyB', shiftKey: true });
  assert.deepEqual(app.calls, [['pressSide', 'B', true], ['pressSide', 'B', false]]);

  // Un mando usado como botón solo actúa al cruzar la mitad.
  s.learn('comp.blackout');
  s.message([0xb0, 20, 1]);
  for (const v of [70, 90, 127, 10, 80]) s.message([0xb0, 20, v]);
  assert.equal(app.comp.bypass, false, 'dos cruces: enciende y apaga');

  assert.equal(new Shortcuts(app.commands, { storage }).list.length, 3);
  store.set('realumen-shortcuts', '{dañado');
  assert.deepEqual(new Shortcuts(app.commands, { storage }).list, []);
});
