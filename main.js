const { app, BrowserWindow, dialog, ipcMain, MessageChannelMain, protocol, screen, session, shell, powerSaveBlocker, utilityProcess } = require('electron');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { ControlNet, adapters } = require('./control-net');

const APP_DIR = path.join(__dirname, 'app');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.mov': 'video/quicktime', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
};
const MEDIA_EXT = new Set(Object.keys(MIME).filter((e) => !['.html', '.js', '.css'].includes(e)));

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
}]);

// Rendimiento de show: la salida no debe frenarse si la ventana principal queda tapada.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

function serveFile(filePath, request) {
  const stat = fs.statSync(filePath);
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    return new Response(Readable.toWeb(fs.createReadStream(filePath, { start, end })), {
      status: 206,
      headers: {
        'Content-Type': type, 'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Access-Control-Allow-Origin': 'app://local',
      },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
    headers: {
      'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': String(stat.size),
      'Access-Control-Allow-Origin': 'app://local',
    },
  });
}

function handleProtocol(request) {
  const url = new URL(request.url);
  try {
    if (url.hostname === 'media') {
      const filePath = decodeURIComponent(url.pathname.slice(1));
      if (!MEDIA_EXT.has(path.extname(filePath).toLowerCase())) return new Response('forbidden', { status: 403 });
      return serveFile(filePath, request);
    }
    const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, '') || 'index.html';
    const filePath = path.join(APP_DIR, rel);
    if (!filePath.startsWith(APP_DIR)) return new Response('forbidden', { status: 403 });
    return serveFile(filePath, request);
  } catch {
    return new Response('not found', { status: 404 });
  }
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600, height: 950, backgroundColor: '#1b1c20', title: 'REAlumen', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  mainWindow.setMenu(null);

  // Las salidas son ventanas hijas del mismo proceso: la composición se copia directamente a ellas.
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const m = /^(output|identify):(\d+):(fullscreen|windowed):/.exec(frameName || '');
    if (url !== 'about:blank' || !m) return { action: 'deny' };
    const display = screen.getAllDisplays().find((d) => String(d.id) === m[2]) || screen.getPrimaryDisplay();
    const b = display.bounds;
    return {
      action: 'allow',
      overrideBrowserWindowOptions: m[3] === 'fullscreen'
        ? { x: b.x, y: b.y, width: b.width, height: b.height, frame: false, backgroundColor: '#000', autoHideMenuBar: true }
        : { x: b.x + 80, y: b.y + 80, width: Math.min(960, b.width - 160), height: Math.min(540, b.height - 160), backgroundColor: '#000', autoHideMenuBar: true, title: 'Salida' },
    };
  });
  mainWindow.webContents.on('did-create-window', (win, { frameName }) => {
    win.setMenu(null);
    const m = /^(output|identify):\d+:(fullscreen|windowed):/.exec(frameName || '');
    if (m?.[2] === 'fullscreen') win.setFullScreen(true);
  });
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(event, () => { if (!mainWindow.isDestroyed()) mainWindow.webContents.send('displays-changed'); });
  }
  mainWindow.on('closed', () => app.quit());
  mainWindow.webContents.once('did-finish-load', startNdiHost);
  mainWindow.loadURL('app://local/index.html');
}

// Control por red (DMX por Art-Net y OSC). No abre ningún puerto hasta que se active en Preferencias.
const controlNet = new ControlNet((type, data) => { if (!mainWindow?.isDestroyed()) mainWindow.webContents.send('control', type, data); });
ipcMain.handle('control-configure', (_e, config) => { controlNet.configure(config); });
ipcMain.handle('control-adapters', () => adapters());
ipcMain.on('control-send', (_e, messages) => controlNet.send(messages));
app.on('before-quit', () => controlNet.close());

function startNdiHost() {
  const child = utilityProcess.fork(path.join(__dirname, 'ndi-host.js'), [], { serviceName: 'REAlumen NDI', stdio: 'inherit' });
  const { port1, port2 } = new MessageChannelMain();
  child.postMessage({ type: 'port' }, [port1]);
  mainWindow.webContents.postMessage('ndi-port', null, [port2]);
  let quitting = false;
  child.on('exit', (code) => {
    if (!quitting && !mainWindow.isDestroyed()) mainWindow.webContents.send('ndi-exit', code);
  });
  // NDI debe cerrar sus emisores y receptores de forma ordenada para que la red lo note al momento.
  app.on('before-quit', () => {
    quitting = true;
    child.postMessage({ type: 'shutdown' });
    setTimeout(() => child.kill(), 800);
  });
}

const FILTERS = {
  media: [{ name: 'Medios', extensions: [...MEDIA_EXT].map((e) => e.slice(1)) }],
  composition: [{ name: 'Composición REAlumen', extensions: ['realumen', 'prisma'] }],
  avc: [{ name: 'Composición .avc', extensions: ['avc'] }],
  shortcuts: [{ name: 'Juego de atajos', extensions: ['xml'] }],
  xml: [{ name: 'Configuración de salida', extensions: ['xml'] }],
};

ipcMain.handle('displays', () => screen.getAllDisplays().map((d, i) => ({
  id: d.id, label: `Pantalla ${i + 1} (${d.size.width}x${d.size.height})${d.id === screen.getPrimaryDisplay().id ? ' · principal' : ''}`,
  width: d.size.width, height: d.size.height, primary: d.id === screen.getPrimaryDisplay().id,
})));
ipcMain.handle('open-files', async (_e, kind, multi) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    filters: FILTERS[kind], properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
  });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('save-file', async (_e, text, defaultName) => {
  const r = await dialog.showSaveDialog(mainWindow, { defaultPath: defaultName, filters: [{ name: 'Composición REAlumen', extensions: ['realumen'] }] });
  if (r.canceled) return null;
  fs.writeFileSync(r.filePath, text, 'utf8');
  return r.filePath;
});
ipcMain.handle('save-png', async (_e, dataUrl, defaultName) => {
  const r = await dialog.showSaveDialog(mainWindow, { defaultPath: defaultName, filters: [{ name: 'Imagen PNG', extensions: ['png'] }] });
  if (r.canceled) return null;
  fs.writeFileSync(r.filePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return r.filePath;
});
// Cada sistema tiene su propio panel de pantallas; si no se puede abrir, la interfaz lo informa.
ipcMain.handle('open-display-settings', async () => {
  try {
    if (process.platform === 'win32') await shell.openExternal('ms-settings:display');
    else if (process.platform === 'darwin') await shell.openExternal('x-apple.systempreferences:com.apple.preference.displays');
    else {
      const { spawn } = require('child_process');
      const child = spawn('gnome-control-center', ['display'], { detached: true, stdio: 'ignore' });
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.unref();
    }
    return true;
  } catch {
    return false;
  }
});
ipcMain.handle('read-text', (_e, filePath) => fs.readFileSync(filePath, 'utf8'));
ipcMain.handle('autosave-write', (_e, text) => {
  fs.writeFileSync(path.join(app.getPath('userData'), 'autosave.realumen'), text, 'utf8');
});
ipcMain.handle('autosave-read', () => {
  // El autoguardado anterior al cambio de nombre sigue en la carpeta de la app antigua.
  for (const file of [path.join(app.getPath('userData'), 'autosave.realumen'), path.join(app.getPath('appData'), 'prisma-vj', 'autosave.prisma')]) {
    try { return fs.readFileSync(file, 'utf8'); } catch { /* se prueba el siguiente */ }
  }
  return null;
});

function readLocalChecks() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'local', 'checks.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function runSelftest() {
  const out = process.env.REALUMEN_SELFTEST_DIR || path.join(app.getPath('temp'), 'realumen-selftest');
  fs.mkdirSync(out, { recursive: true });
  const wc = mainWindow.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error') console.log('[renderer error]', e.message); });
  await new Promise((r) => wc.once('did-finish-load', r));
  const shot = async (name) => fs.writeFileSync(path.join(out, name), (await wc.capturePage()).toPNG());
  ipcMain.handle('selftest-shot', (_e, name) => shot(name));
  // Receptor NDI independiente de la app (SDK oficial, como en las capturas de la app de referencia):
  // un error de orientación que la app cometa al enviar y al recibir no se compensa aquí. Corre en un
  // Node aparte porque koffi.view no está permitido dentro de Electron.
  ipcMain.handle('selftest-ndi-pixels', (_e, match, points) => new Promise((resolve, reject) => {
    const script = path.join(__dirname, 'tools', 'ndi-pixels.mjs');
    require('child_process').execFile('node', [script, match, JSON.stringify(points)], { timeout: 30000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${err.message} ${stderr}`));
      else resolve(JSON.parse(stdout.trim().split('\n').pop()));
    });
  }));
  // Envía un paquete UDP a esta misma máquina, y escucha uno, para probar DMX y OSC de verdad por la red.
  ipcMain.handle('selftest-udp', (_e, bytes, port) => new Promise((resolve) => {
    const s = require('dgram').createSocket('udp4');
    s.send(Buffer.from(bytes), port, '127.0.0.1', () => { s.close(); resolve(); });
  }));
  ipcMain.handle('selftest-udp-listen', (_e, port, ms) => new Promise((resolve) => {
    const got = [];
    const s = require('dgram').createSocket('udp4');
    s.on('message', (b) => got.push([...b]));
    s.bind(port, '127.0.0.1');
    setTimeout(() => { s.close(); resolve(got); }, ms);
  }));
  ipcMain.handle('selftest-write', (_e, name, bytes) => {
    const p = path.join(out, name);
    fs.writeFileSync(p, Buffer.from(bytes));
    return p;
  });
  const options = JSON.stringify({
    video: process.env.REALUMEN_TEST_VIDEO,
    dxvFiles: process.env.REALUMEN_TEST_DXV ? JSON.parse(process.env.REALUMEN_TEST_DXV) : [],
    oracleDir: process.env.REALUMEN_ORACLE_DIR,
    only: process.env.REALUMEN_SELFTEST_ONLY,
    localChecks: readLocalChecks(),
  });
  const result = await wc.executeJavaScript(`import("app://local/js/selftest.js").then((m) => m.run(${options}))`);
  const gpu = await gpuState();
  const hybrid = gpu.devices.some((d) => d.dedicated) && gpu.devices.some((d) => !d.dedicated);
  if (hybrid && gpu.choice !== 'auto') {
    const active = gpu.devices.find((d) => d.active);
    const wantDedicated = gpu.choice === 'high-performance';
    result.checks.push({
      name: `la preferencia de tarjeta gráfica (${gpu.choice}) elige la tarjeta ${wantDedicated ? 'dedicada' : 'integrada'}`,
      ok: !!active && active.dedicated === wantDedicated,
      detail: gpu.devices.map((d) => `${d.vendor}${d.active ? ' (activa)' : ''}`).join(', '),
    });
    result.total = result.checks.length;
    result.failed = result.checks.filter((c) => !c.ok).length;
  }
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  app.exit(result.failed === 0 ? 0 : 1);
}

// La prueba automática no debe tocar el autoguardado real del usuario.
if (process.argv.includes('--selftest')) {
  app.setPath('userData', path.join(app.getPath('temp'), 'realumen-selftest-profile'));
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

// Una sola copia abierta: dos copias se pisan el autoguardado. Abrir otra trae al frente la primera.
// La prueba automática usa su propio perfil, así que puede correr con la app abierta.
if (!process.argv.includes('--selftest') && !app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

// Tarjeta gráfica: Chromium la elige al arrancar, así que cambiarla pide reiniciar la app.
const GPU_SWITCHES = { 'high-performance': 'force_high_performance_gpu', 'low-power': 'force_low_power_gpu', auto: null };
const GPU_VENDORS = { 0x10de: 'NVIDIA', 0x1002: 'AMD', 0x8086: 'Intel' };
// Las tarjetas Intel cuentan como integradas; las NVIDIA y AMD, como dedicadas.
const prefsPath = () => path.join(app.getPath('userData'), 'preferences.json');

function readPrefs() {
  try {
    return JSON.parse(fs.readFileSync(prefsPath(), 'utf8'));
  } catch {
    return {};
  }
}

const gpuChoice = Object.hasOwn(GPU_SWITCHES, readPrefs().gpu) ? readPrefs().gpu : 'high-performance';
if (GPU_SWITCHES[gpuChoice]) app.commandLine.appendSwitch(GPU_SWITCHES[gpuChoice]);

// Solo 'complete' marca la tarjeta activa. Se omite el controlador genérico de Windows y las
// entradas repetidas de una misma tarjeta.
async function gpuState() {
  const info = await app.getGPUInfo('complete');
  const devices = [];
  for (const d of info.gpuDevice || []) {
    if (d.vendorId === 0x1414) continue;
    const vendor = GPU_VENDORS[d.vendorId] || `0x${d.vendorId.toString(16)}`;
    const name = d.deviceString || '';
    const known = devices.find((x) => x.vendor === vendor && x.name === name);
    if (known) {
      known.active ||= !!d.active;
      continue;
    }
    devices.push({ vendor, name, active: !!d.active, dedicated: d.vendorId === 0x10de || d.vendorId === 0x1002 });
  }
  return { choice: gpuChoice, devices };
}

ipcMain.handle('gpu-state', () => gpuState());
ipcMain.handle('gpu-choose', (_e, choice) => {
  if (!Object.hasOwn(GPU_SWITCHES, choice)) return false;
  fs.writeFileSync(prefsPath(), JSON.stringify({ ...readPrefs(), gpu: choice }, null, 2), 'utf8');
  return true;
});
ipcMain.handle('relaunch', () => {
  app.relaunch();
  app.exit(0);
});

app.whenReady().then(() => {
  protocol.handle('app', handleProtocol);
  // Cámaras, capturadoras y controladores MIDI: solo la propia app puede pedirlos.
  // Electron pide 'midiSysex' para cualquier acceso MIDI, aunque la app no solicite mensajes de sistema.
  const allowed = new Set(['media', 'midi', 'midiSysex']);
  const isApp = (url) => (url || '').startsWith('app://local');
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(allowed.has(permission) && isApp(wc.getURL())));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && isApp(origin));
  powerSaveBlocker.start('prevent-display-sleep');
  createWindow();
  if (process.argv.includes('--selftest')) {
    runSelftest().catch((err) => { console.error(err); app.exit(2); });
  }
});
app.on('window-all-closed', () => app.quit());
