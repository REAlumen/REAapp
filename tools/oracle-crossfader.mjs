// Mide el crossfader de la app de referencia sobre PrismaOracle por NDI: qué peso recibe cada lado según la fase
// y la curva. El movimiento al pulsar A o B está en oracle-transport.mjs.
// Capa 1: degradado horizontal en A. Capa 2: degradado vertical en B.
import fs from 'node:fs';
import path from 'node:path';
import { connect, capture, close } from './ndi-capture.mjs';
import { referenceConfig } from './reference-config.mjs';

const BASE = process.env.REFERENCE_URL || 'http://127.0.0.1:8080/api/v1';
const ORACLE = 'PrismaOracle';
const OUT = path.resolve(import.meta.dirname, '../parity/oracle');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function comp() {
  const c = await (await fetch(`${BASE}/composition`, { signal: AbortSignal.timeout(15000) })).json();
  if (c.name?.value !== ORACLE) throw new Error(`La composición abierta es "${c.name?.value}", no ${ORACLE}. No se cambia nada.`);
  return c;
}
async function send(method, route, body, type = 'application/json') {
  const res = await fetch(BASE + route, { method, headers: { 'Content-Type': type }, body, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${method} ${route}: HTTP ${res.status}`);
}
const put = (route, obj) => send('PUT', route, JSON.stringify(obj));
const at = (o, keys) => keys.reduce((x, k) => x[k], o);

// La app de referencia puede dejar la opción siguiente al escribir un nombre: se comprueba leyendo.
async function choose(route, keys, read, target) {
  const now = read(await comp());
  if (now.value === target) return;
  const { options } = now;
  const i = options.indexOf(target);
  for (const value of [target, options[(i - 1 + options.length) % options.length]]) {
    await put(route, keys.reduceRight((v, k) => ({ [k]: v }), { value }));
    for (let n = 0; n < 5; n++) {
      await sleep(60);
      if (read(await comp()).value === target) return;
    }
  }
  throw new Error(`No se pudo elegir ${target}`);
}
const chooseComp = (keys, target) => choose('/composition', keys, (c) => at(c, keys), target);
const chooseLayer = (n, keys, target) => choose(`/composition/layers/${n}`, keys, (c) => at(c.layers[n - 1], keys), target);

const c = await comp();
for (const n of [1, 2]) {
  await send('POST', `/composition/layers/${n}/clips/1/open`, 'source:///video/Gradient', 'text/plain');
  await sleep(400);
  const route = `/composition/layers/${n}/clips/1`;
  await put(route, { video: { opacity: { value: 1 }, sourceparams: { 'Color 1': { value: '#000000ff' }, 'Color 2': { value: '#ffffffff' } } } });
  await choose(route, ['video', 'sourceparams', 'Type'], (s) => s.layers[n - 1].clips[0].video.sourceparams.Type, n === 1 ? 'Horizontal' : 'Vertical');
  await send('POST', `${route}/connect`, '', 'text/plain');
  await put(`/composition/layers/${n}`, { video: { opacity: { value: 1 } }, bypassed: { value: false } });
  await chooseLayer(n, ['video', 'mixer', 'Blend Mode'], 'Alpha');
}
for (let n = 3; n <= c.layers.length; n++) await send('POST', `/composition/layers/${n}/clear`, '', 'text/plain');

// Se ajusta salida = a·A + b·B por mínimos cuadrados sobre una rejilla.
const grid = (f) => {
  const out = [];
  for (let j = 1; j < 16; j++) for (let i = 1; i < 16; i++) out.push(f.data[(Math.round((j / 16) * (f.height - 1)) * f.width + Math.round((i / 16) * (f.width - 1))) * 4]);
  return out;
};
const fit = (out, A, B) => {
  let aa = 0; let ab = 0; let bb = 0; let ao = 0; let bo = 0;
  out.forEach((o, k) => { aa += A[k] * A[k]; ab += A[k] * B[k]; bb += B[k] * B[k]; ao += A[k] * o; bo += B[k] * o; });
  const d = aa * bb - ab * ab;
  const a = (ao * bb - bo * ab) / d;
  const b = (bo * aa - ao * ab) / d;
  const err = out.reduce((s, o, k) => s + Math.abs(o - a * A[k] - b * B[k]), 0) / out.length;
  return [a, b, err].map((v) => Math.round(v * 1000) / 1000);
};

const recv = await connect(referenceConfig().ndiSource);
const shot = async () => grid(await capture(recv, 60));
const phase = async (value) => { await put('/composition', { crossfader: { phase: { value } } }); };
const file = path.join(OUT, 'crossfader.json');
const result = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { curves: {}, sides: {}, modes: {} };
const save = () => fs.writeFileSync(file, `${JSON.stringify(result, null, 1)}\n`);

await chooseLayer(1, ['crossfadergroup'], 'A');
await chooseLayer(2, ['crossfadergroup'], 'B');
await chooseComp(['crossfader', 'mixer', 'Blend Mode'], 'Alpha');
await chooseComp(['crossfader', 'curve'], 'Linear');
await phase(-1); const A = await shot();
await phase(1); const B = await shot();
console.log('A sola', A.slice(0, 15).join(','), '| B sola', B.filter((_, k) => k % 15 === 0).join(','));

const only = process.argv[2];
for (const curve of only === 'sides' ? [] : ['Linear', 'Gentle', 'Fast', 'Cut']) {
  await chooseComp(['crossfader', 'curve'], curve);
  result.curves[curve] = {};
  for (const p of [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1]) {
    await phase(p);
    result.curves[curve][p] = fit(await shot(), A, B);
  }
  console.log(curve, JSON.stringify(result.curves[curve]));
  save();
}
await chooseComp(['crossfader', 'curve'], 'Linear');

// Capas sin lado junto a capas con lado: qué queda encima y si el crossfader las toca.
for (const [a, b] of [['None', 'B'], ['A', 'None'], ['B', 'A']]) {
  await chooseLayer(1, ['crossfadergroup'], a);
  await chooseLayer(2, ['crossfadergroup'], b);
  for (const p of [-1, 0, 1]) { await phase(p); result.sides[`${a}/${b}@${p}`] = fit(await shot(), A, B); }
}
console.log('lados', JSON.stringify(result.sides));
// Tres capas (1 degradado horizontal, 2 vertical, 3 blanca): a qué altura entra la mezcla de A y B.
if (only === 'stack') {
  const route = '/composition/layers/3/clips/1';
  await send('POST', `${route}/open`, 'source:///video/Gradient', 'text/plain');
  await sleep(400);
  await put(route, { video: { opacity: { value: 1 }, sourceparams: { 'Color 1': { value: '#ffffffff' }, 'Color 2': { value: '#ffffffff' } } } });
  await put('/composition/layers/3', { video: { opacity: { value: 1 } }, bypassed: { value: false } });
  await chooseLayer(3, ['video', 'mixer', 'Blend Mode'], 'Alpha');
  await send('POST', `${route}/connect`, '', 'text/plain');
  for (const sides of [['A', 'None', 'B'], ['B', 'None', 'A'], ['None', 'A', 'A'], ['A', 'A', 'None']]) {
    for (const [n, side] of sides.entries()) await chooseLayer(n + 1, ['crossfadergroup'], side);
    for (const p of [-1, 0, 1]) { await phase(p); const s = await shot(); console.log(sides.join('/'), '@', p, 'capa1', A[47], 'capa2', B[47], 'capa3 255 sale', s[47]); }
  }
  await send('POST', '/composition/layers/3/clear', '', 'text/plain');
  await chooseLayer(3, ['crossfadergroup'], 'None');
  await phase(0);
  process.exit(0);
}

// Capa 1 sin lado y capa 2 en B, al centro: distingue si las capas sin lado entran en las dos mezclas.
const point = async (label) => { await phase(0); const s = await shot(); result.sides[label] = { a: A[112], b: B[112], sale: s[112], pocoA: [A[3 * 15 + 2], B[3 * 15 + 2], s[3 * 15 + 2]] }; };
await chooseLayer(1, ['crossfadergroup'], 'None');
await chooseLayer(2, ['crossfadergroup'], 'B');
await chooseLayer(2, ['video', 'mixer', 'Blend Mode'], 'Add');
await point('sin lado + B en Add, mezclador Alpha');
await chooseComp(['crossfader', 'mixer', 'Blend Mode'], 'Add');
await point('sin lado + B en Add, mezclador Add');
await chooseLayer(2, ['video', 'mixer', 'Blend Mode'], 'Alpha');
await point('sin lado + B en Alpha, mezclador Add');
await chooseLayer(2, ['crossfadergroup'], 'None');
await put('/composition/layers/2', { bypassed: { value: true } });
await point('solo capas sin lado, mezclador Add');
await put('/composition/layers/2', { bypassed: { value: false } });
console.log('sin lado', JSON.stringify(result.sides));
await chooseComp(['crossfader', 'mixer', 'Blend Mode'], 'Alpha');
await chooseLayer(1, ['crossfadergroup'], 'A');
await chooseLayer(2, ['crossfadergroup'], 'B');

// Con mezcla Add el centro debería sumar los dos lados.
await chooseComp(['crossfader', 'mixer', 'Blend Mode'], 'Add');
for (const p of [-0.5, 0, 0.5]) { await phase(p); const s = await shot(); result.modes[`Add@${p}`] = { fit: fit(s, A, B), max: Math.max(...s), mid: s[112], A: A[112], B: B[112] }; }
console.log('Add', JSON.stringify(result.modes));
await chooseComp(['crossfader', 'mixer', 'Blend Mode'], 'Alpha');
save();
close(recv);

await phase(0);
process.exit(0);
