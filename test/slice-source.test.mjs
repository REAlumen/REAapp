import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateComposition, newComposition, newSlice, sliceLayer } from '../app/js/model.js';

test('un slice nuevo usa la composición y sigue el bypass y solo de su capa', () => {
  const s = newSlice(1, 1920, 1080);
  assert.deepEqual(s.inputSource, { type: 'composition' });
  assert.equal(s.inputBypassSolo, true);
});

test('un slice guardado antes de existir la fuente se abre usando la composición', () => {
  const comp = newComposition();
  const s = comp.screens[0].slices[0];
  delete s.inputSource;
  delete s.inputBypassSolo;
  migrateComposition(comp);
  assert.deepEqual(s.inputSource, { type: 'composition' });
  assert.equal(s.inputBypassSolo, true);
});

test('la capa de un slice se resuelve por id, y una capa borrada no se resuelve', () => {
  const comp = newComposition();
  const s = comp.screens[0].slices[0];
  assert.equal(sliceLayer(comp, s), null);
  s.inputSource = { type: 'layer', layer: comp.layers[1].id };
  assert.equal(sliceLayer(comp, s), comp.layers[1]);
  comp.layers.splice(1, 1);
  assert.equal(sliceLayer(comp, s), null);
});
