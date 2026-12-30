import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CLIP_VOLUME, MIX_MODES, audioLevels, crossfadeWeight, migrateComposition, newClip, newComposition, resizeFactors, startTime,
} from '../app/js/model.js';
import { duplicateDeck, insertDeck, removeDeck } from '../app/js/grid-ops.js';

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
