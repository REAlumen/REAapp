// Comprobaciones de control en vivo dentro de la app real: crossfader, transporte global, clip, transiciones y atajos.
import { getClip, newClip, newComposition, setClip } from './model.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runLive({ app, check, attempt }) {
  const { engine } = app;
  const color = (r, g, b) => newClip({ type: 'generator', gen: 'Color Sólido', values: [r, g, b] }, 'Color Sólido');
  const px = (x = 960, y = 540) => engine.readPixel(x, y).slice(0, 3);
  const like = (a, b, eps = 4) => a.every((v, i) => Math.abs(v - b[i]) <= eps);
  // Composición limpia con un color por capa, en Alpha y a opacidad completa.
  const fresh = (...colors) => {
    app.setComposition(newComposition());
    const { comp } = app;
    comp.layers.forEach((l, i) => {
      l.blend = 'Alpha';
      l.opacity = 1;
      if (!colors[i]) return;
      setClip(comp, l.id, 0, color(...colors[i]));
      engine.trigger(l, getClip(comp, l.id, 0));
    });
    return comp;
  };
  const expect = (name, want, got = px(), eps = 4) => check(name, like(got, want, eps), `${got} (esperado ${want})`);

  await attempt('control: crossfader', async () => {
    const comp = fresh([1, 0, 0], [0, 0, 1]);
    [comp.layers[0].side, comp.layers[1].side] = ['A', 'B'];
    await sleep(120);
    expect('al centro del crossfader cada lado queda al 50 %', [127, 0, 128]);
    comp.crossfader = -1; await sleep(60);
    expect('en A solo se ve A', [255, 0, 0]);
    comp.xfade.curve = 'gentle'; comp.crossfader = -0.5; await sleep(60);
    expect('la curva suave da a B el 14,7 % medido', [218, 0, 37]);
    comp.xfade.curve = 'linear'; comp.xfade.blend = 'Add'; comp.crossfader = 0; await sleep(60);
    expect('con mezcla Add los dos lados se suman', [255, 0, 255]);
    comp.xfade.blend = 'Alpha';
    // Medido: A abajo, sin lado en medio y B arriba: la mezcla entra abajo y la capa sin lado la tapa.
    comp.layers[1].side = ''; comp.layers[2].side = 'B';
    setClip(comp, comp.layers[2].id, 0, color(1, 1, 1));
    engine.trigger(comp.layers[2], getClip(comp, comp.layers[2].id, 0));
    await sleep(120);
    expect('una capa sin lado por encima tapa la mezcla A/B', [0, 0, 255]);
    comp.layers[1].bypass = true;
    comp.layers[0].side = ''; await sleep(60);
    expect('B a medias deja ver la capa sin lado de abajo', [255, 128, 128]);
  });

  await attempt('control: botones A y B', async () => {
    const comp = fresh();
    comp.crossfader = -0.5;
    app.run('crossfader.b');
    check('Corte lleva a B y se queda', comp.crossfader === 1, comp.crossfader);
    comp.xfade.behaviour = 'return'; engine.setCrossfader(-0.5);
    app.run('crossfader.b'); app.run('crossfader.b', 0);
    const there = comp.crossfader;
    app.run('crossfader.b');
    check('Corte y vuelta regresa con la segunda pulsación', there === 1 && comp.crossfader === -0.5, `${there} -> ${comp.crossfader}`);
    comp.xfade.behaviour = 'jump';
    app.run('crossfader.a');
    const held = comp.crossfader;
    app.run('crossfader.a', 0);
    check('Mientras se mantiene vuelve al soltar', held === -1 && comp.crossfader === -0.5, `${held} -> ${comp.crossfader}`);
    comp.xfade.behaviour = 'fade'; engine.setCrossfader(-1);
    app.run('crossfader.b');
    await sleep(500);
    const mid = comp.crossfader;
    await sleep(1700);
    check('Fundido recorre el crossfader en 2 s', mid > -0.75 && mid < -0.2 && comp.crossfader === 1, `${mid.toFixed(2)} -> ${comp.crossfader}`);
    await sleep(60);
    check('el fader de la barra acompaña a los botones', Number(app.ui.xfInput.value) === 1, app.ui.xfInput.value);
  });

  await attempt('control: clip', async () => {
    const comp = fresh([1, 0.5, 0], [0.5, 0.5, 0.5]);
    const top = getClip(comp, comp.layers[1].id, 0);
    comp.layers[1].opacity = 0.5;
    comp.layers[1].blend = 'Add';
    top.blend = 'Multiply';
    await sleep(120);
    expect('la mezcla del clip manda sobre la de la capa', [128, 64, 0]);
    top.blend = 'layer'; await sleep(60);
    expect('sin mezcla propia usa la de la capa', [255, 255, 128]);
    comp.layers[1].bypass = true;
    getClip(comp, comp.layers[0].id, 0).channels.r = false; await sleep(60);
    expect('apagar el canal rojo lo quita de la imagen', [0, 128, 0]);

    const c = document.createElement('canvas');
    c.width = 200; c.height = 200;
    c.getContext('2d').fillStyle = '#ffffff';
    c.getContext('2d').fillRect(0, 0, 200, 200);
    const bytes = await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer();
    const file = await window.native.selftestWrite('cuadrado.png', new Uint8Array(bytes));
    const square = newClip({ type: 'image', path: file }, 'cuadrado');
    setClip(comp, comp.layers[2].id, 1, square);
    engine.trigger(comp.layers[2], square);
    for (let i = 0; i < 40 && !engine.runtime(square).ready; i++) await sleep(50);
    comp.layers[0].bypass = true;
    // Puntos: centro, a 300 px del centro, borde superior del encaje y esquina.
    const seen = async (mode) => { square.resize = mode; await sleep(60); return [[960, 540], [960, 240], [960, 5], [5, 5]].map(([x, y]) => (px(x, y)[0] > 200 ? 1 : 0)).join(''); };
    const sizes = [await seen('original'), await seen('fit'), await seen('stretch'), await seen('fill')].join(' ');
    check('los tamaños original, encajar, estirar y llenar', sizes === '1000 1110 1111 1111', sizes);
    square.resize = 'original'; comp.layers[2].autoSize = 'stretch'; await sleep(60);
    check('el tamaño de la capa manda sobre el del clip', px(5, 5)[0] > 200, px(5, 5));
    comp.layers[2].autoSize = 'off'; square.scaleW = 9; await sleep(60);
    check('el ancho se estira sin cambiar el alto', px(200, 540)[0] > 200 && px(960, 300)[0] < 20, `${px(200, 540)} / ${px(960, 300)}`);
  });

  await attempt('control: reproducción', async () => {
    const comp = fresh([1, 0, 0]);
    const [layer] = comp.layers;
    const a = getClip(comp, layer.id, 0);
    const b = color(0, 1, 0);
    setClip(comp, layer.id, 1, b);
    a.transport.duration = 0.3; a.transport.loop = 'clear';
    engine.trigger(layer, a);
    await sleep(500);
    check('Una vez y salir expulsa el clip al terminar', layer.activeClip === null && like(px(), [0, 0, 0]), `${layer.activeClip} ${px()}`);

    a.transport.duration = 5; a.transport.loop = 'loop'; a.transport.away = 'continue';
    engine.trigger(layer, a); await sleep(300);
    const left = engine.runtime(a).t;
    engine.trigger(layer, b); await sleep(200);
    engine.trigger(layer, a);
    check('Al volver continúa donde quedó', left > 0.15 && Math.abs(engine.runtime(a).t - left) < 0.1, `${left} -> ${engine.runtime(a).t}`);
    b.transport.away = 'relative';
    await sleep(200);
    const now = engine.runtime(a).t;
    engine.trigger(layer, b);
    check('Al volver toma el tiempo del clip anterior', Math.abs(engine.runtime(b).t - now) < 0.1, `${now} -> ${engine.runtime(b).t}`);

    comp.bpm = 480; b.transport.loop = 'random';
    const jumps = new Set();
    for (let i = 0; i < 12; i++) { const t0 = engine.runtime(b).t; await sleep(70); if (Math.abs(engine.runtime(b).t - t0 - 0.07) > 0.08) jumps.add(i); }
    check('al azar salta con los pulsos', jumps.size >= 3, `${jumps.size} saltos en 12 lecturas`);

    b.transport.loop = 'loop';
    app.run('comp.pause');
    const still = engine.runtime(b).t; await sleep(120);
    check('Pausar todos detiene lo que suena', engine.runtime(b).t === still && b.transport.dir === 0);
    app.run('comp.forward'); comp.speed = 0; await sleep(40);
    const zero = engine.runtime(b).t; await sleep(120);
    check('la velocidad general en 0 congela los clips', engine.runtime(b).t === zero);
    comp.speed = 1;
    app.run('layer.1.next');
    check('Clip siguiente pasa a la próxima celda con clip', layer.activeClip === a.id);
    app.run('column.2');
    app.run('column.previous');
    check('Columna anterior dispara la columna previa', layer.activeClip === a.id && engine.column === 0, engine.column);
    app.run('comp.blackout'); await sleep(60);
    const dark = px();
    app.run('comp.blackout'); await sleep(60);
    check('Negro total apaga la salida y la devuelve', like(dark, [0, 0, 0]) && !like(px(), [0, 0, 0]), `${dark} / ${px()}`);
    app.run('comp.eject'); await sleep(60);
    check('Expulsar todo deja la salida en negro', comp.layers.every((l) => !l.activeClip) && like(px(), [0, 0, 0]), px());
    app.run('bpm.pause');
    const beat = engine.beat; await sleep(120);
    check('Pausar el reloj detiene el pulso', engine.beat === beat);
    app.run('bpm.pause');
  });

  await attempt('control: transiciones', async () => {
    const comp = fresh([1, 1, 1]);
    const [layer] = comp.layers;
    const clip = getClip(comp, layer.id, 0);
    engine.disconnect(layer);
    layer.transition = 1;
    engine.trigger(layer, clip); await sleep(500);
    const rising = px()[0];
    check('un clip entra con transición sobre una capa vacía', rising > 60 && rising < 200, rising);
    await sleep(700);
    engine.eject(layer); await sleep(500);
    const falling = px()[0];
    check('un clip expulsado sale con transición', falling > 60 && falling < 200, falling);
    await sleep(700);
    check('al terminar la salida queda en negro', px()[0] === 0, px());
    layer.transitionBlend = 'Push Left';
    engine.trigger(layer, clip); await sleep(500);
    check('la transición usa su propia mezcla', px(1900)[0] > 240 && px(20)[0] < 10, `${px(20)} | ${px(1900)}`);
  });

  await attempt('control: atajos y menús', async () => {
    const comp = fresh([1, 0, 0]);
    const { shortcuts, ui } = app;
    const saved = shortcuts.list;
    shortcuts.list = [];
    await sleep(300);
    check('la app puede pedir los controladores MIDI', !shortcuts.error, shortcuts.error || `${shortcuts.inputs.length} conectados`);
    shortcuts.learn('crossfader');
    shortcuts.message([0xb0, 7, 1]);
    shortcuts.message([0xb0, 7, 127]);
    check('un control MIDI aprendido mueve el crossfader', comp.crossfader === 1, comp.crossfader);
    const key = (type, code, opts = {}) => window.dispatchEvent(Object.defineProperty(new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...opts }), 'target', { value: opts.on || document.body }));
    shortcuts.learn('comp.blackout');
    key('keydown', 'KeyN'); key('keyup', 'KeyN');
    key('keydown', 'KeyN'); key('keyup', 'KeyN');
    check('una tecla aprendida ejecuta su acción', comp.bypass === true, comp.bypass);
    key('keydown', 'KeyN', { on: document.createElement('input') });
    check('al escribir texto los atajos no actúan', comp.bypass === true, comp.bypass);
    comp.bypass = false;

    const cell = document.querySelectorAll('#grid .cell.filled')[0];
    const clip = getClip(comp, comp.layers[0].id, 0);
    cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 200 }));
    const labels = [...document.querySelectorAll('.popup button')].map((b) => b.textContent);
    check('el clic derecho abre el menú del clip y ya no lo borra', getClip(comp, comp.layers[0].id, 0) === clip && labels.some((l) => l.startsWith('Copiar')), labels.join('|'));
    await window.native.selftestShot('14-menu-clip.png');
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    ui.copyClip(comp.layers[0], 0);
    ui.pasteClip(comp.layers[0], 2);
    const copy = getClip(comp, comp.layers[0].id, 2);
    check('copiar y pegar crea un clip independiente', copy && copy.id !== clip.id && copy.source.values.join() === clip.source.values.join());
    ui.cutClip(comp.layers[0], 2);
    check('cortar lo quita de su celda', !getClip(comp, comp.layers[0].id, 2) && !!ui.clipClipboard);

    ui.sel.layer = comp.layers[0].id;
    ui.tab = 'composition';
    ui.renderProps();
    const text = document.getElementById('props').textContent;
    check('el panel de composición tiene Master, Velocidad y Crossfader', ['Master', 'Velocidad', 'Crossfader', 'Curva'].every((w) => text.includes(w)));
    comp.master = 0.3; await sleep(400);
    const shown = [...document.querySelectorAll('#props .param')].find((p) => p.textContent.startsWith('Master')).querySelector('input').value;
    check('un valor cambiado desde fuera se ve en su mando', Math.abs(Number(shown) - 0.3) < 0.01, shown);
    comp.master = 1;
    ui.previewClip(clip);
    await window.native.selftestShot('15-control-en-vivo.png');
    ui.shortcutsDialog();
    await sleep(50);
    await window.native.selftestShot('16-atajos.png');
    check('el diálogo de atajos lista los asignados', document.querySelectorAll('.shortcut-row').length === 2, document.querySelector('.shortcut-list').textContent);
    const button = (name) => [...document.querySelectorAll('.overlay.shortcuts button')].find((b) => b.textContent.startsWith(name));
    button('Asignar').click();
    const listening = !!shortcuts.learning;
    button('Cancelar').click();
    check('cancelar el diálogo deja de escuchar el teclado', listening && !shortcuts.learning && !document.querySelector('.overlay.shortcuts'));
    shortcuts.list = saved;
    shortcuts.save();
    app.setComposition(newComposition());
  });
}
