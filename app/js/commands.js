// Registro de comandos: cada acción tiene un identificador estable que usan los botones, el teclado, MIDI y las
// pruebas. No depende de la interfaz: recibe la app y llama al motor o a la composición.
//
// Tipos: 'press' actúa al pulsar; 'hold' recibe 1 al pulsar y 0 al soltar; 'value' recibe un valor de 0 a 1.
// Capas y columnas se numeran desde 1, contando las capas de abajo hacia arriba como en la composición.
import { getClip, findClip } from './model.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// Velocidad con el centro del mando en 1x: la mitad izquierda va de 0 a 1 y la derecha, de 1 a 10.
export const knobToSpeed = (v) => (v <= 0.5 ? v * 2 : 1 + (v - 0.5) * 18);
export const speedToKnob = (s) => (s <= 1 ? s / 2 : 0.5 + (s - 1) / 18);

function build(app, layers, columns) {
  const list = [];
  const add = (id, group, label, kind, run, get) => list.push({ id, group, label, kind, run, get });
  const press = (id, group, label, run) => add(id, group, label, 'press', run);
  const comp = () => app.comp;
  const { engine } = app;
  const bpm = (fn) => () => { comp().bpm = clamp(Math.round(fn(comp().bpm) * 100) / 100, 20, 500); };

  const C = 'Composición';
  press('comp.blackout', C, 'Negro total (bypass)', () => { comp().bypass = !comp().bypass; });
  press('comp.eject', C, 'Expulsar todos los clips', () => engine.ejectAll());
  add('comp.master', C, 'Master', 'value', (v) => { comp().master = v; }, () => comp().master);
  add('comp.opacity', C, 'Opacidad', 'value', (v) => { comp().opacity = v; }, () => comp().opacity);
  add('comp.speed', C, 'Velocidad general', 'value', (v) => { comp().speed = knobToSpeed(v); }, () => speedToKnob(comp().speed));
  press('comp.forward', C, 'Todos adelante', () => engine.globalTransport(1));
  press('comp.backward', C, 'Todos en reversa', () => engine.globalTransport(-1));
  press('comp.pause', C, 'Pausar todos', () => engine.globalTransport(0));
  press('comp.random', C, 'Todos al azar', () => engine.globalTransport('random'));

  const X = 'Crossfader';
  add('crossfader', X, 'Crossfader', 'value', (v) => engine.setCrossfader(v * 2 - 1), () => (comp().crossfader + 1) / 2);
  for (const side of ['A', 'B']) add(`crossfader.${side.toLowerCase()}`, X, `Ir a ${side}`, 'hold', (v) => engine.pressSide(side, v > 0));

  const B = 'BPM';
  press('bpm.tap', B, 'Tap', () => app.tapTempo());
  press('bpm.resync', B, 'Resync', () => { engine.beat = 0; });
  press('bpm.pause', B, 'Pausar reloj', () => { engine.clock.paused = !engine.clock.paused; });
  press('bpm.metronome', B, 'Metrónomo', () => { engine.clock.metronome = !engine.clock.metronome; });
  press('bpm.down', B, 'BPM −1', bpm((b) => b - 1));
  press('bpm.up', B, 'BPM +1', bpm((b) => b + 1));
  press('bpm.half', B, 'BPM /2', bpm((b) => b / 2));
  press('bpm.double', B, 'BPM ×2', bpm((b) => b * 2));
  add('bpm.nudgeDown', B, 'Frenar mientras se mantiene', 'hold', (v) => { engine.clock.nudge = v > 0 ? -0.05 : 0; });
  add('bpm.nudgeUp', B, 'Acelerar mientras se mantiene', 'hold', (v) => { engine.clock.nudge = v > 0 ? 0.05 : 0; });

  const D = 'Decks';
  const deck = (d) => () => { const n = comp().decks.length; comp().activeDeck = (comp().activeDeck + d + n) % n; };
  press('deck.previous', D, 'Deck anterior', deck(-1));
  press('deck.next', D, 'Deck siguiente', deck(1));

  const K = 'Columnas';
  press('column.previous', K, 'Columna anterior', () => engine.stepColumn(-1));
  press('column.next', K, 'Columna siguiente', () => engine.stepColumn(1));
  for (let c = 0; c < columns; c++) press(`column.${c + 1}`, K, `Columna ${c + 1}`, () => engine.triggerColumn(c));

  const S = 'Clip seleccionado';
  const selected = () => findClip(comp(), app.ui?.sel.clip)?.clip;
  const onClip = (fn) => (v) => { const clip = selected(); if (clip) fn(clip, v); };
  add('clip.opacity', S, 'Opacidad', 'value', onClip((c, v) => { c.opacity = v; }), () => selected()?.opacity ?? 0);
  add('clip.speed', S, 'Velocidad', 'value', onClip((c, v) => { c.transport.speed = knobToSpeed(v); }), () => speedToKnob(selected()?.transport.speed ?? 0));
  press('clip.playPause', S, 'Reproducir o pausar', onClip((c) => { c.transport.dir = c.transport.dir === 0 ? engine.runtime(c).dir : 0; }));

  for (let i = 0; i < layers; i++) {
    const n = i + 1;
    const G = `Capa ${n}`;
    const layer = () => comp().layers[i];
    for (const [key, label] of [['master', 'Master'], ['volume', 'Volumen'], ['opacity', 'Opacidad']]) {
      add(`layer.${n}.${key}`, G, label, 'value', (v) => app.setLayerFader(layer(), key, v), () => layer()[key]);
    }
    press(`layer.${n}.bypass`, G, 'Bypass', () => { layer().bypass = !layer().bypass; });
    press(`layer.${n}.solo`, G, 'Solo', () => { layer().solo = !layer().solo; });
    press(`layer.${n}.eject`, G, 'Expulsar clip', () => engine.eject(layer()));
    press(`layer.${n}.previous`, G, 'Clip anterior', () => engine.stepClip(layer(), -1));
    press(`layer.${n}.next`, G, 'Clip siguiente', () => engine.stepClip(layer(), 1));
    for (let c = 0; c < columns; c++) {
      add(`layer.${n}.clip.${c + 1}`, G, `Clip ${c + 1}`, 'hold', (v) => {
        const clip = getClip(comp(), layer().id, c);
        if (v > 0) {
          if (!clip) engine.eject(layer());
          else if (clip.trigger === 'toggle' && layer().activeClip === clip.id) engine.eject(layer());
          else engine.trigger(layer(), clip);
        } else if (clip?.trigger === 'piano' && layer().activeClip === clip.id) engine.eject(layer());
      });
    }
  }
  return new Map(list.map((c) => [c.id, c]));
}

export class Commands {
  constructor(app) {
    this.app = app;
    this.shape = '';
    this.map = new Map();
  }

  // Los comandos por capa y columna dependen del tamaño de la rejilla: se rehacen solo si cambia.
  get all() {
    const { layers, columns } = this.app.comp;
    const shape = `${layers.length}x${columns}`;
    if (shape !== this.shape) {
      this.shape = shape;
      this.map = build(this.app, layers.length, columns);
    }
    return this.map;
  }

  // Ejecuta un comando; devuelve false si no existe (por ejemplo, un atajo a una capa que ya no está).
  run(id, value = 1) {
    const cmd = this.all.get(id);
    if (!cmd) return false;
    const v = clamp(Number.isFinite(value) ? value : 0, 0, 1);
    if (cmd.kind === 'press' && v === 0) return true;
    cmd.run(v);
    if (cmd.kind !== 'value') this.app.onCommand(id);
    return true;
  }
}
