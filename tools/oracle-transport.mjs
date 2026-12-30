// Observa por la API el movimiento de la fase del crossfader al pulsar A o B, y la posición del clip con cada
// modo de reproducción y de regreso, sobre PrismaOracle. No necesita la salida NDI.
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.REFERENCE_URL || 'http://127.0.0.1:8080/api/v1';
const ORACLE = 'PrismaOracle';
const OUT = path.resolve(import.meta.dirname, '../parity/oracle');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = async (route) => (await fetch(BASE + route, { signal: AbortSignal.timeout(15000) })).json();
async function send(method, route, body, type = 'application/json') {
  const res = await fetch(BASE + route, { method, headers: { 'Content-Type': type }, body, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${method} ${route}: HTTP ${res.status}`);
}
const put = (route, obj) => send('PUT', route, JSON.stringify(obj));
const wrap = (keys, v) => keys.reduceRight((x, k) => ({ [k]: x }), v);
const at = (o, keys) => keys.reduce((x, k) => x[k], o);

async function choose(route, keys, target) {
  const { options } = at(await json(route), keys);
  const i = options.indexOf(target);
  for (const value of [target, options[(i - 1 + options.length) % options.length]]) {
    await put(route, wrap(keys, { value }));
    for (let n = 0; n < 5; n++) {
      await sleep(50);
      if (at(await json(route), keys).value === target) return;
    }
  }
  throw new Error(`No se pudo elegir ${target}`);
}
// Solo se guardan los cambios de una serie.
const changes = (list) => list.filter((x, k) => k === 0 || k === list.length - 1 || x[1] !== list[k - 1][1]);
const only = process.argv[2];
const result = { behaviours: {}, playmodes: {}, away: {} };

if ((await json('/composition')).name?.value !== ORACLE) throw new Error(`Abre ${ORACLE} en la app de referencia. No se cambia nada.`);

for (const behaviour of ['Cut', 'Cut & Return', 'Jump', 'Fade (Legacy)']) {
  await choose('/composition', ['crossfader', 'behaviour'], behaviour);
  const trace = {};
  for (const [side, start] of [['sideb', -1], ['sideb', -0.5], ['sidea', 0.5]]) {
    await put('/composition', { crossfader: { phase: { value: start } } });
    await sleep(80);
    // El botón actúa al pasar de suelto a pulsado: se suelta antes de cada pulsación.
    await put('/composition', { crossfader: { [side]: { value: false } } });
    await sleep(60);
    await put('/composition', { crossfader: { [side]: { value: true } } });
    const t0 = Date.now();
    const list = [];
    while (Date.now() - t0 < 1200) { list.push([Date.now() - t0, Math.round((await json('/composition')).crossfader.phase.value * 1000) / 1000]); await sleep(40); }
    trace[`${side} desde ${start}`] = changes(list);
    const read = async () => Math.round((await json('/composition')).crossfader.phase.value * 1000) / 1000;
    await put('/composition', { crossfader: { [side]: { value: false } } });
    await sleep(400);
    const released = await read();
    await put('/composition', { crossfader: { [side]: { value: true } } });
    await sleep(400);
    trace[`${side} desde ${start}`].push(['al soltar', released], ['segunda pulsación', await read()]);
  }
  result.behaviours[behaviour] = trace;
  console.log(behaviour, JSON.stringify(trace));
}
await choose('/composition', ['crossfader', 'behaviour'], 'Cut');
await put('/composition', { crossfader: { phase: { value: 0 } } });
if (only === 'crossfader') process.exit(0);

const clip = (n) => `/composition/layers/1/clips/${n}`;
for (const n of [1, 2]) {
  await send('POST', `${clip(n)}/open`, 'source:///video/Gradient', 'text/plain');
  await sleep(300);
  await put(clip(n), { transport: { controls: { duration: { value: n === 1 ? 2 : 4 } } } });
}
const read = async (n) => { const c = await json(clip(n)); return { t: Math.round(c.transport.position.value), max: c.transport.position.max, on: c.connected.value }; };
for (const mode of ['Loop', 'Bounce', 'Random', 'Play Once & Clear', 'Play Once & Hold']) {
  await choose(clip(1), ['transport', 'controls', 'playmode'], mode);
  await send('POST', `${clip(1)}/connect`, '', 'text/plain');
  const t0 = Date.now();
  const list = [];
  while (Date.now() - t0 < 5000) { const r = await read(1); list.push(`${Date.now() - t0}:${r.t}${r.on.startsWith('Connected') ? '' : `(${r.on})`}`); await sleep(110); }
  result.playmodes[mode] = list;
  console.log(mode, list.join(' '));
}
await choose(clip(1), ['transport', 'controls', 'playmode'], 'Loop');

for (const away of ['Restart', 'Continue', 'Relative']) {
  await choose(clip(1), ['transport', 'controls', 'playmodeaway'], away);
  await send('POST', `${clip(1)}/connect`, '', 'text/plain'); await sleep(700);
  const left = await read(1);
  await send('POST', `${clip(2)}/connect`, '', 'text/plain'); await sleep(2000);
  const other = await read(2);
  await send('POST', `${clip(1)}/connect`, '', 'text/plain');
  const back = await read(1);
  result.away[away] = { alSalir: left, otroClip: other, alVolver: back };
  console.log(away, JSON.stringify(result.away[away]));
}
await choose(clip(1), ['transport', 'controls', 'playmodeaway'], 'Restart');
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'transport.json'), `${JSON.stringify(result, null, 1)}\n`);
process.exit(0);
