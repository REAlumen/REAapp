// Edición de atajos sobre la propia interfaz, como en la app de referencia: al editar, todo lo asignable se tiñe del
// color del tipo de atajo y muestra el suyo; se elige con un clic y se toca la tecla o el control que lo manejará.
import { h, select, slider } from './ui.js';
import { askText, dialog, popup } from './popup.js';
import { LIGHTS, defaultSettings, isModifier, keySource, modesFor, noteName, sourceLabel } from './shortcuts.js';
import { parseShortcuts } from './shortcuts-import.js';

const KINDS = {
  key: { name: 'teclado', wait: 'Pulsa una tecla.' },
  midi: { name: 'MIDI', wait: 'Toca un pad o mueve un control de tu controlador MIDI.' },
  osc: { name: 'OSC', wait: '' },
  dmx: { name: 'DMX', wait: 'Mueve un canal DMX en tu consola para asignarlo.' },
};
const MODES = { toggle: 'Alternar', mouse: 'Ratón', value: 'Valor fijo', absolute: 'Absoluto', relative: 'Relativo (sin tope)', button: 'Botón' };
const STATES = { off: 'Apagado', on: 'Encendido', empty: 'Vacío', disconnected: 'Con clip', previewing: 'En preview', connected: 'Al aire', both: 'Al aire y en preview' };
const PORT = { free: '', open: 'en uso', busy: '⚠ lo está usando otro programa', gone: 'desenchufado' };
const SCROLLERS = '#grid, #props, #clipprops, #decks, #topbar';

export class ShortcutEditor {
  constructor(app) {
    this.app = app;
    this.type = null;
    this.selected = null;
    this.layer = h('div', { id: 'shortcut-layer' });
    document.body.append(this.layer);
    // Mientras se edita, un clic elige el control en lugar de usarlo.
    for (const event of ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu', 'dragstart']) {
      window.addEventListener(event, (e) => {
        const el = this.type && e.target.closest?.('[data-command]');
        if (!el) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (event === 'pointerdown') this.select(el.dataset.command);
      }, true);
    }
  }

  get shortcuts() { return this.app.shortcuts; }
  get commands() { return this.app.commands; }

  enter(type) {
    const { ui } = this.app;
    if (!this.type) this.tab = ui.browserTab;
    this.type = type;
    this.selected = null;
    this.state = null;
    document.body.dataset.editing = type;
    this.shortcuts.releaseAll();
    this.shortcuts.capture = (from, source, device) => this.learn(from, source, device);
    ui.browserTab = 'shortcuts';
    ui.renderBrowser();
    this.draw();
  }

  exit() {
    if (!this.type) return;
    this.type = null;
    delete document.body.dataset.editing;
    this.shortcuts.capture = null;
    this.layer.replaceChildren();
    this.drawn = null;
    const { ui } = this.app;
    if (ui.browserTab === 'shortcuts') ui.browserTab = this.tab || 'sources';
    ui.renderBrowser();
  }

  select(command) {
    this.selected = command;
    this.refresh();
  }

  refresh() {
    this.refreshPrefs?.();
    if (!this.type) return;
    if (this.app.ui.browserTab === 'shortcuts') this.renderPanel();
    this.draw();
  }

  learn(from, source, device) {
    if (from !== this.type) return;
    if (!this.selected) {
      // Sin nada elegido, tocar un control muestra qué maneja.
      const entry = this.shortcuts.list(from).find((x) => x.source === source);
      if (entry) this.select(entry.command);
      return;
    }
    const [now] = this.shortcuts.forCommand(from, this.selected);
    if (now?.source === source && now.device === device) return;
    this.shortcuts.assign(from, this.selected, source, device);
  }

  // Devuelve true si la tecla era para el editor.
  key(e) {
    if (!this.type) return false;
    const { tagName, type } = e.target;
    if (document.querySelector('.overlay') || tagName === 'TEXTAREA' || (tagName === 'INPUT' && type !== 'range')) return false;
    e.preventDefault();
    if (e.repeat) return true;
    if (e.code === 'Escape') { if (this.selected) this.select(null); else this.exit(); } else if (['Delete', 'Backspace'].includes(e.code)) {
      if (this.selected) this.shortcuts.remove(this.type, this.selected);
    } else if (this.type === 'key' && !isModifier(e.code)) this.learn('key', keySource(e), null);
    return true;
  }

  label(source) { return sourceLabel(source, { middleC: this.shortcuts.settings.midi.middleC, layout: this.shortcuts.layout }); }

  // ---- Capa de color sobre los controles ----
  tick(now) {
    if (!this.type || now - (this.lastDraw || 0) < 100) return;
    this.lastDraw = now;
    this.draw();
  }

  draw() {
    if (!this.type) return;
    const labels = new Map();
    for (const entry of this.shortcuts.list(this.type)) {
      const id = this.commands.canonical(entry.command);
      labels.set(id, [...(labels.get(id) || []), this.type === 'osc' ? '↑' : this.label(entry.source)]);
    }
    const target = this.selected && this.commands.canonical(this.selected);
    const bounds = new Map();
    const headRight = document.querySelector('#grid .layerhead')?.getBoundingClientRect().right || 0;
    const boxes = [];
    for (const el of document.querySelectorAll('#topbar [data-command], #workspace [data-command]')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const scroller = el.closest(SCROLLERS);
      if (scroller && !bounds.has(scroller)) bounds.set(scroller, scroller.getBoundingClientRect());
      const b = bounds.get(scroller) || { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      const left = Math.max(r.left, b.left, el.closest('.cell, .colhead') ? headRight : 0);
      const top = Math.max(r.top, b.top);
      const width = Math.min(r.right, b.right) - left;
      const height = Math.min(r.bottom, b.bottom) - top;
      if (width < 3 || height < 3) continue;
      const id = this.commands.canonical(el.dataset.command);
      boxes.push([left, top, width, height].map(Math.round).concat((labels.get(id) || []).join(' · '), id === target ? 1 : 0));
    }
    const drawn = JSON.stringify(boxes);
    if (drawn === this.drawn) return;
    this.drawn = drawn;
    this.layer.replaceChildren(...boxes.map(([x, y, w, hh, text, on]) => h('div', { class: `sc-box ${on ? 'sel' : ''} ${text ? 'used' : ''} ${w < 44 ? 'tiny' : ''}`, style: `left:${x}px;top:${y}px;width:${w}px;height:${hh}px` }, text ? h('span', {}, text) : null)));
  }

  // ---- Panel ----
  presetMenu() {
    const { shortcuts, type } = this;
    const { active } = shortcuts.presets[type];
    return [
      { heading: active },
      { label: 'Nuevo juego…', fn: () => askText('Nombre del juego de atajos', '', (v) => { if (v) shortcuts.addPreset(type, v); }) },
      { label: 'Duplicar', fn: () => shortcuts.addPreset(type, `${active} copia`, shortcuts.list(type)) },
      { label: 'Renombrar…', fn: () => askText('Nombre del juego de atajos', active, (v) => { if (v && v !== active && !shortcuts.renamePreset(type, v)) window.alert('Ya hay un juego con ese nombre.'); }) },
      { label: 'Borrar', fn: () => { if (window.confirm(`¿Borrar el juego "${active}" y sus ${shortcuts.list(type).length} atajos?`)) { this.selected = null; shortcuts.removePreset(type); } } },
      '-',
      { label: 'Importar juego (.xml)…', disabled: !['key', 'midi'].includes(type), title: 'Teclado o MIDI, en el formato de la app de referencia', fn: () => this.importFile() },
      { label: 'Preferencias…', disabled: type === 'key', fn: () => this.preferences(type) },
    ];
  }

  async importFile() {
    const [path] = await window.native.openFiles('shortcuts');
    if (!path) return;
    try {
      window.alert(this.importText(await window.native.readText(path)));
    } catch (err) {
      window.alert(`No se pudo importar: ${err.message}`);
    }
  }

  importText(text) {
    const { type, name, entries, skipped } = parseShortcuts(text, this.commands, this.shortcuts.layout);
    const saved = this.shortcuts.addPreset(type, name, entries);
    // El juego nombra sus controladores: quedan elegidos para que funcione al enchufarlos.
    const devices = [...new Set(entries.map((e) => e.device).filter(Boolean))];
    for (const d of devices) this.shortcuts.useDevice(d, 'inputs', true);
    for (const d of new Set(entries.map((e) => e.out?.device).filter(Boolean))) this.shortcuts.useDevice(d, 'outputs', true);
    if (this.type && this.type !== type) this.enter(type);
    const missing = [...new Set(skipped)];
    return `Importados ${entries.length} atajos de ${KINDS[type].name} en el juego "${saved}".${devices.length ? `\n\nControlador elegido: ${devices.join(', ')}.` : ''}${missing.length ? `\n\nSin equivalente en REAlumen todavía (${missing.length}):\n${missing.join('\n')}` : ''}`;
  }

  renderPanel() {
    const { shortcuts, commands, type } = this;
    const root = document.getElementById('browser');
    const list = shortcuts.list(type);
    const uses = new Map();
    for (const x of list) uses.set(x.source, (uses.get(x.source) || 0) + 1);
    const target = this.selected && commands.canonical(this.selected);
    const rows = list.map((entry) => ({ entry, cmd: commands.resolve(entry.command) }))
      .sort((a, b) => (a.cmd?.label || a.entry.command).localeCompare(b.cmd?.label || b.entry.command, 'es', { numeric: true }))
      .map(({ entry, cmd }) => h('div', {
        class: `sc-row ${target && commands.canonical(entry.command) === target ? 'sel' : ''} ${type !== 'osc' && uses.get(entry.source) > 1 ? 'twice' : ''} ${cmd ? '' : 'gone'}`,
        title: !cmd ? 'No existe en esta composición' : uses.get(entry.source) > 1 && type !== 'osc' ? 'Esta señal maneja más de un control' : '',
        onClick: () => this.select(entry.command),
      }, h('span', {}, cmd?.label || entry.command), h('b', {}, type === 'osc' ? cmd?.path.replace('/composition', '') || '' : this.label(entry.source))));
    const scroll = root.querySelector('.sc-list')?.scrollTop || 0;
    const names = Object.keys(shortcuts.presets[type].sets);
    const listEl = h('div', { class: 'sc-list' }, rows.length ? rows : h('div', { class: 'hint' }, type === 'osc' ? 'Ningún control envía mensajes todavía.' : 'Este juego aún no tiene atajos.'));
    root.replaceChildren(
      this.app.ui.browserTabs(),
      h('div', { class: 'fieldrow' },
        select(names.map((n) => [n, n]), shortcuts.presets[type].active, (v) => { this.selected = null; shortcuts.selectPreset(type, v); }, 'Juego de atajos'),
        h('button', { title: 'Opciones del juego', onClick: (e) => { const r = e.target.getBoundingClientRect(); popup(r.left, r.bottom + 2, this.presetMenu()); } }, '⋯'),
        h('button', { title: 'Terminar de editar (Esc)', onClick: () => this.exit() }, 'Terminar')),
      listEl,
      h('div', { class: 'sc-props' }, this.properties()),
    );
    listEl.scrollTop = scroll;
  }

  properties() {
    const { shortcuts, commands, type, selected } = this;
    if (!selected) return [this.waitNote(), h('div', { class: 'sc-wait' }, 'Haz clic en un elemento resaltado.')];
    const cmd = commands.resolve(selected);
    if (!cmd) return [h('div', { class: 'sc-wait' }, 'Este control no existe en la composición actual. Supr quita su atajo.')];
    const row = (label, ...kids) => h('div', { class: 'fieldrow' }, h('span', { class: 'sc-label' }, label), kids);
    const [entry] = shortcuts.forCommand(type, selected);
    const save = (change) => { Object.assign(entry, change); shortcuts.save(); };
    if (type === 'osc') return this.oscProperties(cmd, entry, row);
    if (!entry) return [h('h3', {}, cmd.label), h('div', { class: 'sc-wait' }, KINDS[type].wait, this.waitNote())];

    const own = commands.resolve(entry.command);
    const modes = modesFor(entry.source, own.kind);
    const mode = shortcuts.modeOf(entry, own.kind);
    const variants = commands.variants(entry.command);
    const out = [h('h3', {}, own.label)];
    if (variants.length) out.push(row('Objetivo', select(variants, entry.command, (v) => save({ command: v }), 'Objetivo del atajo')));
    if (type === 'midi') out.push(...this.midiProperties(entry, row, save));
    if (type === 'dmx') {
      const [, universe, channel] = entry.source.split(':');
      const set = (u, c) => save({ source: `dmx:${u}:${Math.min(512, Math.max(1, Math.round(c) || 1))}` });
      const count = Math.max(1, shortcuts.settings.dmx.inputs.length, Number(universe));
      out.push(row('Lumiverse', select(Array.from({ length: count }, (_, i) => [i + 1, i + 1]), universe, (v) => set(v, channel), 'Lumiverse')));
      out.push(row('Canal', h('input', { type: 'number', min: 1, max: 512, value: channel, 'aria-label': 'Canal DMX', onChange: (e) => set(universe, Number(e.target.value)) })));
    }
    if (modes.length > 1) out.push(row('Modo', select(modes.map((m) => [m, MODES[m]]), mode, (v) => save({ mode: v }), 'Modo del atajo')));
    const check = (label, key) => h('label', {}, h('input', { type: 'checkbox', checked: !!entry[key], onChange: (e) => save({ [key]: e.target.checked }) }), ` ${label}`);
    if (mode === 'mouse') {
      const axis = (v, label) => h('label', {}, h('input', { type: 'radio', name: 'sc-axis', checked: (entry.axis || 'h') === v, onChange: () => save({ axis: v }) }), ` ${label}`);
      out.push(row('Mover', axis('h', 'Horizontal'), axis('v', 'Vertical')));
    }
    if (['mouse', 'absolute', 'relative'].includes(mode)) out.push(row('', check('Invertir', 'invert'), mode === 'relative' ? check('Dar la vuelta al llegar al tope', 'loop') : null));
    if (mode === 'relative') out.push(slider('Paso', 0.001, 0.1, () => entry.step ?? 0.01, (v) => { entry.step = v; shortcuts.save(); }, 0.001, (v) => `${(v * 100).toFixed(1)} %`));
    const pct = (v) => `${Math.round(v * 100)} %`;
    if (mode === 'value' && own.kind === 'choice') out.push(row('Opción', select(own.options.map(([, label], i) => [i / (own.options.length - 1), label]), entry.value ?? 1, (v) => save({ value: Number(v) }), 'Opción fija')));
    else if (mode === 'value') out.push(slider('Valor', 0, 1, () => entry.value ?? entry.max ?? 1, (v) => { entry.value = v; shortcuts.save(); }, 0.01, pct));
    else if (own.kind === 'value') {
      out.push(slider('Mínimo', 0, 1, () => entry.min ?? 0, (v) => { entry.min = v; shortcuts.save(); }, 0.01, pct));
      out.push(slider('Máximo', 0, 1, () => entry.max ?? 1, (v) => { entry.max = v; shortcuts.save(); }, 0.01, pct));
    }
    out.push(h('div', { class: 'fieldrow' }, h('button', { onClick: () => shortcuts.remove(type, selected) }, 'Quitar atajo'), h('span', { class: 'hint' }, 'Para cambiarlo, toca otra señal.')));
    return out;
  }

  waitNote() {
    const { shortcuts, type } = this;
    if (type === 'midi' && shortcuts.error) return h('div', { class: 'error' }, `⚠ MIDI no disponible: ${shortcuts.error}`);
    if (type === 'midi') {
      const list = shortcuts.devices();
      if (list.some((d) => d.inputs === 'open')) return null;
      const stuck = list.find((d) => d.inputs === 'busy');
      const free = list.filter((d) => d.inputs === 'free');
      const gone = list.filter((d) => d.inputs === 'gone');
      return h('div', { class: 'sc-devices' },
        h('div', {}, stuck ? `⚠ ${stuck.name} lo está usando otro programa. Ciérralo y vuelve a intentarlo.`
          : free.length ? 'Primero elige el controlador que vas a usar:'
            : gone.length ? `${gone.map((d) => d.name).join(', ')} está desenchufado. Conéctalo por USB o MIDI.`
              : 'Conecta tu controlador por USB o por una interfaz MIDI.'),
        ...free.map((d) => h('button', { class: 'on', onClick: () => { shortcuts.useDevice(d.name, 'inputs', true); if (d.outputs) shortcuts.useDevice(d.name, 'outputs', true); } }, `Usar ${d.name}`)),
        h('button', { onClick: () => this.preferences('midi') }, 'Dispositivos…'));
    }
    if (type === 'dmx' && !shortcuts.settings.dmx.inputs.length) return h('button', { onClick: () => this.preferences('dmx') }, 'Primero agrega una entrada DMX…');
    return null;
  }

  midiProperties(entry, row, save) {
    const { shortcuts, commands } = this;
    const { middleC } = shortcuts.settings.midi;
    const [, kind, channel, number] = entry.source.split(':');
    const ports = (list, current) => [...new Set([...list.map((p) => p.name), ...(current && current !== 'none' ? [current] : [])])].map((n) => [n, n]);
    const set = (ch, n) => save({ source: `midi:${kind}:${ch}${kind === 'bend' ? '' : `:${n}`}` });
    const numbers = Array.from({ length: 128 }, (_, i) => [i, kind === 'note' ? noteName(i, middleC) : i]);
    const out = [
      row('Entrada', select([['', 'Cualquiera'], ...ports(shortcuts.inputs, entry.device)], entry.device || '', (v) => save({ device: v || null }), 'Aparato de entrada')),
      row('Canal', select(Array.from({ length: 16 }, (_, i) => [i + 1, i + 1]), channel, (v) => set(v, number), 'Canal MIDI')),
    ];
    if (kind !== 'bend') out.push(row(kind === 'note' ? 'Nota' : 'Control', select(numbers, number, (v) => set(channel, v), kind === 'note' ? 'Nota MIDI' : 'Número de control')));
    if (kind !== 'note') return out;
    // Luz que vuelve al pad según el estado del control.
    const device = entry.out?.device;
    out.push(row('Salida', select([['', 'La misma que la entrada'], ['none', 'Ninguna'], ...ports(shortcuts.outputs, device)], device || '', (v) => save({ out: { ...entry.out, device: v || null } }), 'Aparato de salida')));
    if (device === 'none') return out;
    const states = /^clip\.[^.]+\.(connect|select)$/.test(entry.command) ? ['empty', 'disconnected', 'previewing', 'connected', 'both'] : ['off', 'on'];
    const state = states.includes(this.state) ? this.state : commands.state(entry.command);
    const light = Math.round((entry.out?.lights?.[state] ?? LIGHTS[state]) * 127);
    out.push(row('Luz si está', select(states.map((s) => [s, STATES[s]]), state, (v) => { this.state = v; this.renderPanel(); }, 'Estado del control'),
      h('input', { type: 'number', min: 0, max: 127, value: light, 'aria-label': 'Velocidad que se envía', title: 'Velocidad de 0 a 127: en muchos controladores elige el color', onChange: (e) => { this.state = state; save({ out: { ...entry.out, lights: { ...entry.out?.lights, [state]: Math.min(127, Math.max(0, Number(e.target.value) || 0)) / 127 } } }); } })));
    return out;
  }

  oscProperties(cmd, entry, row) {
    const { shortcuts, commands, selected } = this;
    const { osc } = shortcuts.settings;
    const paths = [cmd.path, ...commands.variants(selected).map(([id]) => commands.resolve(id)?.path)].filter((p, i, all) => p && all.indexOf(p) === i);
    const kinds = { value: 'Float de 0.0 a 1.0', toggle: 'Int 0 o 1', press: 'Sin argumento, o Int 1', hold: 'Int 1 al pulsar y 0 al soltar', choice: `Int de 0 a ${(cmd.options?.length || 1) - 1}, o el nombre de la opción` };
    return [
      h('h3', {}, cmd.label),
      h('div', { class: 'sc-label' }, 'Dirección de entrada'), paths.map((p) => h('div', { class: 'sc-path', title: 'Clic para copiarla', onClick: () => navigator.clipboard.writeText(p).catch(() => {}) }, p)),
      row('Tipo', h('span', {}, kinds[cmd.kind])),
      row('Salida', h('label', {}, h('input', {
        type: 'checkbox', checked: osc.all || !!entry, disabled: osc.all,
        onChange: (e) => { if (e.target.checked) { shortcuts.list('osc').push({ source: 'osc', command: selected }); shortcuts.save(); } else shortcuts.remove('osc', selected); },
      }), osc.all ? ' Se envía todo' : ' Enviar cuando cambie')),
      osc.input && (osc.output || !(osc.all || entry)) ? null : h('div', { class: 'fieldrow' }, h('span', { class: 'hint' }, !osc.input ? 'La entrada OSC está apagada.' : 'La salida OSC está apagada.'), h('button', { onClick: () => this.preferences('osc') }, 'Preferencias…')),
    ].flat();
  }

  // ---- Preferencias de MIDI, OSC y DMX ----
  apply() {
    const { shortcuts } = this;
    shortcuts.save();
    this.app.configureNet();
  }

  async preferences(tab = 'midi') {
    const { shortcuts } = this;
    const adapters = await window.native.controlAdapters();
    const row = (label, ...kids) => h('div', { class: 'dialog-row' }, h('label', {}, label), h('div', { class: 'dialog-field' }, kids));
    const body = h('div', { class: 'prefs-body' });
    const log = h('div', { class: 'prefs-log' });
    const status = h('div', { class: 'error' });
    let current = tab;
    const apply = () => { this.apply(); render(); };
    const check = (label, on, set, disabled = false) => h('label', {}, h('input', { type: 'checkbox', checked: on, disabled, onChange: (e) => { set(e.target.checked); apply(); } }), ` ${label}`);
    const port = (label, of, key) => h('input', { type: 'number', min: 1, max: 65535, value: of[key], 'aria-label': label, onChange: (e) => { of[key] = Math.min(65535, Math.max(1, Math.round(Number(e.target.value)) || defaultSettings().osc[key])); apply(); } });
    const pages = {
      midi: () => {
        const { midi } = shortcuts.settings;
        const devices = shortcuts.devices();
        const side = (d, dir, label) => d[dir] && h('label', { class: `midi-side ${d[dir]}` },
          h('input', { type: 'checkbox', checked: d[dir] !== 'free', onChange: (e) => { shortcuts.useDevice(d.name, dir, e.target.checked); render(); } }), ` ${label}`, PORT[d[dir]] ? h('small', {}, ` ${PORT[d[dir]]}`) : null);
        return [
          h('div', { class: 'midi-head' }, h('h3', {}, 'Dispositivos MIDI'), h('button', { type: 'button', title: 'Buscar otra vez los dispositivos conectados', onClick: async () => { await shortcuts.connectMidi(); render(); } }, 'Actualizar')),
          shortcuts.error ? h('div', { class: 'error' }, `⚠ ${shortcuts.error}`) : null,
          h('div', { class: 'midi-list' }, devices.length ? devices.map((d) => h('div', { class: 'midi-device' }, h('b', {}, d.name), side(d, 'inputs', 'Entrada MIDI'), side(d, 'outputs', 'Salida MIDI')))
            : h('div', { class: 'hint' }, 'No hay dispositivos. Conecta tu controlador por USB o por una interfaz MIDI: aparece solo.')),
          h('div', { class: 'hint' }, 'Marca Entrada para recibir los pads y perillas, y Salida para que sus luces respondan. Después asígnalos en Atajos → Editar MIDI.'),
          row('Do central', select([[3, 'C3 (Ableton Live)'], [4, 'C4 (Traktor)']], midi.middleC, (v) => { midi.middleC = Number(v); apply(); }, 'Nombre del Do central')),
        ];
      },
      osc: () => {
        const { osc } = shortcuts.settings;
        return [
          row('Este equipo', h('span', {}, adapters.map((a) => a.address).join(' · ') || 'Sin red')),
          row('Entrada', check('Recibir OSC', osc.input, (v) => { osc.input = v; }), h('span', {}, 'Puerto'), port('Puerto de entrada', osc, 'inPort')),
          row('Salida', check('Enviar OSC', osc.output, (v) => { osc.output = v; }), h('span', {}, 'Puerto'), port('Puerto de salida', osc, 'outPort')),
          row('Dirección', h('input', { type: 'text', value: osc.host, 'aria-label': 'Dirección de salida', onChange: (e) => { osc.host = e.target.value.trim() || '127.0.0.1'; apply(); } })),
          row('', check('Enviar todos los controles', osc.all, (v) => { osc.all = v; }), check('Agrupar mensajes', osc.bundle, (v) => { osc.bundle = v; })),
        ];
      },
      dmx: () => {
        const { dmx } = shortcuts.settings;
        const number = (input, key, max, label) => h('input', { type: 'number', min: key === 'offset' ? -511 : 0, max, value: input[key], 'aria-label': label, onChange: (e) => { input[key] = Math.min(max, Math.max(key === 'offset' ? -511 : 0, Math.round(Number(e.target.value)) || 0)); apply(); } });
        return [
          h('h3', {}, 'Entradas Art-Net'),
          ...dmx.inputs.map((input, i) => row(`Lumiverse ${i + 1}`, h('span', {}, 'Subnet'), number(input, 'subnet', 15, 'Subnet'), h('span', {}, 'Universo'), number(input, 'universe', 15, 'Universo'),
            h('span', { title: 'Se suma al número de canal recibido' }, 'Corrimiento'), number(input, 'offset', 511, 'Corrimiento de canales'),
            h('button', { type: 'button', title: 'Quitar entrada', onClick: () => { dmx.inputs.splice(i, 1); apply(); } }, '×'))),
          dmx.inputs.length ? null : h('div', { class: 'hint' }, 'Sin entradas. Agrega una para recibir DMX de una consola por la red.'),
          h('button', { type: 'button', onClick: () => { const n = dmx.inputs.length; dmx.inputs.push({ subnet: n >> 4 & 15, universe: n & 15, offset: 0 }); apply(); } }, 'Nueva entrada'),
          row('Nombre del nodo', h('input', { type: 'text', maxLength: 17, value: dmx.node, 'aria-label': 'Nombre del nodo Art-Net', onChange: (e) => { dmx.node = e.target.value.trim() || 'REAlumen'; apply(); } })),
          row('Red', select([['', 'Todas'], ...adapters.map((a) => [a.address, `${a.name} · ${a.address}`])], dmx.address, (v) => { dmx.address = v; apply(); }, 'Adaptador de red')),
        ];
      },
    };
    const tabs = h('div', { class: 'tabs' });
    const showLog = () => {
      if (!log.isConnected && log.childElementCount) { shortcuts.onMonitor = null; return; }
      const lines = shortcuts.monitor.filter((m) => m.type === current).slice(-200).reverse();
      log.replaceChildren(...(lines.length ? lines.map((m) => h('div', {}, m.text)) : [h('div', { class: 'hint' }, 'Todavía no llegó ninguna señal.')]));
      const problem = this.app.netStatus?.[current];
      status.textContent = problem ? `⚠ ${problem}` : '';
    };
    const render = () => {
      tabs.replaceChildren(...['midi', 'osc', 'dmx'].map((t) => h('button', { type: 'button', class: t === current ? 'on' : '', onClick: () => { current = t; render(); } }, KINDS[t].name)));
      body.replaceChildren(...pages[current]().filter(Boolean));
      showLog();
    };
    render();
    shortcuts.onMonitor = (type) => { if (type === current || type === 'status') showLog(); };
    // Enchufar, desenchufar o fallar al abrir un dispositivo se ve al momento.
    this.refreshPrefs = () => { if (current === 'midi') render(); };
    dialog('Preferencias de control', [tabs, body, status, h('h3', {}, 'Monitor de señales'), log], { okLabel: 'Cerrar', cancel: false, onApply: () => true, onClose: () => { shortcuts.onMonitor = null; this.refreshPrefs = null; } }).classList.add('prefs');
  }
}
