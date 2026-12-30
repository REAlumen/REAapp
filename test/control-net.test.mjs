import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { createRequire } from 'node:module';

const { ControlNet, buildBundle, buildOsc, parseArtnet, parseOsc, pollReply } = createRequire(import.meta.url)('../control-net.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const artDmx = (subnet, universe, channels) => {
  const b = Buffer.alloc(18 + channels.length);
  b.write('Art-Net\0', 0, 'latin1');
  b.writeUInt16LE(0x5000, 8);
  b.writeUInt16BE(14, 10);
  b[14] = (subnet << 4) | universe;
  b.writeUInt16BE(channels.length, 16);
  Buffer.from(channels).copy(b, 18);
  return b;
};
const poll = () => { const b = Buffer.alloc(14); b.write('Art-Net\0', 0, 'latin1'); b.writeUInt16LE(0x2000, 8); return b; };

test('un paquete Art-Net dañado se descarta', () => {
  assert.deepEqual([...parseArtnet(artDmx(2, 5, [1, 2])).data], [1, 2]);
  assert.equal(parseArtnet(artDmx(2, 5, [1, 2])).subnet, 2);
  assert.equal(parseArtnet(Buffer.from('Art-Net\0')), null);
  assert.equal(parseArtnet(artDmx(0, 0, [1, 2, 3]).subarray(0, 19)), null, 'cortado');
  const long = artDmx(0, 0, [1]);
  long.writeUInt16BE(5000, 16);
  assert.equal(parseArtnet(long), null);
  assert.equal(parseArtnet(Buffer.from('hola mundo, esto no es Art-Net')), null);
});

test('OSC: ida y vuelta, grupos y paquetes dañados', () => {
  assert.deepEqual(parseOsc(buildOsc({ path: '/a/b', value: 0.5, type: 'f' })), [{ path: '/a/b', args: [0.5] }]);
  assert.deepEqual(parseOsc(buildOsc({ path: '/abc', value: 3, type: 'i' })), [{ path: '/abc', args: [3] }]);
  assert.deepEqual(parseOsc(buildBundle([{ path: '/a', value: 1, type: 'i' }, { path: '/b', value: 0, type: 'f' }])).map((m) => m.path), ['/a', '/b']);
  assert.deepEqual(parseOsc(Buffer.from('/x\0\0,s\0\0Add\0')), [{ path: '/x', args: ['Add'] }]);
  assert.deepEqual(parseOsc(Buffer.from('/x\0\0')), [{ path: '/x', args: [] }]);
  for (const bad of ['', 'abc', '/x\0\0,ff\0', '/sinfin!', '#bundle\0', `#bundle\0${'\0'.repeat(8)}\x7f\xff\xff\xff`]) assert.deepEqual(parseOsc(Buffer.from(bad, 'latin1')), []);
  let nested = buildOsc({ path: '/a', value: 1, type: 'i' });
  for (let i = 0; i < 40; i++) { const size = Buffer.alloc(4); size.writeInt32BE(nested.length); nested = Buffer.concat([Buffer.from(`#bundle\0${'\0'.repeat(8)}`), size, nested]); }
  assert.deepEqual(parseOsc(nested), [], 'grupos dentro de grupos sin fin');
});

test('DMX por la red: solo cambios, con corrimiento y por universo', async () => {
  const got = [];
  const net = new ControlNet((type, data) => { if (type === 'dmx') got.push(...data); });
  const port = 26454;
  net.configure({ osc: {}, dmx: { port, address: '127.0.0.1', node: 'Prueba', inputs: [{ subnet: 0, universe: 1, offset: 0 }, { subnet: 0, universe: 2, offset: 10 }] } });
  const s = dgram.createSocket('udp4');
  const reply = new Promise((r) => { s.on('message', r); });
  const send = (b) => new Promise((r) => { s.send(b, port, '127.0.0.1', r); });
  await sleep(60);
  await send(artDmx(0, 1, [0, 255, 7])); await sleep(50);
  assert.deepEqual(got, [], 'el primer cuadro solo trae el estado de la consola');
  await send(artDmx(0, 1, [0, 100, 7]));
  await send(artDmx(0, 2, [0])); await sleep(30); await send(artDmx(0, 2, [9]));
  await send(artDmx(0, 3, [50])); await send(artDmx(1, 1, [50])); await send(Buffer.from('basura'));
  await sleep(60);
  assert.deepEqual(got, [[1, 2, 100], [2, 11, 9]]);
  await send(poll());
  const r = await Promise.race([reply, sleep(500)]);
  assert.equal(r?.readUInt16LE(8), 0x2100, 'responde a la búsqueda de nodos');
  assert.equal(r.toString('latin1', 26, 32), 'Prueba');
  assert.equal(pollReply('x', '1.2.3.4').length, 239);
  net.close();
  s.close();
});

test('OSC por la red: recibe, envía y avisa si no puede abrir el puerto', async () => {
  const got = [];
  const a = new ControlNet((type, data) => { if (type === 'osc') got.push(...data); });
  const osc = { input: true, inPort: 27000, output: true, host: '127.0.0.1', outPort: 27000, bundle: true };
  a.configure({ dmx: { inputs: [] }, osc });
  await sleep(60);
  a.send([{ path: '/composition/master', value: 0.25, type: 'f' }]);
  await sleep(60);
  assert.deepEqual(got, [{ path: '/composition/master', args: [0.25] }]);
  a.close();
  // Una dirección que este equipo no tiene: por ejemplo, el adaptador elegido ya no está conectado.
  let status = null;
  const b = new ControlNet((type, data) => { if (type === 'status') status = data; });
  b.configure({ osc: {}, dmx: { port: 26455, address: '203.0.113.9', inputs: [{ subnet: 0, universe: 0, offset: 0 }] } });
  await sleep(80);
  b.close();
  assert.ok(status?.dmx, 'un puerto que no se puede abrir se informa sin detener la app');
});
