// Atajos de teclado y MIDI hacia el registro de comandos. Se guardan en este equipo, no en la composición,
// porque dependen del controlador que cada persona tenga conectado.
const STORE = 'realumen-shortcuts';
const NOTES = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];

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

export function sourceLabel(source) {
  const [type, kind, channel, number] = source.split(':');
  if (type === 'key') return source.slice(4).replace(/Key|Digit/, '').replace('Numpad', 'Num ').replace('Space', 'Espacio');
  if (kind === 'note') return `MIDI nota ${NOTES[number % 12]}${Math.floor(number / 12) - 1} · canal ${channel}`;
  if (kind === 'cc') return `MIDI CC ${number} · canal ${channel}`;
  return `MIDI pitch bend · canal ${channel}`;
}

export const keySource = (e) => `key:${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Mayús+' : ''}${e.code}`;
const isModifier = (code) => /^(Control|Shift|Alt|Meta)/.test(code);

export class Shortcuts {
  constructor(commands, { storage = globalThis.localStorage, onChange = () => {} } = {}) {
    this.commands = commands;
    this.storage = storage;
    this.onChange = onChange;
    this.list = this.load();
    this.learning = null;
    this.held = new Map(); // Tecla física -> atajo que la pulsó, para soltarlo aunque cambien los modificadores.
    this.knobs = new Map(); // Último estado de cada mando usado como botón.
    this.inputs = [];
    this.error = null;
  }

  load() {
    try {
      const list = JSON.parse(this.storage.getItem(STORE) || '[]');
      return Array.isArray(list) ? list.filter((x) => typeof x?.source === 'string' && typeof x?.command === 'string') : [];
    } catch {
      return [];
    }
  }

  save() {
    try { this.storage.setItem(STORE, JSON.stringify(this.list)); } catch { /* sin almacenamiento, duran esta sesión */ }
    this.onChange();
  }

  add(source, command) {
    if (!this.list.some((x) => x.source === source && x.command === command)) this.list.push({ source, command });
    this.save();
  }

  remove(entry) {
    this.list = this.list.filter((x) => x !== entry);
    this.save();
  }

  // Escucha la próxima tecla o el próximo control MIDI y lo asigna a `command`.
  learn(command, done = () => {}) {
    this.learning = (source) => {
      this.learning = null;
      if (source) this.add(source, command);
      done(source);
    };
  }

  cancelLearning() { this.learning?.(null); }

  has(source) { return this.list.some((x) => x.source === source); }

  fire(source, kind, value) {
    let used = false;
    for (const { command } of this.list.filter((x) => x.source === source)) {
      const cmd = this.commands.all.get(command);
      if (!cmd) continue;
      used = true;
      if (kind === 'knob') {
        if (cmd.kind === 'value') { this.commands.run(command, value); continue; }
        // Un mando usado como botón pulsa al pasar de la mitad y suelta al volver.
        const key = `${source}>${command}`;
        const on = value >= 0.5;
        if (on === !!this.knobs.get(key)) continue;
        this.knobs.set(key, on);
        this.commands.run(command, on ? 1 : 0);
      } else if (cmd.kind === 'value') {
        // Una tecla o nota sobre un valor alterna entre el mínimo y el máximo.
        if (value > 0) this.commands.run(command, cmd.get() > 0.5 ? 0 : 1);
      } else this.commands.run(command, value > 0 ? 1 : 0);
    }
    return used;
  }

  keyDown(e) {
    if (isModifier(e.code)) return false;
    if (this.learning) {
      this.learning(e.code === 'Escape' ? null : keySource(e));
      return true;
    }
    const source = keySource(e);
    if (!this.has(source)) return false;
    if (!e.repeat) {
      this.held.set(e.code, source);
      this.fire(source, 'button', 1);
    }
    return true;
  }

  keyUp(e) {
    const source = this.held.get(e.code);
    if (!source) return false;
    this.held.delete(e.code);
    this.fire(source, 'button', 0);
    return true;
  }

  // Al perder el foco no llega la señal de soltar: se sueltan todas para que nada quede pulsado.
  releaseAll() {
    for (const source of this.held.values()) this.fire(source, 'button', 0);
    this.held.clear();
  }

  message(data) {
    const m = parseMidi(data);
    if (!m) return;
    this.last = m.source;
    if (this.learning) {
      if (m.kind === 'knob' || m.value > 0) this.learning(m.source);
      return;
    }
    this.fire(m.source, m.kind, m.value);
  }

  async connectMidi(request = () => navigator.requestMIDIAccess()) {
    try {
      const access = await request();
      const bind = () => {
        this.inputs = [...access.inputs.values()].filter((i) => i.state !== 'disconnected');
        for (const input of this.inputs) input.onmidimessage = (e) => this.message(e.data);
        this.onChange();
      };
      access.onstatechange = bind;
      bind();
      this.error = null;
    } catch (err) {
      this.error = err.message;
      this.onChange();
    }
  }
}
