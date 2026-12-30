import { Engine } from './engine.js';
import { isKnownFormat, layerOpacity, migrateComposition, newComposition } from './model.js';
import { OutputManager } from './output.js';
import { UI } from './ui.js';
import { AdvancedOutput } from './advanced-output.js';
import { parseAvc } from './avc-import.js';
import { NdiClient, ProgramSender } from './ndi.js';
import { Commands } from './commands.js';
import { Shortcuts } from './shortcuts.js';
import { ShortcutEditor } from './shortcuts-editor.js';

class App {
  constructor() {
    this.comp = newComposition();
    const canvas = document.getElementById('comp');
    this.engine = new Engine(canvas, this.comp, (type, data) => this.onEngine(type, data));
    this.ndi = new NdiClient();
    this.engine.ndi = this.ndi;
    this.program = new ProgramSender(this.engine, this.ndi);
    this.engine.previewCtx = document.getElementById('preview').getContext('2d', { alpha: false, willReadFrequently: false });
    this.engine.resize();
    this.outputs = new OutputManager(canvas, this.ndi);
    this.outputs.layerTaps = this.engine.layerTaps;
    this.outputs.setComposition(this.comp);
    this.outputs.onWindowClosed = () => {
      if (!this.advanced.root.hidden) this.advanced.renderPanels();
      this.ui.renderTop();
    };
    this.commands = new Commands(this);
    this.shortcuts = new Shortcuts(this.commands, { onChange: () => this.editor?.refresh(), onOutput: (list) => window.native.controlSend(list) });
    this.tapTimes = [];
    this.ui = new UI(this);
    this.editor = new ShortcutEditor(this);
    this.advanced = new AdvancedOutput(this);
    this.ui.renderAll();
    this.advanced.refreshDisplays();
    this.ndi.onChange = () => {
      this.syncNdi();
      this.ui.renderTop();
      if (this.ui.browserTab === 'sources') this.ui.renderBrowser();
      if (this.ui.tab === 'composition') this.ui.renderProps();
    };
    this.ui.refreshDevices();
    navigator.mediaDevices.addEventListener('devicechange', () => this.ui.refreshDevices());
    this.shortcuts.connectMidi();
    // Lo que cada tecla tiene impreso, para mostrar los atajos como en el teclado de la persona.
    navigator.keyboard?.getLayoutMap?.().then((map) => { this.shortcuts.layout = map; }).catch(() => {});
    window.native.onControl((type, data) => {
      if (type === 'dmx') this.shortcuts.dmx(data);
      else if (type === 'osc') for (const m of data) this.shortcuts.osc(m.path, m.args);
      else { this.netStatus = data; this.shortcuts.onMonitor?.('status'); }
    });
    this.configureNet();
    window.addEventListener('mousemove', (e) => { if (this.shortcuts.drags.size) this.shortcuts.mouseMove(e.movementX, e.movementY); });
    window.addEventListener('keydown', (e) => this.ui.handleKey(e));
    window.addEventListener('keyup', (e) => this.shortcuts.keyUp(e));
    window.addEventListener('blur', () => this.shortcuts.releaseAll());
    window.addEventListener('mousedown', (e) => {
      for (const menu of document.querySelectorAll('details.menu[open], details.ao-add[open]')) {
        if (!menu.contains(e.target)) menu.open = false;
      }
    });
    window.addEventListener('beforeunload', () => this.outputs.closeAll());
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
    setInterval(() => this.autosave(), 15000);
    this.restore();
  }

  onEngine(type, data) {
    if (type === 'clip') {
      this.ui.makeThumb(data);
      this.ui.renderGridSoon();
      if (this.ui.sel.clip === data.id) this.ui.renderProps();
    }
    if (type === 'connect') this.ui.renderGridSoon();
  }

  // Punto de entrada único de las acciones: botones, teclado, MIDI, OSC, DMX y pruebas. `value` va de 0 a 1.
  run(id, value) { return this.commands.run(id, value); }

  configureNet() {
    this.netStatus = null;
    window.native.controlConfigure(this.shortcuts.settings);
  }

  // Los mandos continuos se reflejan solos (ver UI.tick); el resto redibuja lo suyo.
  onCommand(id, kind) {
    if (id === 'bpm' || id.startsWith('bpm.') || id === 'comp.blackout') this.ui.syncClock();
    if (kind === 'value') return;
    if (id.startsWith('deck.')) this.ui.renderDecks();
    if (/^(comp|clip|layer|crossfader)\./.test(id)) this.ui.renderPropsSoon();
    if (!/^(bpm|crossfader)/.test(id)) this.ui.renderGridSoon();
  }

  tapTempo(now = performance.now()) {
    this.tapTimes = this.tapTimes.filter((t) => now - t < 3000);
    this.tapTimes.push(now);
    if (this.tapTimes.length < 2) return;
    const d = (this.tapTimes.at(-1) - this.tapTimes[0]) / (this.tapTimes.length - 1);
    this.comp.bpm = Math.min(500, Math.max(20, Math.round((60000 / d) * 10) / 10));
  }

  // Fader Start: al subir la imagen desde 0 lanza el primer clip; al llegar a 0 lo expulsa.
  setLayerFader(layer, key, value) {
    const was = layerOpacity(layer);
    layer[key] = value;
    const now = layerOpacity(layer);
    if (!layer.faderStart || key === 'volume') return;
    if (was === 0 && now > 0 && !layer.activeClip) this.engine.stepClip(layer, 1);
    else if (now === 0 && layer.activeClip) this.engine.disconnect(layer);
    else return;
    this.ui.renderGridSoon();
  }

  loop(now) {
    this.engine.frame(now);
    this.outputs.frame();
    this.ui.tick();
    this.shortcuts.tick(now);
    this.editor.tick(now);
    requestAnimationFrame(this.loop);
  }

  syncNdi() {
    this.program.sync(this.comp.ndiOutput);
  }

  disableOutputs() {
    for (const screen of this.comp.screens) {
      screen.device = { type: 'virtual' };
      this.outputs.applyDevice(screen);
    }
  }

  // Abre un número gigante en cada pantalla durante 3 segundos.
  async identifyDisplays() {
    const displays = await window.native.displays();
    displays.forEach((d, i) => {
      const win = window.open('about:blank', `identify:${d.id}:fullscreen:${Date.now()}`);
      if (!win) return;
      win.document.title = `Pantalla ${i + 1}`;
      win.document.body.style.cssText = 'margin:0;background:#000;color:#00c8d7;display:flex;align-items:center;justify-content:center;height:100vh;font:bold 40vh Segoe UI,sans-serif;';
      win.document.body.textContent = String(i + 1);
      setTimeout(() => win.close(), 3000);
    });
  }

  async snapshot() {
    await window.native.savePng(this.engine.canvas.toDataURL('image/png'), `${this.comp.name}.png`);
  }

  setComposition(comp) {
    comp.ndiOutput ??= { enabled: false, name: 'REAlumen', fps: 30 };
    migrateComposition(comp);
    this.comp = comp;
    this.outputs.setComposition(comp);
    this.engine.setComposition(comp);
    this.ui.sel = {};
    this.ui.tab = 'composition';
    this.ui.thumbs.clear();
    this.ui.renderAll();
    this.syncNdi();
    this.restoreDevices();
  }

  // Al abrir, una salida a monitor secundario o NDI vuelve sola; nunca tapa la pantalla principal.
  async restoreDevices() {
    await this.ndi.ready;
    const displays = await window.native.displays();
    const comp = this.comp;
    for (const screen of comp.screens) {
      const { device } = screen;
      if (device.type === 'virtual' || device.type === 'ndi') continue;
      const d = displays.find((x) => x.id === device.displayId);
      if (!d || d.primary) screen.device = { type: 'virtual' };
      else this.outputs.applyDevice(screen);
    }
    this.ui.renderTop();
  }

  serialize() {
    return JSON.stringify(this.comp, null, 1);
  }

  autosave() { window.native.autosaveWrite(this.serialize()); }

  async restore() {
    const text = await window.native.autosaveRead();
    if (!text) return;
    try {
      const comp = JSON.parse(text);
      if (isKnownFormat(comp)) this.setComposition(comp);
    } catch (err) {
      console.warn('Autoguardado ignorado:', err.message);
    }
  }

  newFile() {
    if (window.confirm('¿Crear una composición nueva? Los cambios sin guardar se perderán.')) this.setComposition(newComposition());
  }

  async save() {
    await window.native.saveFile(this.serialize(), `${this.comp.name}.realumen`);
  }

  async open() {
    const [path] = await window.native.openFiles('composition');
    if (!path) return;
    try {
      const comp = JSON.parse(await window.native.readText(path));
      if (!isKnownFormat(comp)) throw new Error('Formato no reconocido');
      this.setComposition(comp);
    } catch (err) {
      window.alert(`No se pudo abrir: ${err.message}`);
    }
  }

  async importAvc() {
    const [path] = await window.native.openFiles('avc');
    if (!path) return;
    try {
      const { comp, stats } = parseAvc(await window.native.readText(path));
      this.setComposition(comp);
      window.alert(`Importados ${stats.clips} clips (${stats.media} con archivo, ${stats.unsupported} fuentes internas sin importar).${stats.unknownBlends ? ` ${stats.unknownBlends} capas usan una mezcla aún sin traducir y quedaron en Alpha.` : ''}${stats.unimplementedBlends.length ? ` Mezclas aún no implementadas (se ven como Alpha): ${[...new Set(stats.unimplementedBlends)].join(', ')}.` : ''}`);
    } catch (err) {
      window.alert(`No se pudo importar: ${err.message}`);
    }
  }
}

window.realumen = new App();
