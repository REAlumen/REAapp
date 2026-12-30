import {
  BLEND_MODES, STILL_DURATION, audioLevels, autopilotColumn, crossfadeWeight, getClip, isStill, layerOpacity, ownActiveClip, resizeFactors, startTime,
} from './model.js';
import { BLEND_GLSL, EFFECTS, GENERATORS, TRANSITION_START } from './shaders.js';
import { frameAt, isDxvCodec, openMov, readPcmAudio } from './mov.js';

async function fileReader(url) {
  const readAt = async (offset, length) => {
    const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
    return new Uint8Array(await res.arrayBuffer());
  };
  const head = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  const total = Number(head.headers.get('Content-Range')?.split('/')[1]);
  await head.arrayBuffer();
  return { readAt, total };
}

// Un valor dañado en el archivo no puede detener el transporte.
const stillDuration = (clip) => {
  const d = Number(clip.transport.duration);
  return Number.isFinite(d) && d > 0 ? Math.max(0.001, d) : STILL_DURATION;
};

const VS = `#version 300 es
in vec2 a; out vec2 uv; void main(){uv=a*.5+.5;gl_Position=vec4(a,0,1);}`;
const HEADER = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D tex; uniform float time, beat; uniform vec2 res; uniform float p[8];
`;
const TRANSFORM = `${HEADER}
uniform vec2 size, offset, crop; uniform vec4 channels; uniform float rot, opacity; // size: tamaño final en píxeles
void main(){
  vec2 q=(uv-.5)*res-offset; float c=cos(-rot), s=sin(-rot);
  q=vec2(c*q.x-s*q.y,s*q.x+c*q.y); vec2 t=q/max(size,vec2(1e-4))+.5;
  if(t.x<0.||t.y<0.||t.x>1.||t.y>1.){o=vec4(0);return;}
  o=texture(tex,t*crop); o.rgb*=channels.rgb; o.a=mix(1.,o.a,channels.a)*opacity;
}`;
// Compone un color ya mezclado sobre la base, ambos con alfa sin multiplicar.
const COMPOSE = `
vec4 compose(vec4 base, vec3 color, float as){
  float ao=as+base.a*(1.-as);
  return vec4(ao>0.?(color*as+base.rgb*base.a*(1.-as))/ao:vec3(0),ao);
}
vec4 fade(vec4 x, vec4 y, float k){ // fundido que respeta el alfa de cada imagen
  float al=mix(x.a,y.a,k);
  return vec4(al>0.?mix(x.rgb*x.a,y.rgb*y.a,k)/al:vec3(0),al);
}`;
const BLEND = `${HEADER}
uniform sampler2D over; uniform int mode; uniform float opacity, gain;
${BLEND_GLSL}${COMPOSE}
// Medido contra la app de referencia: Alpha funde con la opacidad; los demás modos la usan como crossfade
// (0 = base, 0.5 = mezcla completa, 1 = capa superior).
void main(){
  vec4 a=texture(tex,uv), b=texture(over,uv);
  vec3 s=mix(a.rgb,b.rgb,b.a), r;
  if(mode>=${TRANSITION_START}){vec4 x=transition(mode,uv,opacity); o=mix(a,x,gain); return;}
  if(mode==27){ // 50 Mask: la luminancia de la capa superior recorta el alfa, a fondo a mitad de recorrido.
    float k=1.-abs(2.*opacity-1.);
    vec3 r2=opacity<.5?a.rgb:mix(a.rgb,s,opacity*2.-1.);
    o=vec4(mix(a.rgb,r2,gain),a.a*(1.-.5*(1.-luma(b.rgb))*k*gain)); return;
  }
  if(mode==0){o=compose(a,b.rgb,b.a*opacity*gain); return;}
  // Donde la base es transparente no hay nada con qué mezclar: queda el color de la capa superior.
  r=mix(b.rgb,blendFn(mode,a.rgb,b.rgb),a.a);
  o=opacity<.5?compose(a,r,b.a*opacity*2.*gain):compose(a,mix(r,b.rgb,opacity*2.-1.),b.a*gain);
}`;
const COPY = `${HEADER}
uniform float flip, gain;
void main(){vec2 v=uv; if(flip>.5)v.y=1.-v.y; vec4 c=texture(tex,v); o=vec4(c.rgb*gain*c.a,1);}`;
const MIX = `${HEADER}
uniform sampler2D over; uniform float k;
uniform int mode;
${BLEND_GLSL}${COMPOSE}
// Crossfader y transición entre clips: tex se va y over llega cuando k pasa de 0 a 1.
void main(){
  if(mode>=${TRANSITION_START}){o=transition(mode,uv,k); return;}
  vec4 a=texture(tex,uv), b=texture(over,uv);
  if(mode==0){o=fade(a,b,k); return;}
  vec4 f=compose(a,mix(b.rgb,blendFn(mode,a.rgb,b.rgb),a.a),b.a);
  o=k<.5?fade(a,f,k*2.):fade(f,b,k*2.-1.);
}`;

export class Engine {
  constructor(canvas, comp, onEvent = () => {}) {
    this.canvas = canvas;
    this.onEvent = onEvent;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 no disponible');
    this.gl = gl;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.programs = new Map();
    this.runtimes = new Map();
    this.layerState = new Map();
    // Imagen de cada capa que algún slice usa como fuente, para el renderer de salida.
    this.layerTaps = new Map();
    this.pool = [];
    this.pending = [];
    this.time = 0;
    this.beat = 0;
    // Reloj: pausa, empuje momentáneo del tempo y metrónomo. No se guardan con la composición.
    this.clock = { paused: false, nudge: 0, metronome: false };
    this.sidePress = null; // De dónde venía el crossfader al pulsar A o B.
    this.last = performance.now();
    this.fps = 0;
    this.setComposition(comp);
  }

  setComposition(comp) {
    for (const rt of this.runtimes.values()) this.disposeRuntime(rt);
    this.runtimes.clear();
    this.layerState.clear();
    this.pending = [];
    this.sidePress = null;
    this.sideTarget = null;
    this.previewTarget = null;
    this.comp = comp;
    this.resize();
    for (const layer of comp.layers) {
      if (layer.activeClip) {
        const clip = this.findActive(layer);
        if (clip) this.connect(layer, clip);
        else layer.activeClip = null;
      } else if (layer.triggerFirst) {
        for (let c = 0; c < comp.columns; c++) {
          const clip = getClip(comp, layer.id, c);
          if (clip) { this.connect(layer, clip); break; }
        }
      }
    }
  }

  findActive(layer) {
    return ownActiveClip(this.comp, layer);
  }

  resize() {
    const { gl, comp } = this;
    this.canvas.width = comp.width;
    this.canvas.height = comp.height;
    if (this.previewCtx) {
      this.previewCtx.canvas.width = 640;
      this.previewCtx.canvas.height = Math.round((640 * comp.height) / comp.width);
    }
    for (const t of this.pool) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
    this.pool = [];
  }

  program(key, fs) {
    let p = this.programs.get(key);
    if (p) return p;
    const { gl } = this;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`${key}: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(prog, 0, 'a');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`${key}: ${gl.getProgramInfoLog(prog)}`);
    p = { prog, u: new Map() };
    this.programs.set(key, p);
    return p;
  }

  use(p, target, uniforms = {}) {
    const { gl, comp } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    gl.viewport(0, 0, comp.width, comp.height);
    gl.useProgram(p.prog);
    const loc = (n) => {
      if (!p.u.has(n)) p.u.set(n, gl.getUniformLocation(p.prog, n));
      return p.u.get(n);
    };
    gl.uniform1f(loc('time'), this.time);
    gl.uniform1f(loc('beat'), this.beat);
    gl.uniform2f(loc('res'), comp.width, comp.height);
    let unit = 0;
    for (const [name, v] of Object.entries(uniforms)) {
      const l = loc(name);
      if (v && v.tex) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, v.tex);
        gl.uniform1i(l, unit++);
      } else if (name === 'p') gl.uniform1fv(l, v);
      else if (name === 'mode') gl.uniform1i(l, v);
      else if (Array.isArray(v)) gl[`uniform${v.length}fv`](l, v);
      else gl.uniform1f(l, v);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  acquire() {
    const free = this.pool.find((t) => !t.busy);
    if (free) { free.busy = true; return free; }
    const { gl, comp } = this;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, comp.width, comp.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.texParams();
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const t = { tex, fbo, busy: true };
    this.pool.push(t);
    return t;
  }

  release(t) { t.busy = false; }

  clear(t, alpha = 0) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.clearColor(0, 0, 0, alpha);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  texParams() {
    const { gl } = this;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // ---- Runtime de clips ----
  // `key` separa la reproducción del Preview de la que está al aire.
  runtime(clip, key = clip.id) {
    let rt = this.runtimes.get(key);
    if (rt) return rt;
    const { gl } = this;
    rt = { clip, key, preview: key !== clip.id, t: 0, dur: 8, dir: clip.transport.dir || 1, tex: null, w: this.comp.width, h: this.comp.height, ready: false, error: null };
    this.runtimes.set(key, rt);
    const { source } = clip;
    if (isStill(source)) rt.dur = stillDuration(clip);
    if (source.type === 'capture' || source.type === 'ndi') {
      rt.live = true;
      rt.dur = 1;
      rt.ready = true;
    } else if (source.type === 'video' && /\.mov$/i.test(source.path)) {
      this.openMovClip(clip, rt);
    } else if (source.type === 'video' || source.type === 'audio') {
      this.openMedia(clip, rt);
    } else if (source.type === 'image') {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        rt.tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, rt.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        this.texParams();
        rt.w = img.naturalWidth; rt.h = img.naturalHeight; rt.ready = true;
        this.onEvent('clip', clip);
      };
      img.onerror = () => { rt.error = 'Imagen no compatible'; this.onEvent('clip', clip); };
      img.src = `app://media/${encodeURIComponent(source.path)}`;
    } else if (source.type === 'generator') {
      if (!GENERATORS[source.gen]) rt.error = `Fuente no disponible: ${source.gen}`;
      rt.ready = !rt.error;
    } else if (source.type === 'text') {
      rt.canvas = document.createElement('canvas');
      rt.ready = true;
    } else {
      rt.error = source.reason || 'Fuente no importada';
    }
    return rt;
  }

  // Un .mov puede ser DXV (decodificación propia) o un códec que el navegador ya entiende.
  async openMovClip(clip, rt) {
    const url = `app://media/${encodeURIComponent(clip.source.path)}`;
    try {
      const { readAt, total } = await fileReader(url);
      const meta = await openMov(readAt, total);
      if (!isDxvCodec(meta.codec)) { this.openMedia(clip, rt); return; }
      if (!this.s3tc) {
        this.s3tc = this.gl.getExtension('WEBGL_compressed_texture_s3tc');
        if (!this.s3tc) throw new Error('La GPU no admite texturas S3TC, necesarias para DXV');
      }
      rt.dur = meta.duration;
      rt.w = meta.width;
      rt.h = meta.height;
      rt.times = meta.times;
      rt.fps = meta.offsets.length / meta.duration;
      rt.requested = 0;
      const worker = new Worker('js/dxv-worker.js', { type: 'module' });
      rt.worker = worker;
      worker.onmessage = (e) => this.onDxvMessage(clip, rt, e.data);
      worker.onerror = (e) => { rt.error = `Error en el decodificador DXV: ${e.message}`; this.onEvent('clip', clip); };
      worker.postMessage({
        type: 'open', url, first: 0,
        meta: { offsets: meta.offsets, sizes: meta.sizes, width: meta.width, height: meta.height },
      });
      rt.ready = true;
      this.onEvent('clip', clip);
      if (meta.audio && !rt.preview) {
        rt.hasAudio = true;
        this.loadAudio(clip, rt, meta.audio, readAt);
      }
    } catch (err) {
      if (!rt.disposed) { rt.error = err.message; this.onEvent('clip', clip); }
    }
  }

  onDxvMessage(clip, rt, m) {
    if (rt.disposed) return;
    if (m.type === 'error') { rt.error = m.message; this.onEvent('clip', clip); return; }
    const { gl } = this;
    if (!rt.tex) {
      rt.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, rt.tex);
      this.texParams();
    }
    const internal = m.format === 'dxt1' ? this.s3tc.COMPRESSED_RGB_S3TC_DXT1_EXT : this.s3tc.COMPRESSED_RGBA_S3TC_DXT5_EXT;
    gl.bindTexture(gl.TEXTURE_2D, rt.tex);
    gl.compressedTexImage2D(gl.TEXTURE_2D, 0, internal, m.codedWidth, m.codedHeight, 0, m.data);
    rt.frame = m.index;
    rt.crop = [rt.w / m.codedWidth, rt.h / m.codedHeight];
    rt.decodeMs = m.ms;
    if (m.thumb) {
      const c = document.createElement('canvas');
      c.width = 160; c.height = 90;
      c.getContext('2d').putImageData(new ImageData(m.thumb, 160, 90), 0, 0);
      rt.thumb = c.toDataURL('image/jpeg', 0.7);
      this.onEvent('clip', clip);
    }
  }

  async loadAudio(clip, rt, track, readAt) {
    try {
      const pcm = await readPcmAudio(track, readAt);
      if (rt.disposed) return;
      this.audio ??= new AudioContext();
      const buffer = this.audio.createBuffer(pcm.channels.length, pcm.frames, pcm.sampleRate);
      pcm.channels.forEach((data, i) => buffer.copyToChannel(data, i));
      rt.audioBuffer = buffer;
    } catch (err) {
      rt.audioError = err.message;
      console.warn(`Audio de ${clip.name}:`, err.message);
    }
  }

  stopAudio(rt) {
    if (rt.voice) {
      try { rt.voice.src.stop(); } catch { /* ya detenido */ }
      rt.voice = null;
    }
  }

  // El audio de un <video> solo pasa por Web Audio cuando hace falta panear o subir de 0 dB: así un fallo no lo
  // silencia de entrada.
  mediaAudio(rt, volume, pan) {
    rt.media.volume = Math.min(1, volume);
    if (!rt.panner && pan === 0 && volume <= 1) return;
    if (!rt.panner) {
      try {
        this.audio ??= new AudioContext();
        const src = this.audio.createMediaElementSource(rt.media);
        rt.panner = this.audio.createStereoPanner();
        rt.boost = this.audio.createGain();
        src.connect(rt.boost).connect(rt.panner).connect(this.audio.destination);
      } catch (err) {
        rt.panner = { pan: { value: 0 }, failed: err.message };
        console.warn('Paneo no disponible:', err.message);
      }
    }
    rt.panner.pan.value = pan;
    if (rt.boost) rt.boost.gain.value = Math.max(1, volume);
    if (this.audio?.state === 'suspended') this.audio.resume();
  }

  // Mantiene la voz alineada con el transporte: se reinicia si hay salto o cambio de velocidad.
  stepAudio(rt, rate, dir, volume, pan = 0) {
    if (!rt.audioBuffer) return;
    const now = this.audio.currentTime;
    const v = rt.voice;
    if (dir <= 0 || rate <= 0) { this.stopAudio(rt); return; }
    const expected = v ? v.t0 + (now - v.at) * v.rate : 0;
    if (!v || v.rate !== rate || Math.abs(expected - rt.t) > 0.12) {
      this.stopAudio(rt);
      const src = this.audio.createBufferSource();
      const gain = this.audio.createGain();
      const panner = this.audio.createStereoPanner();
      src.buffer = rt.audioBuffer;
      src.playbackRate.value = rate;
      src.connect(gain).connect(panner).connect(this.audio.destination);
      src.start(0, Math.min(rt.t, rt.audioBuffer.duration));
      rt.voice = { src, gain, panner, t0: rt.t, at: now, rate };
    }
    rt.voice.gain.gain.value = volume;
    rt.voice.panner.pan.value = pan;
    if (this.audio.state === 'suspended') this.audio.resume();
  }

  openMedia(clip, rt) {
    const { source } = clip;
    {
      const v = document.createElement(source.type);
      v.preload = 'auto';
      v.playsInline = true;
      v.crossOrigin = 'anonymous';
      v.muted = false;
      v.volume = 0;
      v.addEventListener('loadedmetadata', () => {
        // Algunos WebM no declaran duración: buscar al final obliga al navegador a calcularla.
        if (Number.isFinite(v.duration)) rt.dur = v.duration || 8;
        else v.currentTime = 1e9;
        rt.ready = true;
        this.onEvent('clip', clip);
      });
      v.addEventListener('durationchange', () => {
        if (Number.isFinite(v.duration) && v.duration > 0) rt.dur = v.duration;
      });
      v.addEventListener('error', () => {
        rt.error = 'Códec o archivo no compatible';
        this.onEvent('clip', clip);
      });
      v.src = `app://media/${encodeURIComponent(source.path)}`;
      rt.media = v;
    }
  }

  // ---- Fuentes en vivo: se conectan al usarse y se liberan al dejar de usarse ----
  ensureLive(clip, rt) {
    rt.usedAt = performance.now();
    if (rt.active) return;
    rt.active = true;
    rt.error = null;
    if (clip.source.type === 'ndi') this.openNdi(clip, rt);
    else this.openCapture(clip, rt);
  }

  openNdi(clip, rt) {
    if (!this.ndi?.available) {
      rt.error = this.ndi?.error || 'NDI no disponible';
      this.onEvent('clip', clip);
      return;
    }
    const { gl } = this;
    rt.tally = null;
    rt.ndiId = this.ndi.openReceiver(clip.source.name, {
      onFrame: (m) => {
        if (!rt.tex) {
          rt.tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, rt.tex);
          this.texParams();
        }
        gl.bindTexture(gl.TEXTURE_2D, rt.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, m.width, m.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, m.data);
        rt.w = m.width;
        rt.h = m.height;
        rt.frames = (rt.frames || 0) + 1;
      },
      onError: (message) => {
        rt.error = message;
        this.onEvent('clip', clip);
      },
      onStatus: (connected) => {
        rt.connected = connected;
        this.onEvent('clip', clip);
      },
    });
  }

  // Tally NDI: avisa a la fuente (por ejemplo, la luz de una cámara) si está al aire o en preview.
  updateTally(rt) {
    if (!rt.ndiId) return;
    const program = this.comp.layers.some((l) => l.activeClip === rt.clip.id && !l.bypass && l.opacity > 0);
    const preview = this.previewTarget?.clip === rt.clip;
    const tally = `${program}:${preview}`;
    if (tally !== rt.tally) {
      rt.tally = tally;
      this.ndi.setTally(rt.ndiId, program, preview);
    }
  }

  async openCapture(clip, rt) {
    const { deviceId, label } = clip.source;
    const video = (id) => ({ deviceId: id ? { exact: id } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } });
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: video(deviceId), audio: false });
      } catch (err) {
        // Windows puede cambiar el identificador entre sesiones: se busca por nombre.
        const devices = await navigator.mediaDevices.enumerateDevices();
        const same = devices.find((d) => d.kind === 'videoinput' && d.label === label);
        if (!same) throw err;
        stream = await navigator.mediaDevices.getUserMedia({ video: video(same.deviceId), audio: false });
      }
      if (rt.disposed || !rt.active) { stream.getTracks().forEach((t) => t.stop()); return; }
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.srcObject = stream;
      await v.play();
      rt.media = v;
      rt.stream = stream;
    } catch (err) {
      rt.error = err.name === 'NotReadableError' ? 'El dispositivo está en uso por otra aplicación' : `No se pudo abrir el dispositivo: ${err.message}`;
      this.onEvent('clip', clip);
    }
  }

  closeLive(rt) {
    rt.active = false;
    if (rt.ndiId) { this.ndi.closeReceiver(rt.ndiId); rt.ndiId = null; }
    if (rt.stream) { rt.stream.getTracks().forEach((t) => t.stop()); rt.stream = null; }
    if (rt.media) { rt.media.srcObject = null; rt.media = null; }
  }

  // ---- Preview: un clip, una capa o la composición, sin afectar la salida ----
  previewKey(clip) {
    return clip.source.type === 'capture' || clip.source.type === 'ndi' ? clip.id : `preview:${clip.id}`;
  }

  setPreview(target) {
    const old = this.previewTarget;
    if (old?.kind === 'clip' && old.clip !== target?.clip) {
      const key = this.previewKey(old.clip);
      const rt = this.runtimes.get(key);
      if (rt?.preview) { this.disposeRuntime(rt); this.runtimes.delete(key); }
    }
    if (target?.kind === 'clip') {
      const rt = this.runtime(target.clip, this.previewKey(target.clip));
      if (rt.live && rt.error) { this.closeLive(rt); rt.error = null; }
    }
    this.previewTarget = target;
    this.previewFrames = 0;
    if (this.previewCtx) {
      this.previewCtx.fillStyle = '#000';
      this.previewCtx.fillRect(0, 0, this.previewCtx.canvas.width, this.previewCtx.canvas.height);
    }
  }

  showPreview(tex) {
    this.use(this.program('copy', COPY), null, { tex, flip: 1, gain: 1 });
    this.drawPreviewFromCanvas();
  }

  // Copia la imagen de una capa, ya con sus efectos, al lienzo que leen los slices.
  tapLayer(layer, tex, visible) {
    const { comp } = this;
    let tap = this.layerTaps.get(layer.id);
    if (!tap) {
      const canvas = document.createElement('canvas');
      tap = { canvas, ctx: canvas.getContext('2d', { alpha: false }) };
      this.layerTaps.set(layer.id, tap);
    }
    if (tap.canvas.width !== comp.width || tap.canvas.height !== comp.height) {
      tap.canvas.width = comp.width;
      tap.canvas.height = comp.height;
    }
    if (tex) {
      this.use(this.program('copy', COPY), null, { tex, flip: 1, gain: 1 });
      tap.ctx.drawImage(this.canvas, 0, 0);
    } else {
      tap.ctx.fillStyle = '#000';
      tap.ctx.fillRect(0, 0, comp.width, comp.height);
    }
    tap.visible = visible;
  }

  drawPreviewFromCanvas() {
    const c = this.previewCtx;
    if (!c) return;
    c.drawImage(this.canvas, 0, 0, c.canvas.width, c.canvas.height);
    this.previewFrames++;
  }

  renderPreviewClip(dt) {
    const target = this.previewTarget;
    if (target?.kind !== 'clip' || !this.previewCtx) return;
    const { clip } = target;
    const tex = this.renderClip({ volume: 0 }, clip, dt, 0, this.runtime(clip, this.previewKey(clip)));
    if (!tex) return;
    this.showPreview(tex);
    this.release(tex);
  }

  // El transporte que se edita: el del aire si el clip está conectado; si no, el del Preview.
  displayRuntime(clip) {
    const onAir = this.comp.layers.some((l) => l.activeClip === clip.id);
    if (!onAir && this.previewTarget?.clip === clip) return this.runtime(clip, this.previewKey(clip));
    return this.runtime(clip);
  }

  disposeRuntime(rt) {
    rt.disposed = true;
    if (rt.live) { this.closeLive(rt); if (rt.tex) this.gl.deleteTexture(rt.tex); return; }
    this.stopAudio(rt);
    if (rt.worker) rt.worker.terminate();
    if (rt.media) { rt.media.pause(); rt.media.removeAttribute('src'); rt.media.load(); }
    if (rt.tex) this.gl.deleteTexture(rt.tex);
  }

  forget(clip) {
    if (this.previewTarget?.clip === clip) this.setPreview(null);
    for (const st of this.layerState.values()) if (st.prev === clip) { st.prev = null; st.fading = false; }
    for (const key of [clip.id, `preview:${clip.id}`]) {
      const rt = this.runtimes.get(key);
      if (rt) { this.disposeRuntime(rt); this.runtimes.delete(key); }
    }
  }

  // ---- Disparo ----
  trigger(layer, clip) {
    const snap = clip.beatSnap || 0;
    if (snap > 0) {
      const at = (Math.floor(this.beat / snap) + 1) * snap;
      this.pending = this.pending.filter((q) => q.layer !== layer);
      this.pending.push({ at, layer, clip });
      return;
    }
    this.connect(layer, clip);
  }

  connect(layer, clip) {
    const st = this.state(layer);
    const from = st.clip ? this.runtime(st.clip) : null;
    const again = st.clip === clip;
    if (!again) this.startFade(st);
    st.clip = clip;
    layer.activeClip = clip.id;
    const rt = this.runtime(clip);
    if (rt.live && rt.error) { this.closeLive(rt); rt.error = null; }
    rt.t = startTime(clip.transport, rt.dur, rt.t, !again && from && !from.live ? from.t : null);
    rt.beat = Math.floor(this.beat);
    rt.dir = clip.transport.dir || 1;
    if (rt.media) { try { rt.media.currentTime = rt.t; } catch { /* metadatos aún no listos */ } }
    this.onEvent('connect', { layer, clip });
  }

  // El clip que sonaba pasa a ser el saliente: se ve hasta que termina la transición o, sin transición, hasta que
  // el nuevo tiene su primer cuadro, para que la salida no quede en negro mientras carga.
  startFade(st) {
    if (st.prev) this.pause(st.prev);
    st.prev = st.clip;
    st.fading = true;
    st.fadeStart = this.time;
    st.waitUntil = this.time + 2;
  }

  // Expulsa el clip de la capa con su transición. disconnect lo corta en seco (por ejemplo, al borrarlo).
  eject(layer) {
    const st = this.state(layer);
    if (!st.clip) return;
    this.startFade(st);
    st.clip = null;
    layer.activeClip = null;
    this.onEvent('connect', { layer, clip: null });
  }

  disconnect(layer) {
    const st = this.state(layer);
    if (st.clip) this.pause(st.clip);
    if (st.prev) this.pause(st.prev);
    st.clip = null; st.prev = null; st.fading = false;
    layer.activeClip = null;
    this.onEvent('connect', { layer, clip: null });
  }

  pause(clip) {
    const rt = this.runtimes.get(clip.id);
    if (rt && rt.media) { rt.media.pause(); rt.media.volume = 0; }
    if (rt) this.stopAudio(rt);
  }

  state(layer) {
    let st = this.layerState.get(layer.id);
    if (!st) { st = { clip: null, prev: null, fading: false, fadeStart: 0, waitUntil: 0 }; this.layerState.set(layer.id, st); }
    return st;
  }

  // ---- Control global ----
  // Clips del deck a la vista que tiene una capa, por columna.
  layerColumns(layer) {
    const cols = [];
    for (let c = 0; c < this.comp.columns; c++) if (getClip(this.comp, layer.id, c)) cols.push(c);
    return cols;
  }

  // Dispara el clip siguiente (1) o anterior (-1) de la capa, saltando celdas vacías.
  stepClip(layer, d) {
    const cols = this.layerColumns(layer);
    if (!cols.length) return;
    const i = cols.findIndex((c) => getClip(this.comp, layer.id, c).id === layer.activeClip);
    const next = i < 0 ? (d > 0 ? 0 : cols.length - 1) : (i + d + cols.length) % cols.length;
    this.trigger(layer, getClip(this.comp, layer.id, cols[next]));
  }

  stepColumn(d) {
    const n = this.comp.columns;
    const from = this.column ?? (d > 0 ? -1 : n);
    this.triggerColumn(((from + d) % n + n) % n);
  }

  ejectAll() {
    for (const layer of this.comp.layers) this.eject(layer);
  }

  // Cambia el transporte de todos los clips que suenan: -1, 0, 1 o 'random'.
  globalTransport(mode) {
    for (const layer of this.comp.layers) {
      const { clip } = this.state(layer);
      if (!clip) continue;
      const rt = this.runtime(clip);
      if (mode === 'random') { clip.transport.loop = 'random'; if (clip.transport.dir === 0) clip.transport.dir = 1; } else clip.transport.dir = mode;
      rt.dir = clip.transport.dir || 1;
    }
  }

  // Botones A y B del crossfader. Medido: Cut va y se queda; Cut & Return vuelve con la segunda pulsación;
  // Jump dura mientras se mantiene; Fade recorre una unidad de fase por segundo.
  pressSide(side, down = true) {
    const { comp } = this;
    const to = side === 'A' ? -1 : 1;
    const { behaviour } = comp.xfade;
    if (!down) {
      if (behaviour === 'jump' && this.sidePress?.to === to) { comp.crossfader = this.sidePress.from; this.sidePress = null; }
      return;
    }
    this.sideTarget = null;
    if (behaviour === 'fade') { this.sideTarget = to; return; }
    if (behaviour === 'return' && this.sidePress?.to === to && comp.crossfader === to) {
      comp.crossfader = this.sidePress.from;
      this.sidePress = null;
      return;
    }
    this.sidePress = behaviour === 'cut' ? null : { to, from: comp.crossfader };
    comp.crossfader = to;
  }

  // Mover el fader a mano manda sobre lo que hubieran dejado pendiente los botones.
  setCrossfader(phase) {
    this.sidePress = null;
    this.sideTarget = null;
    this.comp.crossfader = Math.min(1, Math.max(-1, phase));
  }

  // Clic del metrónomo, más agudo en el primer pulso del compás.
  tick(beat) {
    this.audio ??= new AudioContext();
    if (this.audio.state === 'suspended') this.audio.resume();
    const osc = this.audio.createOscillator();
    const gain = this.audio.createGain();
    const at = this.audio.currentTime;
    osc.frequency.value = beat % 4 === 0 ? 1600 : 1000;
    gain.gain.setValueAtTime(0.25, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
    osc.connect(gain).connect(this.audio.destination);
    osc.start(at);
    osc.stop(at + 0.06);
  }

  triggerColumn(column) {
    this.column = column;
    for (const layer of this.comp.layers) {
      if (layer.ignoreColumn) continue;
      const clip = getClip(this.comp, layer.id, column);
      if (clip) this.trigger(layer, clip);
      else this.eject(layer);
    }
  }

  // ---- Cue points ----
  addCue(clip) {
    const rt = this.displayRuntime(clip);
    const t = rt.t;
    clip.cues.push({ id: `${Date.now()}${clip.cues.length}`, name: String.fromCharCode(65 + clip.cues.length % 26), t });
    clip.cues.sort((a, b) => a.t - b.t);
  }

  jumpCue(clip, cue) {
    const rt = this.displayRuntime(clip);
    rt.t = cue.t;
    if (rt.media) rt.media.currentTime = cue.t;
  }

  seek(clip, frac) {
    const rt = this.displayRuntime(clip);
    rt.t = frac * rt.dur;
    if (rt.media && rt.ready) rt.media.currentTime = rt.t;
  }

  // ---- Transporte ----
  step(layer, clip, dt, gain, rt = this.runtime(clip)) {
    if (rt.error || rt.live) return rt;
    const tr = clip.transport;
    if (isStill(clip.source)) rt.dur = stillDuration(clip);
    const lo = tr.in * rt.dur;
    const hi = Math.max(tr.out * rt.dur, lo + 0.001);
    const rate = tr.mode === 'bpm' ? rt.dur / Math.max(0.25, tr.beats * 60 / this.comp.bpm) : tr.speed * this.comp.speed;
    const dir = tr.dir === 0 ? 0 : rt.dir;
    rt.t += dt * rate * dir;
    let wrapped = false;
    const jump = () => { rt.t = lo + Math.random() * (hi - lo) * 0.999; if (rt.media && rt.ready) rt.media.currentTime = rt.t; };
    // Medido: el modo aleatorio salta a otro punto en cada pulso.
    if (tr.loop === 'random' && dir !== 0 && Math.floor(this.beat) !== rt.beat) { rt.beat = Math.floor(this.beat); jump(); }
    if (rt.t >= hi || rt.t < lo) {
      wrapped = true;
      if (tr.loop === 'random') jump();
      else if (tr.loop === 'loop') rt.t = dir >= 0 ? lo + (rt.t - hi) % (hi - lo) : hi - (lo - rt.t) % (hi - lo);
      else if (tr.loop === 'bounce') { rt.dir = -rt.dir; rt.t = Math.min(hi, Math.max(lo, rt.t)); }
      else rt.t = Math.min(hi - 0.001, Math.max(lo, rt.t));
    }
    const levels = audioLevels(this.comp, layer, clip, gain);
    if (rt.media && rt.ready) {
      const m = rt.media;
      this.mediaAudio(rt, levels.volume, levels.pan);
      if (dir > 0 && rate > 0) {
        m.playbackRate = Math.min(16, Math.max(0.0625, rate));
        if (m.paused) m.play().catch(() => {});
        if (Math.abs(m.currentTime - rt.t) > 0.25 && !m.seeking) m.currentTime = rt.t;
      } else {
        if (!m.paused) m.pause();
        if (Math.abs(m.currentTime - rt.t) > 1 / 30 && !m.seeking) m.currentTime = rt.t;
      }
    }
    this.stepAudio(rt, rate, dir, levels.volume, levels.pan);
    // Solo el clip al aire decide qué sigue: el saliente de una transición ya no.
    if (wrapped && !rt.preview && tr.loop !== 'bounce' && this.state(layer).clip === clip) {
      if (!this.autopilot(layer, clip) && tr.loop === 'clear') this.eject(layer);
    }
    return rt;
  }

  autopilot(layer, clip) {
    const { comp } = this;
    const deck = comp.decks[comp.activeDeck];
    const cols = this.layerColumns(layer);
    const current = cols.find((c) => deck.clips[`${layer.id}:${c}`] === clip);
    const target = autopilotColumn(layer.autopilot || 'off', clip.autopilot, cols, current);
    if (target === null) return false;
    this.connect(layer, deck.clips[`${layer.id}:${target}`]);
    return true;
  }

  // ---- Render ----
  sourceTexture(clip, rt) {
    const { gl } = this;
    const { source } = clip;
    if (source.type === 'generator') {
      const def = GENERATORS[source.gen];
      const t = this.acquire();
      const values = new Float32Array(8);
      def.params.forEach((pd, i) => { values[i] = source.values?.[i] ?? pd.def; });
      this.use(this.program(`gen:${source.gen}`, `${HEADER}${def.glsl} void main(){o=fx(uv);}`), t, { p: values });
      return { target: t, w: this.comp.width, h: this.comp.height };
    }
    if (source.type === 'text') {
      this.drawText(source, rt);
      return { tex: rt.tex, w: rt.w, h: rt.h };
    }
    if (rt.live) this.ensureLive(clip, rt);
    if (source.type === 'ndi') return rt.tex ? { tex: rt.tex, w: rt.w, h: rt.h } : null;
    if ((source.type === 'video' || source.type === 'capture') && rt.media && rt.media.readyState >= 2) {
      if (!rt.tex) {
        rt.tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, rt.tex);
        this.texParams();
      }
      gl.bindTexture(gl.TEXTURE_2D, rt.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, rt.media);
      rt.w = rt.media.videoWidth; rt.h = rt.media.videoHeight;
      return { tex: rt.tex, w: rt.w, h: rt.h };
    }
    if (source.type === 'image' && rt.tex) return { tex: rt.tex, w: rt.w, h: rt.h };
    if (rt.worker) {
      const index = frameAt(rt.times, rt.t);
      if (index !== rt.requested) {
        rt.requested = index;
        rt.worker.postMessage({ type: 'want', index });
      }
      if (rt.tex) return { tex: rt.tex, w: rt.w, h: rt.h, crop: rt.crop };
    }
    return null;
  }

  drawText(source, rt) {
    const { gl, comp } = this;
    const sig = JSON.stringify([source.text, source.size, source.color, comp.width, comp.height]);
    if (rt.sig === sig && rt.tex) return;
    rt.sig = sig;
    const c = rt.canvas;
    c.width = comp.width; c.height = comp.height;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = source.color || '#ffffff';
    ctx.font = `bold ${source.size || 160}px Segoe UI, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    String(source.text || '').split('\n').forEach((line, i, all) => {
      ctx.fillText(line, c.width / 2, c.height / 2 + (i - (all.length - 1) / 2) * (source.size || 160) * 1.15);
    });
    if (!rt.tex) rt.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, rt.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    this.texParams();
    rt.w = c.width; rt.h = c.height;
  }

  applyEffects(input, effects) {
    let cur = input;
    for (const fx of effects) {
      const def = EFFECTS[fx.type];
      if (!def || fx.bypass) continue;
      const values = new Float32Array(8);
      def.params.forEach((pd, i) => { values[i] = fx.values?.[i] ?? pd.def; });
      const next = this.acquire();
      this.use(this.program(`fx:${fx.type}`, `${HEADER}${def.glsl} void main(){o=fx(uv);}`), next, { tex: cur, p: values });
      this.release(cur);
      cur = next;
    }
    return cur;
  }

  renderClip(layer, clip, dt, gain, runtime) {
    const rt = this.step(layer, clip, dt, gain, runtime);
    if (rt.error) return null;
    const src = this.sourceTexture(clip, rt);
    if (!src) return null;
    const out = this.acquire();
    this.clear(out);
    const mode = layer.autoSize && layer.autoSize !== 'off' ? layer.autoSize : clip.resize;
    const [fx, fy] = resizeFactors(mode, src.w, src.h, this.comp.width, this.comp.height);
    const ch = clip.channels;
    this.use(this.program('transform', TRANSFORM), out, {
      tex: src.target || { tex: src.tex }, offset: [clip.x, clip.y], crop: src.crop || [1, 1],
      size: [src.w * fx * clip.scale * clip.scaleW, src.h * fy * clip.scale * clip.scaleH],
      channels: [ch.r, ch.g, ch.b, ch.a].map(Number), rot: clip.rotation, opacity: clip.opacity,
    });
    if (src.target) this.release(src.target);
    return this.applyEffects(out, clip.effects);
  }

  // Imagen de la capa con su transición en curso: el clip saliente se funde con el que llega (o con nada).
  renderLayer(layer, dt, gain) {
    const st = this.state(layer);
    const tex = st.clip ? this.renderClip(layer, st.clip, dt, gain) : null;
    if (!st.fading) return tex;
    const waiting = st.clip && !tex && !this.runtime(st.clip).error && this.time < st.waitUntil;
    if (waiting) st.fadeStart = this.time;
    const k = layer.transition > 0 ? (this.time - st.fadeStart) / layer.transition : 1;
    if (!waiting && k >= 1) {
      if (st.prev) this.pause(st.prev);
      st.prev = null;
      st.fading = false;
      return tex;
    }
    const old = st.prev ? this.renderClip(layer, st.prev, dt, gain * (1 - Math.min(1, waiting ? 0 : k))) : null;
    if (waiting) return old;
    if (!old && !tex) return null;
    const blank = () => { const t = this.acquire(); this.clear(t); return t; };
    const from = old || blank();
    const to = tex || blank();
    const mixed = this.acquire();
    this.use(this.program('mix', MIX), mixed, { tex: from, over: to, k, mode: Math.max(0, BLEND_MODES.indexOf(layer.transitionBlend)) });
    this.release(from);
    this.release(to);
    return mixed;
  }

  // Dibuja `tex` sobre `base` y libera ambas.
  stack(base, tex, mode, opacity) {
    const next = this.acquire();
    this.use(this.program('blend', BLEND), next, { tex: base, over: tex, mode, opacity, gain: 1 });
    this.release(base);
    this.release(tex);
    return next;
  }

  frame(now = performance.now()) {
    const { comp } = this;
    const dt = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    this.fps = this.fps * 0.95 + (dt > 0 ? 1 / dt : 0) * 0.05;
    this.time += dt;
    const before = Math.floor(this.beat);
    if (!this.clock.paused) this.beat += dt * comp.bpm * (1 + this.clock.nudge) / 60;
    if (this.clock.metronome && Math.floor(this.beat) !== before) this.tick(Math.floor(this.beat));
    if (this.sideTarget !== null) {
      const d = this.sideTarget - comp.crossfader;
      comp.crossfader = Math.abs(d) <= dt ? this.sideTarget : comp.crossfader + Math.sign(d) * dt;
      if (comp.crossfader === this.sideTarget) this.sideTarget = null;
    }
    this.pending = this.pending.filter((q) => {
      if (this.beat < q.at) return true;
      this.connect(q.layer, q.clip);
      return false;
    });

    this.renderPreviewClip(dt);
    let base = this.acquire();
    this.clear(base, 1); // La composición parte de negro opaco.
    const anySolo = comp.layers.some((l) => l.solo);
    // Medido: las capas de A y de B se componen aparte y se funden según la curva; el resultado entra a la altura
    // de la capa con lado más baja. Las capas sin lado que están por encima se dibujan después.
    const toB = crossfadeWeight(comp.crossfader, comp.xfade.curve);
    const sides = { A: null, B: null };
    const above = [];
    const tapped = new Set();
    for (const screen of comp.screens) {
      for (const s of screen.slices) if (s.inputSource?.type === 'layer') tapped.add(s.inputSource.layer);
    }
    for (const id of this.layerTaps.keys()) if (!tapped.has(id)) this.layerTaps.delete(id);
    for (const layer of comp.layers) {
      // El audio de cada lado llega entero hasta el centro y baja al pasar al otro (sin medir).
      const sideGain = layer.side === 'A' ? Math.min(1, 2 - 2 * toB) : layer.side === 'B' ? Math.min(1, 2 * toB) : 1;
      const visible = !layer.bypass && (!anySolo || layer.solo);
      let tex = this.renderLayer(layer, dt, visible && !comp.bypass ? sideGain : 0);
      if (!tex) {
        if (tapped.has(layer.id)) this.tapLayer(layer, null, visible);
        continue;
      }
      tex = this.applyEffects(tex, layer.effects);
      if (tapped.has(layer.id)) this.tapLayer(layer, tex, visible);
      if (this.previewTarget?.kind === 'layer' && this.previewTarget.layer === layer) this.showPreview(tex);
      if (!visible) { this.release(tex); continue; }
      const st = this.state(layer);
      const own = (st.clip || st.prev)?.blend;
      const mode = Math.max(0, BLEND_MODES.indexOf(own && own !== 'layer' ? own : layer.blend));
      if (layer.side) {
        if (!sides[layer.side]) { sides[layer.side] = this.acquire(); this.clear(sides[layer.side]); }
        sides[layer.side] = this.stack(sides[layer.side], tex, mode, layerOpacity(layer));
      } else if (sides.A || sides.B) above.push([tex, mode, layerOpacity(layer)]);
      else base = this.stack(base, tex, mode, layerOpacity(layer));
    }
    if (sides.A || sides.B) {
      for (const s of ['A', 'B']) if (!sides[s]) { sides[s] = this.acquire(); this.clear(sides[s]); }
      const mixed = this.acquire();
      this.use(this.program('mix', MIX), mixed, { tex: sides.A, over: sides.B, k: toB, mode: Math.max(0, BLEND_MODES.indexOf(comp.xfade.blend)) });
      this.release(sides.A);
      this.release(sides.B);
      base = this.stack(base, mixed, 0, 1);
      for (const [tex, mode, opacity] of above) base = this.stack(base, tex, mode, opacity);
    }
    base = this.applyEffects(base, comp.effects);
    const out = comp.bypass ? 0 : comp.opacity * comp.master;
    if (this.programTap) {
      const program = this.acquire();
      this.use(this.program('copy', COPY), program, { tex: base, flip: 0, gain: out });
      this.programTap(program);
      this.release(program);
    }
    this.use(this.program('copy', COPY), null, { tex: base, flip: 1, gain: out });
    this.release(base);
    if (this.previewTarget?.kind === 'comp') this.drawPreviewFromCanvas();
    for (const rt of this.runtimes.values()) {
      if (rt.live && rt.active && now - rt.usedAt > 2000) this.closeLive(rt);
      else if (rt.live) this.updateTally(rt);
    }
  }

  readPixel(x, y) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const out = new Uint8Array(4);
    gl.readPixels(x, this.comp.height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return [...out];
  }
}
