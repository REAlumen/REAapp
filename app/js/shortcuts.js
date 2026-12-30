// Atajos de teclado, MIDI y DMX, y mensajes OSC, hacia el registro de comandos. Se guardan en este equipo, no en
// la composición, porque dependen del controlador de cada persona. Cada tipo tiene varios juegos de atajos.
//
// Un atajo es { source, command, mode, min, max, invert, axis, step, loop, device, out }.
//   source: key:Mayús+KeyM · midi:note:1:60 · midi:cc:1:7 · midi:bend:1 · dmx:1:20
export const TYPES = ['key', 'midi', 'osc', 'dmx'];
const STORE = 'realumen-control';
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FIRST = 'Principal';
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

// Luz que se devuelve al controlador en cada estado, como fracción de 127 (valores leídos de un mapa del usuario).
export const LIGHTS = { off: 0, on: 1, empty: 0, disconnected: 0.25, previewing: 0.5, connected: 0.75, both: 1 };

export const defaultSettings = () => ({
  // Dispositivos elegidos por la persona, por nombre: se recuerdan aunque estén desenchufados.
  midi: { inputs: [], outputs: [], middleC: 4 },
  osc: { input: false, inPort: 7000, output: false, host: '127.0.0.1', outPort: 7001, bundle: false, all: false },
  dmx: { inputs: [], node: 'REAlumen', address: '' },
});

// Convierte un mensaje MIDI en { source, kind, value } o null si no se usa.
export function parseMidi(data) {
  const [status, a = 0, b = 0] = data;
  const channel = (status & 15) + 1;
  const type = status & 0xf0;
  if (type === 0x90) return { source: `midi:note:${channel}:${a}`, kind: 'button', value: b / 127 };
  if (type === 0x80) return { source: `midi:note:${channel}:${a}`, kind: 'button', value: 0 };
  if (type === 0xb0) return { source: `midi:cc:${channel}:${a}`, kind: 'knob', value: b / 127 };
  if (type === 0xe0) return { source: `midi:bend:${channel}`, kind: 'knob', value: (a | (b << 7)) / 16383 };
  return null;
}

export const noteName = (n, middleC = 4) => `${NOTES[n % 12]}${Math.floor(n / 12) - 5 + middleC}`;

const KEY_NAMES = { Space: 'Espacio', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Enter: 'Intro', Tab: 'Tab', Home: 'Inicio', End: 'Fin', PageUp: 'RePág', PageDown: 'AvPág', Insert: 'Insert' };
// `layout` traduce la tecla física a lo que tiene impreso en el teclado de la persona.
export function sourceLabel(source, { middleC = 4, layout = null } = {}) {
  const [type, kind, channel, number] = source.split(':');
  if (type === 'dmx') return `${kind}/${channel}`;
  if (type === 'midi') return `${channel}/${kind === 'note' ? noteName(Number(number), middleC) : kind === 'cc' ? `CC ${number}` : 'Bend'}`;
  const parts = source.slice(4).split('+');
  const code = parts.pop();
  const name = KEY_NAMES[code] || layout?.get(code)?.toUpperCase() || code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
  return [...parts, name].join(' + ');
}

export const keySource = (e) => `key:${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Mayús+' : ''}${e.code}`;
export const isModifier = (code) => /^(Control|Shift|Alt|Meta|CapsLock)/.test(code);

// Modos posibles según de dónde viene la señal y qué controla. El primero es el inicial.
export function modesFor(source, kind) {
  if (!['value', 'choice'].includes(kind)) return [];
  const knob = /^(midi:(cc|bend)|dmx)/.test(source);
  if (knob) return source.startsWith('midi:cc') ? ['absolute', 'relative', 'button'] : ['absolute', 'button'];
  if (kind === 'choice') return ['toggle', 'value'];
  return source.startsWith('key:') ? ['toggle', 'mouse', 'value'] : ['toggle', 'value'];
}

export class Shortcuts {
  constructor(commands, { storage = globalThis.localStorage, onChange = () => {}, onOutput = () => {} } = {}) {
    this.commands = commands;
    this.storage = storage;
    this.onChange = onChange;
    this.onOutput = onOutput; // Mensajes OSC de salida.
    this.capture = null; // Mientras se editan, los atajos no actúan: cada señal llega aquí.
    this.held = new Map(); // Tecla física -> señal que la pulsó, para soltarla aunque cambien los modificadores.
    this.pressed = new WeakMap(); // Último estado de cada mando usado como botón.
    this.drags = new Set(); // Atajos en modo ratón cuya tecla sigue pulsada.
    this.inputs = [];
    this.outputs = [];
    this.busy = new Set(); // Puertos elegidos que no se pudieron abrir, casi siempre por otro programa.
    this.monitor = [];
    this.layout = null;
    this.error = null;
    this.load();
  }

  // ---- Guardado y juegos de atajos ----
  load() {
    let saved = {};
    try { saved = JSON.parse(this.storage.getItem(STORE) || '{}') || {}; } catch { /* dañado: se empieza de nuevo */ }
    const base = defaultSettings();
    this.settings = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, { ...v, ...saved.settings?.[k] }]));
    this.presets = {};
    for (const type of TYPES) {
      const from = saved.presets?.[type];
      const sets = {};
      for (const [name, list] of Object.entries(from?.sets || {})) if (Array.isArray(list)) sets[name] = list.filter((x) => typeof x?.source === 'string' && typeof x?.command === 'string');
      if (!Object.keys(sets).length) sets[FIRST] = [];
      this.presets[type] = { active: Object.hasOwn(sets, from?.active) ? from.active : Object.keys(sets)[0], sets };
    }
    this.sent = new Map();
  }

  save() {
    try { this.storage.setItem(STORE, JSON.stringify({ settings: this.settings, presets: this.presets })); } catch { /* sin almacenamiento, duran esta sesión */ }
    this.sent.clear();
    this.onChange();
  }

  list(type) { const p = this.presets[type]; return p.sets[p.active]; }

  selectPreset(type, name) {
    if (Object.hasOwn(this.presets[type].sets, name)) this.presets[type].active = name;
    this.save();
  }

  addPreset(type, name, list = []) {
    const { sets } = this.presets[type];
    let free = name || FIRST;
    for (let n = 2; Object.hasOwn(sets, free); n++) free = `${name} ${n}`;
    sets[free] = JSON.parse(JSON.stringify(list));
    this.selectPreset(type, free);
    return free;
  }

  renamePreset(type, name) {
    const p = this.presets[type];
    if (!name || Object.hasOwn(p.sets, name)) return false;
    p.sets = Object.fromEntries(Object.entries(p.sets).map(([k, v]) => [k === p.active ? name : k, v]));
    p.active = name;
    this.save();
    return true;
  }

  removePreset(type) {
    const p = this.presets[type];
    delete p.sets[p.active];
    if (!Object.keys(p.sets).length) p.sets[FIRST] = [];
    [p.active] = Object.keys(p.sets);
    this.save();
  }

  // ---- Asignación ----
  // Atajos que hoy controlan lo mismo que `command`, aunque lo nombren de otra manera.
  forCommand(type, command) {
    const target = this.commands.canonical(command);
    return this.list(type).filter((x) => this.commands.canonical(x.command) === target);
  }

  // Asigna una señal a un control; si ya tenía atajo se le cambia la señal y conserva sus ajustes.
  assign(type, command, source, device = null) {
    const [old] = this.forCommand(type, command);
    const kind = this.commands.resolve(command)?.kind;
    if (old) {
      if (!modesFor(source, kind).includes(old.mode)) delete old.mode;
      Object.assign(old, { source, device });
    } else this.list(type).push({ source, command, device });
    this.save();
    return old || this.list(type).at(-1);
  }

  remove(type, command) {
    const gone = new Set(this.forCommand(type, command));
    const p = this.presets[type];
    p.sets[p.active] = this.list(type).filter((x) => !gone.has(x));
    this.save();
    return gone.size;
  }

  modeOf(entry, kind) {
    const modes = modesFor(entry.source, kind);
    return modes.includes(entry.mode) ? entry.mode : modes[0];
  }

  // ---- Ejecución ----
  has(source) { return this.list('key').some((x) => x.source === source); }

  fire(type, source, kind, value, device = null) {
    let used = false;
    for (const entry of [...this.list(type)]) {
      if (entry.source !== source || (entry.device && device && entry.device !== device)) continue;
      const cmd = this.commands.resolve(entry.command);
      if (!cmd) continue;
      used = true;
      if (kind === 'knob') this.turn(entry, cmd, value);
      else this.push(entry, cmd, value > 0);
    }
    return used;
  }

  range(entry, v) {
    const { min = 0, max = 1, invert = false } = entry;
    return min + (invert ? 1 - v : v) * (max - min);
  }

  turn(entry, cmd, v) {
    const mode = this.modeOf(entry, cmd.kind);
    if (mode === 'absolute') { this.commands.run(entry.command, this.range(entry, v)); return; }
    if (mode === 'relative') {
      // Mandos sin tope: 1, 2, 3… suben y 127, 126… bajan.
      const n = Math.round(v * 127);
      this.nudge(entry, cmd, (n < 64 ? n : n - 128) * (entry.step ?? 0.01) * (entry.invert ? -1 : 1));
      return;
    }
    // Un mando usado como botón pulsa al pasar de la mitad y suelta al volver.
    const on = v >= 0.5;
    if (on === !!this.pressed.get(entry)) return;
    this.pressed.set(entry, on);
    this.push(entry, cmd, on);
  }

  push(entry, cmd, down) {
    if (cmd.kind === 'press' || cmd.kind === 'hold') { this.commands.run(entry.command, down ? 1 : 0); return; }
    if (this.modeOf(entry, cmd.kind) === 'mouse') {
      if (down) this.drags.add(entry); else this.drags.delete(entry);
      return;
    }
    if (!down) return;
    if (cmd.kind === 'toggle') { this.commands.run(entry.command); return; }
    const { min = 0, max = 1 } = entry;
    if (this.modeOf(entry, cmd.kind) === 'value') this.commands.run(entry.command, entry.value ?? max);
    else if (cmd.kind === 'choice') {
      const n = cmd.options.length;
      this.commands.run(entry.command, ((Math.round(cmd.get() * (n - 1)) + 1) % n) / (n - 1));
    } else this.commands.run(entry.command, Math.abs(cmd.get() - max) < Math.abs(cmd.get() - min) ? min : max);
  }

  nudge(entry, cmd, delta) {
    const { min = 0, max = 1, loop = false } = entry;
    let v = cmd.get() + delta;
    if (loop && max > min) v = min + ((((v - min) % (max - min)) + (max - min)) % (max - min));
    this.commands.run(entry.command, clamp(v, Math.min(min, max), Math.max(min, max)));
  }

  // Modo ratón: con la tecla pulsada, mover el ratón mueve el control. Un recorrido completo son 500 píxeles.
  mouseMove(dx, dy) {
    for (const entry of this.drags) {
      const cmd = this.commands.resolve(entry.command);
      if (cmd) this.nudge(entry, cmd, ((entry.axis === 'v' ? dy : dx) / 500) * (entry.invert ? -1 : 1) * ((entry.max ?? 1) - (entry.min ?? 0)));
    }
  }

  // ---- Teclado ----
  keyDown(e) {
    if (isModifier(e.code)) return false;
    const source = keySource(e);
    if (!this.has(source)) return false;
    if (!e.repeat) {
      this.held.set(e.code, source);
      this.fire('key', source, 'button', 1);
    }
    return true;
  }

  keyUp(e) {
    const source = this.held.get(e.code);
    if (!source) return false;
    this.held.delete(e.code);
    this.fire('key', source, 'button', 0);
    return true;
  }

  // Al perder el foco no llega la señal de soltar: se sueltan todas para que nada quede pulsado.
  releaseAll() {
    for (const source of this.held.values()) this.fire('key', source, 'button', 0);
    this.held.clear();
    this.drags.clear();
  }

  // ---- MIDI ----
  // Un controlador, por USB o por una interfaz MIDI, solo se usa después de elegirlo en Preferencias.
  // `dir` es 'inputs' o 'outputs'.
  useDevice(name, dir, on) {
    const { midi } = this.settings;
    midi[dir] = midi[dir].filter((n) => n !== name);
    if (on) midi[dir].push(name);
    this.busy.delete(`${dir}:${name}`);
    this.save();
    this.bindMidi();
  }

  // Todos los dispositivos conectados o elegidos: { name, inputs, outputs }, donde cada lado es null si no lo
  // tiene, o 'free' (conectado sin elegir), 'open', 'busy' o 'gone' (elegido y desenchufado).
  devices() {
    const { midi } = this.settings;
    const side = (dir, name) => {
      const here = this[dir].some((p) => p.name === name);
      if (!midi[dir].includes(name)) return here ? 'free' : null;
      return !here ? 'gone' : this.busy.has(`${dir}:${name}`) ? 'busy' : 'open';
    };
    const all = new Set([...this.inputs.map((p) => p.name), ...this.outputs.map((p) => p.name), ...midi.inputs, ...midi.outputs]);
    return [...all].map((name) => ({ name, inputs: side('inputs', name), outputs: side('outputs', name) }));
  }

  message(data, device = null) {
    const m = parseMidi(data);
    if (!m) return;
    this.log('midi', `${device || 'MIDI'} · ${sourceLabel(m.source, this.settings.midi)} · ${Math.round(m.value * 127)}`);
    if (this.capture) { if (m.kind === 'knob' || m.value > 0) this.capture('midi', m.source, device); return; }
    this.fire('midi', m.source, m.kind, m.value, device);
  }

  async connectMidi(request = () => navigator.requestMIDIAccess()) {
    try {
      this.access = await request();
      // Al desenchufar se olvida el fallo anterior: al volver a conectarlo se intenta otra vez.
      this.access.onstatechange = (e) => {
        if (e?.port?.state === 'disconnected') for (const dir of ['inputs', 'outputs']) this.busy.delete(`${dir}:${e.port.name}`);
        this.bindMidi();
      };
      this.busy.clear();
      this.error = null;
      this.bindMidi();
    } catch (err) {
      this.error = err.message;
      this.onChange();
    }
  }

  bindMidi() {
    if (!this.access) return;
    const live = (ports) => [...ports.values()].filter((p) => p.state !== 'disconnected');
    this.inputs = live(this.access.inputs);
    this.outputs = live(this.access.outputs);
    for (const dir of ['inputs', 'outputs']) {
      for (const port of this[dir]) {
        const mine = this.settings.midi[dir].includes(port.name);
        if (dir === 'inputs') port.onmidimessage = mine ? (e) => this.message(e.data, port.name) : null;
        const key = `${dir}:${port.name}`;
        if (!mine) { if (port.connection !== 'closed') port.close(); } else if (port.connection !== 'open' && !this.busy.has(key)) {
          // En Windows un puerto MIDI puede estar tomado por otro programa: se avisa en vez de fallar en silencio.
          port.open().catch(() => { this.busy.add(key); this.onChange(); });
        }
      }
    }
    this.sent.clear();
    this.onChange();
  }

  // Devuelve al controlador el estado de cada botón asignado, solo cuando cambia.
  sendLights() {
    const ports = this.outputs.filter((o) => this.settings.midi.outputs.includes(o.name) && !this.busy.has(`outputs:${o.name}`));
    if (!ports.length || this.capture) return;
    for (const entry of this.list('midi')) {
      const [, kind, channel, number] = entry.source.split(':');
      if (kind !== 'note' || entry.out?.device === 'none') continue;
      const name = entry.out?.device || entry.device;
      const port = ports.find((o) => !name || o.name === name);
      if (!port) continue;
      const state = this.commands.state(entry.command);
      const velocity = Math.round((entry.out?.lights?.[state] ?? LIGHTS[state] ?? 0) * 127);
      const key = `midi>${port.name}>${entry.source}`;
      if (this.sent.get(key) === velocity) continue;
      this.sent.set(key, velocity);
      try { port.send([0x90 | (channel - 1), Number(number), velocity]); } catch { /* el puerto se cerró */ }
    }
  }

  // ---- DMX: `changes` trae [lumiverse, canal, valor de 0 a 255] ----
  dmx(changes) {
    for (const [universe, channel, level] of changes) {
      const source = `dmx:${universe}:${channel}`;
      this.log('dmx', `Lumiverse ${universe} · canal ${channel} · ${level}`);
      if (this.capture) this.capture('dmx', source, null);
      else this.fire('dmx', source, 'knob', level / 255);
    }
  }

  // ---- OSC ----
  osc(path, args = []) {
    this.log('osc', `${path} ${args.join(' ')}`);
    const id = this.commands.fromPath(path);
    const cmd = id && this.commands.resolve(id);
    if (!cmd) return false;
    const [arg] = args;
    if (arg === '?') { this.onOutput([this.oscMessage(id, cmd)]); return true; }
    if (cmd.kind === 'choice' && (typeof arg === 'string' || (Number.isInteger(arg) && cmd.options.length > 2))) {
      const i = typeof arg === 'string' ? cmd.options.findIndex(([, label]) => label.toLowerCase() === arg.toLowerCase()) : arg;
      if (i < 0 || i >= cmd.options.length) return false;
      return this.commands.run(id, i / (cmd.options.length - 1));
    }
    return this.commands.run(id, arg === undefined ? undefined : arg === true ? 1 : Number(arg));
  }

  oscMessage(id, cmd) {
    const v = cmd.kind === 'choice' ? Math.round(cmd.get() * (cmd.options.length - 1)) : cmd.get ? cmd.get() : ['connected', 'both'].includes(this.commands.state(id)) ? 1 : 0;
    return { path: cmd.path, value: v, type: cmd.kind === 'value' ? 'f' : 'i' };
  }

  sendOsc() {
    const { osc } = this.settings;
    if (!osc.output || this.capture) return;
    const messages = [];
    for (const id of osc.all ? this.commands.outputs() : this.list('osc').map((x) => x.command)) {
      const cmd = this.commands.resolve(id);
      if (!cmd) continue;
      const m = this.oscMessage(id, cmd);
      if (this.sent.get(m.path) === m.value) continue;
      this.sent.set(m.path, m.value);
      messages.push(m);
    }
    if (messages.length) this.onOutput(messages);
  }

  // Se llama en cada cuadro; las respuestas salen como mucho 20 veces por segundo.
  tick(now) {
    if (now - (this.lastTick || 0) < 50) return;
    this.lastTick = now;
    this.sendLights();
    this.sendOsc();
  }

  log(type, text) {
    this.monitor.push({ type, text });
    if (this.monitor.length > 200) this.monitor.shift();
    this.onMonitor?.(type);
  }
}
