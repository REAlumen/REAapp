import test from 'node:test';
import assert from 'node:assert/strict';
import { newClip, newComposition, ownActiveClip, setClip } from '../app/js/model.js';

const solid = () => newClip({ type: 'generator', gen: 'Color Sólido', values: [1, 0, 0] }, 'Rojo');

test('una capa toca el clip activo que está en sus propias celdas', () => {
  const comp = newComposition();
  const [l1] = comp.layers;
  const clip = solid();
  setClip(comp, l1.id, 0, clip);
  l1.activeClip = clip.id;
  assert.equal(ownActiveClip(comp, l1), clip);
});

test('un clip movido a otra capa deja de contar como activo en la capa de origen', () => {
  // Caso real: el clip pasó de la Capa 2 a la Capa 1 y la Capa 2 lo seguía tocando invisible.
  const comp = newComposition();
  const [l1, l2] = comp.layers;
  const clip = solid();
  setClip(comp, l2.id, 0, clip);
  l2.activeClip = clip.id;
  setClip(comp, l2.id, 0, null);
  setClip(comp, l1.id, 0, clip);
  assert.equal(ownActiveClip(comp, l2), null);
});

test('un clip activo que ya no existe no se resuelve', () => {
  const comp = newComposition();
  comp.layers[0].activeClip = 'no-existe';
  assert.equal(ownActiveClip(comp, comp.layers[0]), null);
});
