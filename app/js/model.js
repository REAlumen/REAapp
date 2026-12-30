import { bezierFromCorners } from './warp.js';
import { shapePoints } from './slice-ops.js';

let nextId = 1;
export const uid = () => `${Date.now().toString(36)}${(nextId++).toString(36)}`;

export const BLEND_MODES = [
  'Alpha', 'Add', 'Multiply', 'Screen', 'Overlay', 'Difference', 'Subtract', 'Lighten', 'Darken',
  'Exclusion', 'Hard Light', 'Soft Light', 'Luma Key', 'Luma Key I', 'Luma Is Alpha', 'Difference I', 'Dodge', 'Burn',
  // El orden es el índice del shader (shaders.js): no reordenar.
  '50 Add', '50 Lighten', '50 Subtract', '50 Burn', '50 Difference', '50 Distance', '50 Dodge', '50 Multiply', '50 Overlay',
  '50 Mask', 'Displace', 'RGB', 'Shift RGB', 'Meta Mix', 'Static', 'Noisy',
  'B&W', 'Cut', 'Dissolve', 'to Black', 'to White', 'to Color', 'LoRez', 'Push Down', 'Push Left', 'Push Right', 'Push Up',
  'Wipe Ellipse', 'Zoom In', 'Zoom Out', 'Rotate X', 'Rotate Y', 'Cube', 'Side by Side', 'PiP', 'Tile', 'Parts',
  'Multi Task', 'TimeSwitcher', 'JitterBug', 'Twitch',
];
// Modos que dependen del tiempo o del azar: una sola captura no basta para compararlos píxel a píxel.
export const UNSTABLE_BLENDS = ['Static', 'Noisy', 'Dissolve', 'TimeSwitcher', 'JitterBug', 'Twitch'];

export const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

export function newLayer(i) {
  return {
    // Valores por defecto declarados en los .avc de la app de referencia: mezcla Add y opacidad 0.5 (mezcla completa).
    id: uid(), name: `Layer ${i + 1}`, opacity: 0.5, volume: 1, bypass: false, solo: false,
    blend: 'Add', side: '', transition: 0, effects: [], activeClip: null, autopilot: 'off', master: 1, pan: 0,
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : 0));

// El Master del layer ajusta a la vez la opacidad (fader V) y el volumen (fader A).
export const layerOpacity = (layer) => clamp(layer.opacity * (layer.master ?? 1), 0, 1);

export function audioLevels(comp, layer, clip, gain = 1) {
  return {
    volume: clamp(clip.volume * layer.volume * (layer.master ?? 1) * comp.volume * gain, 0, 1),
    pan: clamp((clip.pan ?? 0) + (layer.pan ?? 0), -1, 1),
  };
}

// Volumen lineal mostrado en decibelios, como en los paneles de la app de referencia.
export const toDb = (v) => (v <= 0 ? '-∞ dB' : `${(20 * Math.log10(v)).toFixed(1)} dB`);

// Sin medir en la app de referencia: sus clips de imagen muestran duraciones distintas según el archivo.
export const STILL_DURATION = 5;

// Fuentes sin duración propia: el clip dura lo que diga su transporte.
export const isStill = (source) => ['image', 'generator', 'text'].includes(source.type);

export function newClip(source, name) {
  return {
    id: uid(), name, source, opacity: 1, volume: 1, pan: 0, x: 0, y: 0, scale: 1, rotation: 0,
    // autopilot del clip: 'layer' sigue la dirección elegida en el layer.
    effects: [], cues: [], trigger: 'normal', beatSnap: 0, autopilot: 'layer',
    transport: { mode: 'timeline', speed: 1, dir: 1, loop: 'loop', beats: 16, in: 0, out: 1, duration: STILL_DURATION },
  };
}

// Columna que el autopilot dispara al terminar un clip. `columns` son las columnas con clip del layer.
// Devuelve null si no hay que cambiar de clip.
export function autopilotColumn(layerMode, clipAction, columns, current, random = Math.random) {
  if (layerMode === 'off' || clipAction === 'none') return null;
  const action = clipAction === 'layer' ? layerMode : clipAction;
  const idx = columns.indexOf(current);
  const n = columns.length;
  if (idx < 0 || n < 2) return null;
  if (action === 'next') return columns[(idx + 1) % n];
  if (action === 'prev') return columns[(idx - 1 + n) % n];
  if (action === 'first') return columns[0] === current ? null : columns[0];
  if (action === 'last') return columns[n - 1] === current ? null : columns[n - 1];
  if (action === 'random') return columns[(idx + 1 + Math.floor(random() * (n - 1))) % n];
  return null;
}

export function newSlice(n, w, h, x = 0, y = 0, sw = w, sh = h) {
  const corners = rect(x, y, sw, sh);
  return {
    id: uid(), name: `Slice ${n}`, enabled: true, solo: false,
    input: rect(x, y, sw, sh), corners, warpMode: 'perspective', bezier: bezierFromCorners(corners), grid: null, subdivX: 0, subdivY: 0,
    // Brillo, contraste y color centrados en 0, como en el panel de la app de referencia.
    opacity: 1, brightness: 0, contrast: 0, r: 0, g: 0, b: 0, flipX: false, flipY: false, isKey: false, blackBg: false,
    edge: { enabled: false, left: 0, right: 0, top: 0, bottom: 0, gamma: 1.8 },
    inputMasks: [],
    // Fuente del slice: la composición o una capa directa. Con una capa, inputBypassSolo decide
    // si el slice respeta el bypass y el solo de esa capa.
    inputSource: { type: 'composition' }, inputBypassSolo: true,
  };
}

// La capa que usa un slice como fuente, o null si usa la composición o la capa ya no existe.
export function sliceLayer(comp, slice) {
  if (slice.inputSource?.type !== 'layer') return null;
  return comp.layers.find((l) => l.id === slice.inputSource.layer) || null;
}

// Slice de forma libre: cada punto de salida corresponde a un punto de entrada.
export function newPolygon(n, kind, screenW, screenH, compW, compH, points) {
  const corners = points || shapePoints(kind, screenW, screenH);
  const s = newSlice(n, screenW, screenH);
  return {
    ...s,
    name: `Polígono ${n}`,
    warpMode: 'polygon',
    corners,
    bezier: [],
    input: corners.map((p) => ({ x: (p.x / screenW) * compW, y: (p.y / screenH) * compH })),
  };
}

export function newMask(stage, kind, w, h, n) {
  return {
    id: uid(), name: `Máscara ${n}`, stage, shape: kind, kind: kind === 'ellipse' ? 'ellipse' : 'polygon', enabled: true, invert: false, feather: 0,
    points: shapePoints(kind, w, h),
  };
}

export function newScreen(n, w, h) {
  return {
    id: uid(), name: `Screen ${n}`, width: w, height: h, device: { type: 'virtual' }, enabled: true,
    opacity: 1, brightness: 0, contrast: 0, r: 0, g: 0, b: 0, testPattern: false, slices: [newSlice(1, w, h)], masks: [],
  };
}

// Actualiza composiciones guardadas con versiones anteriores de REAlumen.
export const isKnownFormat = (comp) => comp?.format === 'realumen-1' || comp?.format === 'prisma-1';

export function migrateComposition(comp) {
  // Archivos creados cuando la app se llamaba de otra forma.
  comp.format = 'realumen-1';
  if (['Prisma VJ', 'Realumen'].includes(comp.ndiOutput?.name)) comp.ndiOutput.name = 'REAlumen';
  // Antes el autopilot solo existía en el clip; ahora el layer lo enciende y el clip elige la acción.
  for (const layer of comp.layers || []) {
    layer.master ??= 1;
    layer.pan ??= 0;
    if (layer.autopilot) continue;
    const clips = (comp.decks || []).flatMap((d) => Object.entries(d.clips).filter(([k]) => k.startsWith(`${layer.id}:`)).map(([, c]) => c));
    layer.autopilot = clips.find((c) => ['next', 'prev', 'random'].includes(c.autopilot))?.autopilot || 'off';
  }
  for (const deck of comp.decks || []) {
    for (const clip of Object.values(deck.clips)) {
      if (!clip.autopilot || clip.autopilot === 'off') clip.autopilot = 'layer';
      clip.transport.duration ??= STILL_DURATION;
      clip.pan ??= 0;
    }
  }
  for (const screen of comp.screens || []) {
    if (!screen.device) {
      screen.device = { type: 'virtual' };
      delete screen.displayId;
    }
    screen.brightness ??= 0;
    screen.contrast ??= 0;
    screen.r ??= 0;
    screen.g ??= 0;
    screen.b ??= 0;
    // Antes las máscaras de entrada eran de la pantalla; ahora pertenecen a cada slice.
    const shared = screen.masks.filter((m) => m.stage === 'input');
    screen.masks = screen.masks.filter((m) => m.stage !== 'input');
    for (const s of screen.slices) {
      s.inputMasks ??= shared.map((m) => ({ ...JSON.parse(JSON.stringify(m)), id: uid() }));
      s.inputSource ??= { type: 'composition' };
      s.inputBypassSolo ??= true;
      if (s.subdivX === undefined) {
        s.contrast = (s.contrast ?? 1) - 1;
        s.r = (s.r ?? 1) - 1;
        s.g = (s.g ?? 1) - 1;
        s.b = (s.b ?? 1) - 1;
        s.subdivX = 0;
        s.subdivY = 0;
        s.grid = null;
      }
    }
  }
  return comp;
}

export function newComposition() {
  const width = 1920;
  const height = 1080;
  const layers = [newLayer(0), newLayer(1), newLayer(2)];
  return {
    format: 'realumen-1', name: 'Composición', width, height, bpm: 120, opacity: 1, volume: 1, crossfader: 0,
    description: '', columns: 9, columnInfo: [], layers, effects: [], activeDeck: 0,
    decks: [{ id: uid(), name: 'Deck 1', clips: {} }, { id: uid(), name: 'Deck 2', clips: {} }],
    screens: [newScreen(1, width, height)],
    ndiOutput: { enabled: false, name: 'REAlumen', fps: 30 },
  };
}

export const clipKey = (layerId, column) => `${layerId}:${column}`;
export const getClip = (comp, layerId, column, deck = comp.activeDeck) => comp.decks[deck].clips[clipKey(layerId, column)] || null;
export const setClip = (comp, layerId, column, clip, deck = comp.activeDeck) => {
  const key = clipKey(layerId, column);
  if (clip) comp.decks[deck].clips[key] = clip;
  else delete comp.decks[deck].clips[key];
};

export function findClip(comp, clipId) {
  for (const deck of comp.decks) {
    for (const [key, clip] of Object.entries(deck.clips)) {
      if (clip.id === clipId) {
        const sep = key.lastIndexOf(':');
        return { clip, deck, layerId: key.slice(0, sep), column: Number(key.slice(sep + 1)) };
      }
    }
  }
  return null;
}

// El clip que suena en una capa, solo si está en una celda de esa misma capa. Un clip movido
// a otra capa no puede seguir sonando, invisible, en la de origen.
export function ownActiveClip(comp, layer) {
  if (!layer.activeClip) return null;
  const found = findClip(comp, layer.activeClip);
  return found && found.layerId === layer.id ? found.clip : null;
}

export function sourceFromPath(path) {
  const ext = path.split('.').pop().toLowerCase();
  const name = path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  const type = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext) ? 'image'
    : ['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac'].includes(ext) ? 'audio' : 'video';
  return { source: { type, path }, name };
}
