// Registro de comandos: cada control de la interfaz tiene un identificador que usan los botones, el teclado, MIDI,
// OSC, DMX y las pruebas. No depende de la interfaz: recibe la app y llama al motor o a la composición.
//
// Tipos: 'press' actúa al pulsar; 'hold' recibe 1 al pulsar y 0 al soltar; 'toggle' se enciende o apaga;
// 'value' va de 0 a 1 y 'choice' elige una opción de una lista, también con un valor de 0 a 1.
//
// Capas y clips se nombran de tres maneras, como el "Target" de la app de referencia:
//   layer.2.master     por posición (la segunda capa, sea cual sea)
//   layer.sel.master   la capa seleccionada
//   layer.@id.master   esa capa, aunque cambie de lugar
//   clip.2:5.connect   capa 2, columna 5 (también clip.sel:5, clip.sel y clip.@id)
import { BLEND_MODES, MAX_CLIP_VOLUME, MIX_MODES, findClip, getClip } from './model.js';
import { EFFECTS } from './shaders.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const linear = (min, max) => ({ to: (v) => min + v * (max - min), from: (x) => (x - min) / (max - min) });
// Velocidad de 0 a 10 con 1 a un cuarto del recorrido, donde lo tiene el mando de la app de referencia.
const SPEED = Math.log(0.1) / Math.log(0.25);
export const knobToSpeed = (v) => 10 * v ** SPEED;
export const speedToKnob = (s) => (s / 10) ** (1 / SPEED);
const speed = { to: knobToSpeed, from: speedToKnob };
const OFFSET = linear(-16384, 16384);

// ---- Definiciones. Cada función recibe el contexto { app, comp, engine, layer, clip, column }. ----
const press = (label, path, run) => ({ kind: 'press', label, path, run });
const hold = (label, path, run) => ({ kind: 'hold', label, path, run });
const toggle = (label, path, get, set) => ({ kind: 'toggle', label, path, get: (x) => (get(x) ? 1 : 0), run: (x, v) => set(x, v > 0) });
const value = (label, path, get, set, scale = linear(0, 1)) => ({ kind: 'value', label, path, get: (x) => clamp(scale.from(get(x)), 0, 1), run: (x, v) => set(x, scale.to(v)) });
const choice = (label, path, options, get, set) => ({
  kind: 'choice', label, path, options,
  get: (x) => Math.max(0, options.findIndex(([o]) => o === get(x))) / (options.length - 1),
  run: (x, v) => set(x, options[Math.round(v * (options.length - 1))][0]),
});
const prop = (of, key) => [(x) => of(x)[key], (x, v) => { of(x)[key] = v; }];
const names = (list) => list.map((n) => [n, n]);

const comp = (x) => x.comp;
const xf = (x) => x.comp.xfade;
const clock = (x) => x.engine.clock;
const bpm = (fn) => (x) => { x.comp.bpm = clamp(Math.round(fn(x.comp.bpm) * 100) / 100, 20, 500); };
const stepDeck = (d) => (x) => { const n = x.comp.decks.length; x.comp.activeDeck = (x.comp.activeDeck + d + n) % n; };

const COMP = {
  'comp.blackout': toggle('Negro total', 'bypassed', ...prop(comp, 'bypass')),
  'comp.eject': press('Expulsar todo', 'disconnectall', (x) => x.engine.ejectAll()),
  'comp.master': value('Master', 'master', ...prop(comp, 'master')),
  'comp.opacity': value('Opacidad', 'video/opacity', ...prop(comp, 'opacity')),
  'comp.speed': value('Velocidad', 'speed', ...prop(comp, 'speed'), speed),
  'comp.volume': value('Volumen', 'audio/volume', ...prop(comp, 'volume')),
  'comp.pan': value('Paneo', 'audio/pan', ...prop(comp, 'pan'), linear(-1, 1)),
  'comp.forward': press('Todos adelante', 'transport/forward', (x) => x.engine.globalTransport(1)),
  'comp.backward': press('Todos en reversa', 'transport/backward', (x) => x.engine.globalTransport(-1)),
  'comp.pause': press('Pausar todos', 'transport/pause', (x) => x.engine.globalTransport(0)),
  'comp.random': press('Todos al azar', 'transport/random', (x) => x.engine.globalTransport('random')),
  crossfader: value('Crossfader', 'crossfader/phase', (x) => x.comp.crossfader, (x, v) => x.engine.setCrossfader(v), linear(-1, 1)),
  'crossfader.a': hold('Crossfader a A', 'crossfader/sidea', (x, v) => x.engine.pressSide('A', v > 0)),
  'crossfader.b': hold('Crossfader a B', 'crossfader/sideb', (x, v) => x.engine.pressSide('B', v > 0)),
  'crossfader.blend': choice('Mezcla del crossfader', 'crossfader/mixer/blendmode', names(MIX_MODES), ...prop(xf, 'blend')),
  'crossfader.behaviour': choice('Botones A y B', 'crossfader/behaviour', [['cut', 'Corte'], ['return', 'Corte y vuelta'], ['jump', 'Mientras se mantiene'], ['fade', 'Fundido (2 s)']], ...prop(xf, 'behaviour')),
  'crossfader.curve': choice('Curva del crossfader', 'crossfader/curve', [['linear', 'Lineal'], ['gentle', 'Suave'], ['fast', 'Rápida'], ['cut', 'Corte']], ...prop(xf, 'curve')),
  bpm: value('BPM', 'tempocontroller/tempo', ...prop(comp, 'bpm'), linear(20, 500)),
  'bpm.tap': press('Tap', 'tempocontroller/tempotap', (x) => x.app.tapTempo()),
  'bpm.resync': press('Resync', 'tempocontroller/resync', (x) => { x.engine.beat = 0; }),
  'bpm.pause': toggle('Pausar reloj', 'tempocontroller/pause', ...prop(clock, 'paused')),
  'bpm.metronome': toggle('Metrónomo', 'tempocontroller/metronome', ...prop(clock, 'metronome')),
  'bpm.down': press('BPM −1', 'tempocontroller/tempodown', bpm((b) => b - 1)),
  'bpm.up': press('BPM +1', 'tempocontroller/tempoup', bpm((b) => b + 1)),
  'bpm.half': press('BPM /2', 'tempocontroller/tempodivide2', bpm((b) => b / 2)),
  'bpm.double': press('BPM ×2', 'tempocontroller/tempomultiply2', bpm((b) => b * 2)),
  'bpm.nudgeDown': hold('Frenar BPM', 'tempocontroller/tempopull', (x, v) => { clock(x).nudge = v > 0 ? -0.05 : 0; }),
  'bpm.nudgeUp': hold('Acelerar BPM', 'tempocontroller/tempopush', (x, v) => { clock(x).nudge = v > 0 ? 0.05 : 0; }),
  'deck.previous': press('Deck anterior', 'selectprevdeck', stepDeck(-1)),
  'deck.next': press('Deck siguiente', 'selectnextdeck', stepDeck(1)),
  'column.previous': press('Columna anterior', 'connectprevcolumn', (x) => x.engine.stepColumn(-1)),
  'column.next': press('Columna siguiente', 'connectnextcolumn', (x) => x.engine.stepColumn(1)),
};

const layer = (x) => x.layer;
const fade = (key) => [(x) => x.layer[key], (x, v) => x.app.setLayerFader(x.layer, key, v)];
const side = (s) => [(x) => x.layer.side === s, (x, on) => { x.layer.side = on ? s : x.layer.side === s ? '' : x.layer.side; }];
const pilot = (mode) => (x) => { x.layer.autopilot = mode; };
const LAYER = {
  select: press('Seleccionar', 'select', (x) => { x.app.ui.sel.layer = x.layer.id; }),
  master: value('Master', 'master', ...fade('master')),
  bypass: toggle('Bypass', 'bypassed', ...prop(layer, 'bypass')),
  solo: toggle('Solo', 'solo', ...prop(layer, 'solo')),
  eject: press('Expulsar clip', 'clear', (x) => x.engine.eject(x.layer)),
  previous: press('Clip anterior', 'connectprevclip', (x) => x.engine.stepClip(x.layer, -1)),
  next: press('Clip siguiente', 'connectnextclip', (x) => x.engine.stepClip(x.layer, 1)),
  opacity: value('Opacidad', 'video/opacity', ...fade('opacity')),
  volume: value('Volumen', 'audio/volume', ...fade('volume')),
  pan: value('Paneo', 'audio/pan', ...prop(layer, 'pan'), linear(-1, 1)),
  blend: choice('Mezcla', 'video/mixer/blendmode', names(BLEND_MODES), ...prop(layer, 'blend')),
  autoSize: choice('Tamaño automático', 'video/autosize', [['off', 'El de cada clip'], ['fit', 'Encajar'], ['fill', 'Llenar'], ['stretch', 'Estirar']], ...prop(layer, 'autoSize')),
  transition: value('Duración de la transición', 'transition/duration', ...prop(layer, 'transition'), linear(0, 10)),
  transitionBlend: choice('Mezcla de la transición', 'transition/blendmode', names(MIX_MODES), ...prop(layer, 'transitionBlend')),
  sideA: toggle('Lado A', 'crossfadergroup/a', ...side('A')),
  sideB: toggle('Lado B', 'crossfadergroup/b', ...side('B')),
  pilotPrevious: press('Autopilot anterior', 'autopilot/previous', pilot('prev')),
  pilotOff: press('Autopilot apagado', 'autopilot/off', pilot('off')),
  pilotNext: press('Autopilot siguiente', 'autopilot/next', pilot('next')),
  pilotRandom: press('Autopilot al azar', 'autopilot/random', pilot('random')),
};

const clip = (x) => x.clip;
const tr = (x) => x.clip.transport;
const channel = (k) => [(x) => x.clip.channels[k], (x, on) => { x.clip.channels[k] = on; }];
const direction = (d) => (x) => { tr(x).dir = d; x.engine.runtime(x.clip).dir = d || 1; };
const fraction = (x) => { const rt = x.engine.displayRuntime(x.clip); return rt.dur > 0 ? rt.t / rt.dur : 0; };
const CLIP = {
  connect: hold('Lanzar', 'connect', (x, v) => {
    const active = x.clip && x.layer.activeClip === x.clip.id;
    if (v > 0) {
      if (!x.clip || (x.clip.trigger === 'toggle' && active)) x.engine.eject(x.layer);
      else x.engine.trigger(x.layer, x.clip);
    } else if (active && x.clip.trigger === 'piano') x.engine.eject(x.layer);
  }),
  select: press('Seleccionar', 'select', (x) => { if (x.clip) x.app.ui.previewClip(x.clip); else x.app.ui.selectEmpty(x.layer, x.column, false); }),
  opacity: value('Opacidad', 'video/opacity', ...prop(clip, 'opacity')),
  volume: value('Volumen', 'audio/volume', ...prop(clip, 'volume'), linear(0, MAX_CLIP_VOLUME)),
  pan: value('Paneo', 'audio/pan', ...prop(clip, 'pan'), linear(-1, 1)),
  position: value('Posición', 'transport/position', fraction, (x, v) => x.engine.seek(x.clip, v)),
  speed: value('Velocidad', 'transport/position/behaviour/speed', ...prop(tr, 'speed'), speed),
  in: value('Entrada', 'transport/position/in', (x) => tr(x).in, (x, v) => { tr(x).in = Math.min(v, tr(x).out - 0.001); }),
  out: value('Salida', 'transport/position/out', (x) => tr(x).out, (x, v) => { tr(x).out = Math.max(v, tr(x).in + 0.001); }),
  backward: press('Reversa', 'transport/backward', direction(-1)),
  pause: press('Pausa', 'transport/pause', direction(0)),
  forward: press('Adelante', 'transport/forward', direction(1)),
  playPause: press('Reproducir o pausar', 'transport/playpause', (x) => { tr(x).dir = tr(x).dir === 0 ? x.engine.runtime(x.clip).dir : 0; }),
  loop: choice('Modo de reproducción', 'transport/playmode', [['loop', 'Bucle'], ['bounce', 'Rebote'], ['random', 'Al azar en cada pulso'], ['clear', 'Una vez y salir'], ['once', 'Una vez y quedar']], ...prop(tr, 'loop')),
  away: choice('Al volver', 'transport/playmodeaway', [['restart', 'Desde el inicio'], ['continue', 'Donde quedó'], ['relative', 'El tiempo del clip anterior']], ...prop(tr, 'away')),
  blend: choice('Mezcla', 'video/mixer/blendmode', [['layer', 'La de la capa'], ...names(BLEND_MODES)], ...prop(clip, 'blend')),
  resize: choice('Tamaño', 'video/resize', [['fill', 'Llenar'], ['fit', 'Encajar'], ['stretch', 'Estirar'], ['original', 'Tamaño original']], ...prop(clip, 'resize')),
  r: toggle('Canal rojo', 'video/r', ...channel('r')),
  g: toggle('Canal verde', 'video/g', ...channel('g')),
  b: toggle('Canal azul', 'video/b', ...channel('b')),
  a: toggle('Canal alfa', 'video/a', ...channel('a')),
  x: value('Posición X', 'video/effects/transform/positionx', ...prop(clip, 'x'), OFFSET),
  y: value('Posición Y', 'video/effects/transform/positiony', ...prop(clip, 'y'), OFFSET),
  scale: value('Escala', 'video/effects/transform/scale', ...prop(clip, 'scale'), linear(0, 10)),
  scaleW: value('Ancho', 'video/effects/transform/scalew', ...prop(clip, 'scaleW'), linear(0, 10)),
  scaleH: value('Alto', 'video/effects/transform/scaleh', ...prop(clip, 'scaleH'), linear(0, 10)),
  rotation: value('Rotación', 'video/effects/transform/rotationz', ...prop(clip, 'rotation'), linear(-Math.PI, Math.PI)),
};
for (let n = 1; n <= 9; n++) CLIP[`cue${n}`] = press(`Cue ${n}`, `transport/cue/${n}`, (x) => { const cue = x.clip.cues[n - 1]; if (cue) x.engine.jumpCue(x.clip, cue); });

// Parámetro o bypass de un efecto de la composición, una capa o un clip: fx.<efecto>.<parámetro>, contando desde 1.
function effectDef(key, effects) {
  const m = /^fx\.(\d+)\.(\d+|bypass)$/.exec(key);
  const fx = m && effects?.[m[1] - 1];
  const def = fx && EFFECTS[fx.type];
  if (!def) return null;
  const path = `video/effects/${m[1]}/${m[2]}`;
  if (m[2] === 'bypass') return toggle(`${fx.type}: bypass`, path, () => fx.bypass, (_x, on) => { fx.bypass = on; });
  const i = m[2] - 1;
  const q = def.params[i];
  return q ? value(`${fx.type}: ${q.name}`, path, () => fx.values[i], (_x, v) => { fx.values[i] = v; }, linear(q.min, q.max)) : null;
}

const byPath = (defs) => new Map(Object.entries(defs).map(([key, d]) => [d.path, key]));
const PATHS = { comp: byPath(COMP), layer: byPath(LAYER), clip: byPath(CLIP) };

export class Commands {
  constructor(app) { this.app = app; }

  get context() { return { app: this.app, comp: this.app.comp, engine: this.app.engine }; }

  layerAt(ref) {
    const { layers } = this.app.comp;
    if (ref === 'sel') return layers.find((l) => l.id === this.app.ui?.sel.layer) || layers[0];
    if (ref[0] === '@') return layers.find((l) => l.id === ref.slice(1));
    return layers[ref - 1];
  }

  clipAt(ref) {
    const { comp: c } = this.app;
    if (ref === 'sel' || ref[0] === '@') {
      const found = findClip(c, ref === 'sel' ? this.app.ui?.sel.clip : ref.slice(1));
      return found && { clip: found.clip, column: found.column, layer: c.layers.find((l) => l.id === found.layerId) };
    }
    const [l, col] = ref.split(':');
    const owner = this.layerAt(l);
    const column = col - 1;
    return owner && column >= 0 && column < c.columns ? { layer: owner, column, clip: getClip(c, owner.id, column) } : null;
  }

  // Devuelve { id, label, kind, path, options, get, run } o null si hoy no existe a qué apuntar.
  resolve(id) {
    const x = this.context;
    const make = (def, label, prefix, ctx = x) => def && {
      id, label, kind: def.kind, options: def.options, path: `/composition/${prefix}${def.path}`, get: def.get && (() => def.get(ctx)), run: (v) => def.run(ctx, v),
    };
    if (Object.hasOwn(COMP, id)) return make(COMP[id], COMP[id].label, '');
    const [scope, ref, ...rest] = id.split('.');
    const key = rest.join('.');
    if (scope === 'column' && ref >= 1 && ref <= x.comp.columns) return make(press('', `columns/${ref}/connect`, () => x.engine.triggerColumn(ref - 1)), `Columna ${ref}`, '');
    if (scope === 'deck' && x.comp.decks[ref - 1]) return make(press('', `decks/${ref}/select`, () => { x.comp.activeDeck = ref - 1; }), `Deck ${ref}`, '');
    if (scope === 'comp') { const d = effectDef(`${ref}.${key}`, x.comp.effects); return d && make(d, d.label, ''); }
    if (scope === 'layer' && ref && key) {
      const l = this.layerAt(ref);
      const d = l && (Object.hasOwn(LAYER, key) ? LAYER[key] : effectDef(key, l.effects));
      const who = ref === 'sel' ? 'Capa seleccionada' : ref[0] === '@' ? `"${l?.name}"` : `Capa ${ref}`;
      return d ? make(d, `${who} · ${d.label}`, ref === 'sel' ? 'selectedlayer/' : `layers/${ref[0] === '@' ? `by-id/${ref.slice(1)}` : ref}/`, { ...x, layer: l }) : null;
    }
    if (scope === 'clip' && ref && key) {
      const at = this.clipAt(ref);
      if (!at || (!at.clip && !['connect', 'select'].includes(key))) return null;
      const d = Object.hasOwn(CLIP, key) ? CLIP[key] : effectDef(key, at.clip.effects);
      const [l, col] = ref.split(':');
      const who = ref === 'sel' ? 'Clip seleccionado' : ref[0] === '@' ? `"${at.clip?.name}"` : `${l === 'sel' ? 'Capa seleccionada' : `Capa ${l}`} · Clip ${col}`;
      const prefix = ref === 'sel' ? 'selectedclip/' : ref[0] === '@' ? `clips/by-id/${ref.slice(1)}/` : `${l === 'sel' ? 'selectedlayer' : `layers/${l}`}/clips/${col}/`;
      return d ? make(d, `${who} · ${d.label}`, prefix, { ...x, ...at }) : null;
    }
    return null;
  }

  // Ejecuta un comando. Sin valor equivale a pulsar un botón: un interruptor cambia de estado.
  // Devuelve false si no existe (por ejemplo, un atajo a una capa que ya no está).
  run(id, amount) {
    const cmd = this.resolve(id);
    if (!cmd) return false;
    const v = amount === undefined ? (cmd.kind === 'toggle' ? 1 - cmd.get() : 1) : clamp(Number.isFinite(amount) ? amount : 0, 0, 1);
    if (cmd.kind === 'press' && v === 0) return true;
    cmd.run(v);
    this.app.onCommand(id, cmd.kind);
    return true;
  }

  // El mismo control por posición, para saber si dos identificadores apuntan hoy a lo mismo.
  canonical(id) {
    const [scope, ref, ...rest] = id.split('.');
    const { layers } = this.app.comp;
    if (scope === 'layer' && ref) {
      const n = layers.indexOf(this.layerAt(ref)) + 1;
      return n ? `layer.${n}.${rest.join('.')}` : id;
    }
    if (scope === 'clip' && ref) {
      const at = this.clipAt(ref);
      return at?.layer ? `clip.${layers.indexOf(at.layer) + 1}:${at.column + 1}.${rest.join('.')}` : id;
    }
    return id;
  }

  // Formas de nombrar el mismo control: por posición, lo seleccionado o ese en particular.
  variants(id) {
    const [scope, ref, ...rest] = id.split('.');
    const key = rest.join('.');
    if (scope === 'layer' && ref) {
      const l = this.layerAt(ref);
      return l ? [[this.canonical(id), 'Por posición'], [`layer.sel.${key}`, 'Capa seleccionada'], [`layer.@${l.id}.${key}`, 'Esta capa']] : [];
    }
    if (scope === 'clip' && ref) {
      const at = this.clipAt(ref);
      if (!at) return [];
      const list = [[this.canonical(id), 'Por posición']];
      if (['connect', 'select'].includes(key)) list.push([`clip.sel:${at.column + 1}.${key}`, 'Capa seleccionada']);
      else list.push([`clip.sel.${key}`, 'Clip seleccionado']);
      if (at.clip) list.push([`clip.@${at.clip.id}.${key}`, 'Este clip']);
      return list;
    }
    return [];
  }

  // Dirección OSC -> identificador, o null si no se reconoce.
  fromPath(path) {
    const p = /^\/composition\/(.+?)\/?$/.exec(path)?.[1];
    if (!p) return null;
    let m = /^columns\/(\d+)\/connect$/.exec(p);
    if (m) return `column.${m[1]}`;
    m = /^decks\/(\d+)\/select$/.exec(p);
    if (m) return `deck.${m[1]}`;
    const key = (scope, rest) => { const fx = /^video\/effects\/(\d+)\/(\d+|bypass)$/.exec(rest); return fx ? `fx.${fx[1]}.${fx[2]}` : PATHS[scope].get(rest); };
    const id = (prefix, k) => (k ? `${prefix}.${k}` : null);
    m = /^(?:layers\/(\d+)|selectedlayer)\/clips\/(\d+)\/(.+)$/.exec(p);
    if (m) return id(`clip.${m[1] || 'sel'}:${m[2]}`, key('clip', m[3]));
    m = /^clips\/by-id\/([^/]+)\/(.+)$/.exec(p);
    if (m) return id(`clip.@${m[1]}`, key('clip', m[2]));
    m = /^selectedclip\/(.+)$/.exec(p);
    if (m) return id('clip.sel', key('clip', m[1]));
    m = /^layers\/by-id\/([^/]+)\/(.+)$/.exec(p);
    if (m) return id(`layer.@${m[1]}`, key('layer', m[2]));
    m = /^(?:layers\/(\d+)|selectedlayer)\/(.+)$/.exec(p);
    if (m) return id(`layer.${m[1] || 'sel'}`, key('layer', m[2]));
    const direct = PATHS.comp.get(p);
    if (direct) return direct;
    const fx = key('comp', p);
    return fx ? `comp.${fx}` : null;
  }

  // Estado que se devuelve al controlador: encendido o apagado, o los cinco estados de un clip.
  state(id) {
    const [scope, ref, key] = id.split('.');
    if (scope === 'clip' && ['connect', 'select'].includes(key)) {
      const at = this.clipAt(ref);
      if (!at?.clip) return 'empty';
      const on = at.layer.activeClip === at.clip.id;
      const seen = this.app.engine.previewTarget?.clip === at.clip;
      return on ? (seen ? 'both' : 'connected') : seen ? 'previewing' : 'disconnected';
    }
    if (scope === 'column') return this.app.engine.column === ref - 1 ? 'on' : 'off';
    if (scope === 'deck' && ref >= 1) return this.app.comp.activeDeck === ref - 1 ? 'on' : 'off';
    if (scope === 'layer' && key === 'select') return this.layerAt(ref)?.id === this.app.ui?.sel.layer ? 'on' : 'off';
    return this.resolve(id)?.get?.() > 0 ? 'on' : 'off';
  }

  // Controles con estado propio que se envían por OSC cuando se elige enviar todo.
  *outputs() {
    const { comp: c } = this.app;
    for (const [id, d] of Object.entries(COMP)) if (d.get) yield id;
    for (let l = 1; l <= c.layers.length; l++) {
      for (const [key, d] of Object.entries(LAYER)) if (d.get) yield `layer.${l}.${key}`;
      for (let col = 1; col <= c.columns; col++) yield `clip.${l}:${col}.connect`;
    }
  }
}
