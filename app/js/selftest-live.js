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

  await attempt('control: menú del clip y paneles', async () => {
    const comp = fresh([1, 0, 0]);
    const { ui } = app;
    await sleep(300);
    const cell = document.querySelectorAll('#grid .cell.filled')[0];
    const clip = getClip(comp, comp.layers[0].id, 0);
    cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 200 }));
    const labels = [...document.querySelectorAll('.popup button')].map((b) => b.textContent);
    check('el clic derecho abre el menú del clip y ya no lo borra', getClip(comp, comp.layers[0].id, 0) === clip && labels.some((l) => l.startsWith('Copiar')), labels.join('|'));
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
    comp.master = 0.3; await sleep(400);
    const shown = document.querySelector('#props [data-command="comp.master"]').value;
    check('un valor cambiado desde fuera se ve en su mando', Math.abs(Number(shown) - 0.3) < 0.01, shown);
    comp.master = 1;
  });

  await attempt('control: edición de atajos', async () => {
    const comp = fresh([1, 0, 0], [0, 1, 0]);
    const { shortcuts, ui, editor } = app;
    const before = { presets: shortcuts.presets, settings: shortcuts.settings };
    shortcuts.presets = JSON.parse('{"key":{"active":"P","sets":{"P":[]}},"midi":{"active":"P","sets":{"P":[]}},"osc":{"active":"P","sets":{"P":[]}},"dmx":{"active":"P","sets":{"P":[]}}}');
    shortcuts.settings = JSON.parse(JSON.stringify(before.settings));
    comp.layers[0].effects.push(ui.newEffect('Invert RGB'));
    ui.sel.layer = comp.layers[0].id;
    ui.tab = 'composition';
    ui.renderAll();
    await sleep(300);
    const key = (code, opts = {}, type = 'keydown') => document.body.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...opts }));
    const tap = (code, opts) => { key(code, opts); key(code, opts, 'keyup'); };
    const click = (selector) => {
      const el = document.querySelector(selector);
      const r = el.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
      for (const [Kind, type] of [[PointerEvent, 'pointerdown'], [MouseEvent, 'mousedown'], [MouseEvent, 'mouseup'], [MouseEvent, 'click']]) el.dispatchEvent(new Kind(type, init));
    };
    const box = (label) => [...document.querySelectorAll('.sc-box')].filter((b) => b.textContent === label);
    const cell = (l, c) => `#grid [data-command="clip.${l}:${c}.connect"]`;
    check('la app puede pedir los controladores MIDI', !shortcuts.error, shortcuts.error || `${shortcuts.inputs.length} conectados`);

    // Como al enchufar un controlador por USB: aparece, se elige en Preferencias y recién entonces se usa.
    const port = (name) => ({ name, state: 'connected', connection: 'closed', onmidimessage: null, sent: [], async open() { this.connection = 'open'; }, async close() { this.connection = 'closed'; }, send(m) { this.sent.push(m); } });
    const [pad, lights] = [port('Fire'), port('Fire')];
    const real = shortcuts.access;
    shortcuts.settings.midi = { inputs: [], outputs: [], middleC: 4 };
    shortcuts.access = { inputs: new Map([[1, pad]]), outputs: new Map([[1, lights]]) };
    shortcuts.bindMidi();
    document.querySelector('#topbar .brand').click();
    const menuItem = [...document.querySelectorAll('.popup button')].find((b) => b.textContent.startsWith('Preferencias'));
    check('el menú REAlumen tiene Preferencias', !!menuItem);
    menuItem.click();
    await sleep(120);
    const device = () => [...document.querySelectorAll('.prefs .midi-device')].find((d) => d.textContent.includes('Fire'));
    check('Preferencias muestra el controlador conectado, sin usarlo todavía', device()?.querySelectorAll('input:checked').length === 0 && pad.connection === 'closed', device()?.textContent);
    editor.enter('midi');
    check('Editar MIDI pide elegir primero el controlador', document.querySelector('.sc-props').textContent.includes('Usar Fire'), document.querySelector('.sc-props').textContent);
    editor.exit();
    device().querySelectorAll('input')[0].click();
    device().querySelectorAll('input')[1].click();
    await sleep(60);
    check('marcar Entrada y Salida adquiere el dispositivo', pad.connection === 'open' && lights.connection === 'open' && device().textContent.includes('en uso'), device().textContent);
    pad.onmidimessage({ data: [0x90, 75, 100] });
    check('el monitor muestra lo que llega del controlador', document.querySelector('.prefs-log').textContent.includes('Fire · 1/D#5 · 100'), document.querySelector('.prefs-log').textContent.slice(0, 80));
    await window.native.selftestShot('14-dispositivos-midi.png');
    document.querySelector('.overlay.prefs form').requestSubmit();

    key('KeyM', { ctrlKey: true, shiftKey: true });
    await sleep(150);
    const boxes = document.querySelectorAll('.sc-box').length;
    check('editar MIDI resalta todo lo asignable sobre la interfaz', editor.type === 'midi' && boxes > 80, boxes);
    const air = comp.layers[1].activeClip;
    click(cell(1, 1));
    check('al editar, un clic elige el clip en lugar de lanzarlo', editor.selected === 'clip.1:1.connect' && comp.layers[1].activeClip === air, editor.selected);
    pad.onmidimessage({ data: [0x90, 75, 100] }); pad.onmidimessage({ data: [0x80, 75, 0] });
    await sleep(120);
    check('tocar un pad lo asigna y se ve encima del clip', box('1/D#5').length === 1 && box('1/D#5')[0].classList.contains('sel'), [...document.querySelectorAll('.sc-box.used')].map((b) => b.textContent).join('|'));
    const text = document.getElementById('browser').textContent;
    check('el panel muestra objetivo, entrada, canal, nota y luz', ['Objetivo', 'Entrada', 'Canal', 'Nota', 'Salida', 'Luz si está', 'Fire'].every((w) => text.includes(w)), text.slice(-260));
    click('#props [data-command="comp.master"]');
    shortcuts.message([0xb0, 16, 64], 'Fire');
    await sleep(120);
    check('un control en el panel también se asigna', box('1/CC 16').length === 1 && document.getElementById('browser').textContent.includes('Absoluto'));
    click('#grid [data-command="layer.1.opacity"]');
    shortcuts.message([0xb0, 17, 64], 'Fire');
    await sleep(120);
    await window.native.selftestShot('15-editar-midi.png');
    editor.select(null);
    shortcuts.message([0x90, 75, 100], 'Fire');
    check('sin nada elegido, tocar un pad muestra qué maneja', editor.selected === 'clip.1:1.connect', editor.selected);
    tap('Delete');
    check('Supr quita el atajo', shortcuts.list('midi').length === 2, shortcuts.list('midi').length);
    click(cell(1, 1));
    shortcuts.message([0x90, 75, 100], 'Fire');
    tap('Escape'); tap('Escape');
    await sleep(60);
    check('Esc termina la edición y devuelve el navegador', !editor.type && !document.querySelector('.sc-box') && ui.browserTab === 'sources', ui.browserTab);
    engine.disconnect(comp.layers[0]);
    shortcuts.message([0x90, 75, 100], 'Fire');
    check('fuera de la edición, el pad lanza el clip', !!comp.layers[0].activeClip);
    await sleep(150);
    check('y su luz recibe el estado del clip al aire', lights.sent.at(-1)?.join() === '144,75,95', JSON.stringify(lights.sent.slice(-3)));
    shortcuts.message([0xb0, 16, 0], 'Fire');
    check('y el mando mueve el Master', comp.master === 0, comp.master);
    comp.master = 1;

    editor.enter('key');
    click('#grid [data-command="layer.1.solo"]');
    tap('KeyG', { shiftKey: true });
    click('#topbar [data-command="crossfader"]');
    tap('KeyV');
    await sleep(120);
    check('las teclas se asignan igual que el MIDI', box('Mayús + G').length === 1 && box('V').length === 1, [...document.querySelectorAll('.sc-box.used')].map((b) => b.textContent).join('|'));
    check('una tecla sobre un fader ofrece Alternar, Ratón y Valor', ['Alternar', 'Ratón', 'Valor fijo'].every((w) => document.querySelector('.sc-props').textContent.includes(w)));
    await window.native.selftestShot('16-editar-teclado.png');
    editor.exit();
    tap('KeyG', { shiftKey: true });
    check('la tecla asignada enciende el Solo', comp.layers[0].solo === true);
    comp.layers[0].solo = false;
    shortcuts.list('key').find((x) => x.command === 'crossfader').mode = 'mouse';
    key('KeyV');
    document.body.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 125, movementY: 0 }));
    key('KeyV', {}, 'keyup');
    check('en modo Ratón, mantener la tecla y mover arrastra el control', Math.abs(comp.crossfader - 0.5) < 0.01, comp.crossfader);
    const field = document.createElement('input');
    document.body.append(field);
    field.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', shiftKey: true, bubbles: true, cancelable: true }));
    field.remove();
    check('al escribir texto los atajos no actúan', comp.layers[0].solo === false);

    const xml = (tag, manager, items) => `<?xml version="1.0"?><${tag} name="Mi mapa"><ShortcutManager name="${manager}">${items}</ShortcutManager></${tag}>`;
    const item = (path, code, more = '', attrs = '') => `<Shortcut behaviour="1028" ${attrs}><ShortcutPath name="InputPath" path="${path}" translationType="1"/><RawInputMessage key="${code}"/>${more}</Shortcut>`;
    const done = editor.importText(xml('MidiShortcutPreset', 'MIDIShortcutManagerShortcuts',
      item('/composition/layers/2/clips/1/connect', '98722966224784272', '<NamedValues><Value first="Connected" second="0.5"/></NamedValues>', 'inputDeviceName="Fire" outputDeviceName="Fire"') + item('/composition/dashboard/link1', '144115188075856304')));
    const [imported] = shortcuts.list('midi');
    check('importa un juego de atajos y avisa lo que falta', imported?.command === 'clip.2:1.connect' && imported.source === 'midi:note:1:75' && imported.device === 'Fire' && imported.out.lights.connected === 0.5 && done.includes('dashboard/link1'), done);
    let refused = '';
    try { editor.importText('<Composition/>'); } catch (err) { refused = err.message; }
    check('un archivo que no es de atajos se rechaza con un mensaje', refused.includes('No es un juego'), refused);

    // DMX y OSC viajan de verdad por la red de este equipo.
    shortcuts.settings.dmx = { inputs: [{ subnet: 0, universe: 0, offset: 0 }], node: 'Prueba', address: '127.0.0.1', port: 28454 };
    Object.assign(shortcuts.settings.osc, { input: true, inPort: 28000, output: true, host: '127.0.0.1', outPort: 28001, all: false, bundle: false });
    app.configureNet();
    await sleep(200);
    const art = (...levels) => window.native.selftestUdp([...'Art-Net\0'].map((c) => c.charCodeAt(0)).concat([0, 0x50, 0, 14, 0, 0, 0, 0, 0, levels.length], levels), 28454);
    await art(0, 0, 0); await sleep(80);
    editor.enter('dmx');
    click('#grid [data-command="layer.2.master"]');
    await art(0, 0, 90); await sleep(120);
    check('mover un canal DMX lo asigna', shortcuts.list('dmx')[0]?.source === 'dmx:1:3' && box('1/3').length >= 1, JSON.stringify(shortcuts.list('dmx')));
    await window.native.selftestShot('17-editar-dmx.png');
    editor.exit();
    await art(0, 0, 51); await sleep(120);
    check('el canal DMX mueve el fader', Math.abs(comp.layers[1].master - 0.2) < 0.005, comp.layers[1].master);

    editor.enter('osc');
    click('#grid [data-command="layer.1.opacity"]');
    await sleep(120);
    const osc = document.querySelector('.sc-props').textContent;
    check('editar OSC muestra las direcciones del control', osc.includes('/composition/layers/1/video/opacity') && osc.includes('/composition/selectedlayer/video/opacity') && osc.includes('Float'), osc);
    document.querySelector('.sc-props input[type=checkbox]').click();
    await window.native.selftestShot('18-editar-osc.png');
    editor.exit();
    const heard = window.native.selftestUdpListen(28001, 500);
    await sleep(100);
    const bytes = (path, tag, value) => { const d = new DataView(new ArrayBuffer(4)); if (tag === 'f') d.setFloat32(0, value); else d.setInt32(0, value); const str = (x) => { const a = [...`${x}\0`].map((c) => c.charCodeAt(0)); while (a.length % 4) a.push(0); return a; }; return [...str(path), ...str(`,${tag}`), ...new Uint8Array(d.buffer)]; };
    await window.native.selftestUdp(bytes('/composition/layers/1/video/opacity', 'f', 0.4), 28000);
    const packets = await heard;
    check('un mensaje OSC mueve el fader', Math.abs(comp.layers[0].opacity - 0.4) < 0.001, comp.layers[0].opacity);
    const last = packets.at(-1) || [];
    check('y el control marcado envía su valor por OSC', String.fromCharCode(...last).startsWith('/composition/layers/1/video/opacity') && Math.abs(new DataView(new Uint8Array(last.slice(-4)).buffer).getFloat32(0) - 0.4) < 0.001, `${packets.length} paquetes`);

    await editor.preferences('dmx');
    await sleep(60);
    const prefs = document.querySelector('.overlay.prefs').textContent;
    check('las preferencias muestran entradas DMX y el monitor de señales', prefs.includes('Lumiverse 1') && prefs.includes('Nueva entrada') && prefs.includes('canal 3'), prefs.slice(0, 200));
    await window.native.selftestShot('19-preferencias.png');
    document.querySelector('.overlay.prefs form').requestSubmit();
    Object.assign(shortcuts, before, { access: real });
    shortcuts.save();
    shortcuts.bindMidi();
    app.configureNet();
    app.setComposition(newComposition());
  });
}
