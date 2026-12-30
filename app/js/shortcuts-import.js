// Importa un juego de atajos de teclado o MIDI guardado por la app de referencia (Shortcuts/Keyboard y Shortcuts/MIDI).
// Formato observado en archivos del usuario: cada Shortcut trae la dirección del control y un código de la señal.
const EXTENDED = { 0x21: 'PageUp', 0x22: 'PageDown', 0x23: 'End', 0x24: 'Home', 0x25: 'ArrowLeft', 0x26: 'ArrowUp', 0x27: 'ArrowRight', 0x28: 'ArrowDown', 0x2d: 'Insert', 0x2e: 'Delete' };
const PLAIN = { 32: 'Space', 13: 'Enter', 9: 'Tab', 44: 'Comma', 45: 'Minus', 46: 'Period', 47: 'Slash', 59: 'Semicolon', 61: 'Equal', 91: 'BracketLeft', 92: 'Backslash', 93: 'BracketRight', 96: 'Backquote', 39: 'Quote' };

// Mitad alta: tecla; mitad baja: 1 Mayús, 2 Ctrl, 4 Alt. `layout` ubica un signo en el teclado de la persona.
export function decodeKey(key, layout = null) {
  const code = Number(key >> 32n);
  const mods = Number(key & 0xffffffffn);
  let name;
  if (code >= 0x10000) {
    const vk = code & 0xffff;
    name = vk >= 0x70 && vk <= 0x87 ? `F${vk - 0x6f}` : EXTENDED[vk];
  } else if (code >= 65 && code <= 90) name = `Key${String.fromCharCode(code)}`;
  else if (code >= 48 && code <= 57) name = `Digit${String.fromCharCode(code)}`;
  else name = [...(layout || [])].find(([, char]) => char === String.fromCharCode(code))?.[0] || PLAIN[code];
  return name ? `key:${mods & 2 ? 'Ctrl+' : ''}${mods & 4 ? 'Alt+' : ''}${mods & 1 ? 'Mayús+' : ''}${name}` : null;
}

// Byte 0: mensaje y canal; byte 1: número de nota o de control. El resto identifica al aparato.
export function decodeMidi(key) {
  const status = Number(key & 0xffn);
  const number = Number((key >> 8n) & 0xffn);
  const kind = { 0x90: 'note', 0xb0: 'cc' }[status & 0xf0];
  return kind && number < 128 ? `midi:${kind}:${(status & 15) + 1}:${number}` : null;
}

const LIGHT_NAMES = { Off: 'off', On: 'on', Empty: 'empty', Disconnected: 'disconnected', Previewing: 'previewing', Connected: 'connected', 'Connected & previewing': 'both' };

// Devuelve { type, name, entries, skipped }: `skipped` son las direcciones que REAlumen todavía no tiene.
export function parseShortcuts(text, commands, layout = null) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const root = doc.documentElement;
  const type = { KeyboardShortcutPreset: 'key', MidiShortcutPreset: 'midi' }[root.tagName];
  if (doc.querySelector('parsererror') || !type) throw new Error('No es un juego de atajos de teclado o MIDI');
  const entries = [];
  const skipped = [];
  for (const el of doc.querySelectorAll('Shortcut')) {
    const path = el.querySelector('ShortcutPath[name="InputPath"]')?.getAttribute('path') || '';
    const option = Number(el.querySelector('Subtarget')?.getAttribute('optionIndex') ?? -1);
    let key = 0n;
    try { key = BigInt(el.querySelector('RawInputMessage')?.getAttribute('key') || 0); } catch { /* código dañado */ }
    const source = type === 'key' ? decodeKey(key, layout) : decodeMidi(key);
    const command = option < 0 ? commands.fromPath(path) : null;
    if (!source || !command) { skipped.push(path); continue; }
    const flags = Number(el.getAttribute('behaviour')) || 0;
    const entry = { source, command, device: el.getAttribute('inputDeviceName') || null };
    if (type === 'key' && flags & 2) Object.assign(entry, { mode: 'mouse', axis: flags & 8192 ? 'v' : 'h', invert: !!(flags & 2048) });
    if (type === 'midi' && flags & 0x4000) entry.mode = 'relative';
    const range = el.querySelector('ValueRange');
    if (range) Object.assign(entry, { min: Number(range.getAttribute('min')), max: Number(range.getAttribute('max')) });
    const lights = {};
    for (const v of el.querySelectorAll('NamedValues > Value')) if (LIGHT_NAMES[v.getAttribute('first')]) lights[LIGHT_NAMES[v.getAttribute('first')]] = Number(v.getAttribute('second'));
    if (Object.keys(lights).length) entry.out = { device: el.getAttribute('outputDeviceName') || null, lights };
    entries.push(entry);
  }
  return { type, name: root.getAttribute('name') || 'Importado', entries, skipped };
}
