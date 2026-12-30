// Control por red: entrada DMX por Art-Net y entrada y salida OSC, ambos por UDP. Solo se abre un puerto cuando la
// persona activa esa entrada en Preferencias. Los paquetes son hostiles: uno mal formado se descarta.
// Art-Net: https://art-net.org.uk · OSC 1.0: https://opensoundcontrol.stanford.edu/spec-1_0.html
const dgram = require('dgram');
const os = require('os');

const ARTNET_ID = Buffer.from('Art-Net\0');
const OP_POLL = 0x2000;
const OP_POLL_REPLY = 0x2100;
const OP_DMX = 0x5000;
const ARTNET_PORT = 6454;

// Paquete Art-Net -> { op, subnet, universe, data } o null.
function parseArtnet(buf) {
  if (buf.length < 12 || !buf.subarray(0, 8).equals(ARTNET_ID)) return null;
  const op = buf.readUInt16LE(8);
  if (op !== OP_DMX) return { op };
  if (buf.length < 19) return null;
  const length = buf.readUInt16BE(16);
  if (length < 1 || length > 512 || buf.length < 18 + length) return null;
  return { op, net: buf[15], subnet: buf[14] >> 4, universe: buf[14] & 15, data: buf.subarray(18, 18 + length) };
}

// Respuesta a una consola que busca nodos en la red, para que esta app aparezca en su lista.
function pollReply(name, address, input = { subnet: 0, universe: 0 }) {
  const b = Buffer.alloc(239);
  ARTNET_ID.copy(b);
  b.writeUInt16LE(OP_POLL_REPLY, 8);
  address.split('.').forEach((n, i) => { b[10 + i] = Number(n); });
  b.writeUInt16LE(ARTNET_PORT, 14);
  b[19] = input.subnet;
  b.write(name.slice(0, 17), 26, 'latin1');
  b.write(name.slice(0, 63), 44, 'latin1');
  b[173] = 1; // Un puerto, que recibe DMX desde la red.
  b[174] = 0x80;
  b[182] = 0x80;
  b[190] = input.universe;
  return b;
}

// ---- OSC ----
const pad = (n) => (n + 3) & ~3;

function readString(buf, at) {
  const end = buf.indexOf(0, at);
  if (end < 0) throw new Error('texto sin fin');
  return [buf.toString('utf8', at, end), pad(end + 1)];
}

// Paquete OSC -> lista de { path, args }. Entra en los paquetes agrupados hasta cierta profundidad.
function parseOsc(buf, depth = 0) {
  if (depth > 8 || buf.length < 4 || buf.length % 4) return [];
  try {
    const [head, next] = readString(buf, 0);
    if (head === '#bundle') {
      const out = [];
      for (let at = next + 8; at + 4 <= buf.length;) {
        const size = buf.readInt32BE(at);
        at += 4;
        if (size <= 0 || at + size > buf.length) break;
        out.push(...parseOsc(buf.subarray(at, at + size), depth + 1));
        at += size;
      }
      return out;
    }
    if (head[0] !== '/') return [];
    if (next >= buf.length) return [{ path: head, args: [] }];
    const [tags, start] = readString(buf, next);
    let at = start;
    const args = [];
    for (const tag of tags.slice(1)) {
      if (tag === 'i') { args.push(buf.readInt32BE(at)); at += 4; } else if (tag === 'f') { args.push(buf.readFloatBE(at)); at += 4; } else if (tag === 'd') { args.push(buf.readDoubleBE(at)); at += 8; } else if (tag === 's') { const [s, n] = readString(buf, at); args.push(s); at = n; } else if (tag === 'T') args.push(1);
      else if (tag === 'F') args.push(0);
      else break;
    }
    return [{ path: head, args }];
  } catch {
    return [];
  }
}

const oscString = (s) => { const b = Buffer.from(`${s}\0`); return Buffer.concat([b, Buffer.alloc(pad(b.length) - b.length)]); };

function buildOsc({ path, value, type }) {
  const arg = Buffer.alloc(4);
  if (type === 'i') arg.writeInt32BE(Math.round(value)); else arg.writeFloatBE(value);
  return Buffer.concat([oscString(path), oscString(`,${type}`), arg]);
}

function buildBundle(messages) {
  const parts = [oscString('#bundle'), Buffer.from([0, 0, 0, 0, 0, 0, 0, 1])]; // Marca de tiempo 1: ejecutar ya.
  for (const m of messages) {
    const body = buildOsc(m);
    const size = Buffer.alloc(4);
    size.writeInt32BE(body.length);
    parts.push(size, body);
  }
  return Buffer.concat(parts);
}

const adapters = () => Object.entries(os.networkInterfaces()).flatMap(([name, list]) => list.filter((a) => a.family === 'IPv4').map((a) => ({ name, address: a.address })));

class ControlNet {
  // `emit(tipo, datos)`: 'dmx' con [[lumiverse, canal, valor]], 'osc' con [{ path, args }] y 'status'.
  constructor(emit) {
    this.emit = emit;
    this.status = { dmx: null, osc: null };
    this.levels = new Map();
    this.pending = new Map();
  }

  open(kind, port, address, onMessage) {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const report = (text) => { this.status[kind] = text; this.emit('status', { ...this.status }); };
    socket.on('error', (err) => {
      report(err.code === 'EADDRINUSE' ? `El puerto ${port} ya lo usa otro programa` : err.message);
      try { socket.close(); } catch { /* ya cerrado */ }
    });
    socket.on('message', (buf, from) => { try { onMessage(buf, from, socket); } catch { /* paquete descartado */ } });
    try {
      socket.bind(port, address || undefined, () => { try { socket.setBroadcast(true); } catch { /* sin difusión */ } report(null); });
    } catch (err) { report(err.message); }
    return socket;
  }

  // Aplica las preferencias: cierra lo anterior y abre solo lo activado.
  configure({ dmx, osc }) {
    this.close();
    this.oscTarget = osc.output ? { host: osc.host, port: osc.outPort, bundle: osc.bundle } : null;
    if (dmx.inputs.length) this.dmxSocket = this.open('dmx', dmx.port || ARTNET_PORT, dmx.address, (buf, from, socket) => this.artnet(buf, from, socket, dmx));
    if (osc.input) this.oscSocket = this.open('osc', osc.inPort, '', (buf) => { const list = parseOsc(buf); if (list.length) this.emit('osc', list); });
    // Una consola envía 44 cuadros por segundo de 512 canales: se agrupan los cambios.
    if (dmx.inputs.length) this.timer = setInterval(() => this.flush(), 16);
  }

  artnet(buf, from, socket, dmx) {
    const p = parseArtnet(buf);
    if (!p) return;
    if (p.op === OP_POLL) {
      const mine = dmx.address || adapters().find((a) => a.address.split('.').slice(0, 3).join('.') === from.address.split('.').slice(0, 3).join('.'))?.address || '127.0.0.1';
      socket.send(pollReply(dmx.node || 'REAlumen', mine, dmx.inputs[0]), from.port, from.address);
      return;
    }
    if (p.op !== OP_DMX || p.net !== 0) return;
    dmx.inputs.forEach((input, i) => {
      if (input.subnet !== p.subnet || input.universe !== p.universe) return;
      const key = `${i}`;
      const first = !this.levels.has(key);
      const last = this.levels.get(key) || new Uint8Array(512);
      this.levels.set(key, last);
      for (let c = 0; c < p.data.length; c++) {
        if (p.data[c] === last[c]) continue;
        last[c] = p.data[c];
        const channel = c + 1 + (input.offset || 0);
        // El primer cuadro solo trae el estado de la consola: no debe disparar nada por sorpresa.
        if (!first && channel >= 1 && channel <= 512) this.pending.set(`${i + 1}:${channel}`, [i + 1, channel, p.data[c]]);
      }
    });
  }

  flush() {
    if (!this.pending.size) return;
    const list = [...this.pending.values()];
    this.pending.clear();
    this.emit('dmx', list);
  }

  send(messages) {
    const t = this.oscTarget;
    if (!t || !messages.length) return;
    this.sender ??= dgram.createSocket('udp4').on('error', () => {});
    const packets = t.bundle ? [] : messages.map(buildOsc);
    if (t.bundle) for (let i = 0; i < messages.length; i += 20) packets.push(buildBundle(messages.slice(i, i + 20)));
    for (const p of packets) this.sender.send(p, t.port, t.host, () => {});
  }

  close() {
    clearInterval(this.timer);
    for (const k of ['dmxSocket', 'oscSocket', 'sender']) {
      try { this[k]?.close(); } catch { /* ya cerrado */ }
      this[k] = null;
    }
    this.levels.clear();
    this.pending.clear();
    this.status = { dmx: null, osc: null };
  }
}

module.exports = { ControlNet, adapters, buildBundle, buildOsc, parseArtnet, parseOsc, pollReply };
