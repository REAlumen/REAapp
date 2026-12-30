const { contextBridge, ipcRenderer, webUtils } = require('electron');

ipcRenderer.on('ndi-port', (e) => window.postMessage('ndi-port', '*', e.ports));
ipcRenderer.on('ndi-exit', () => window.postMessage('ndi-exit', '*'));
ipcRenderer.on('displays-changed', () => window.postMessage('displays-changed', '*'));

contextBridge.exposeInMainWorld('native', {
  displays: () => ipcRenderer.invoke('displays'),
  openFiles: (kind, multi = false) => ipcRenderer.invoke('open-files', kind, multi),
  saveFile: (text, name) => ipcRenderer.invoke('save-file', text, name),
  readText: (p) => ipcRenderer.invoke('read-text', p),
  savePng: (dataUrl, name) => ipcRenderer.invoke('save-png', dataUrl, name),
  openDisplaySettings: () => ipcRenderer.invoke('open-display-settings'),
  gpuState: () => ipcRenderer.invoke('gpu-state'),
  gpuChoose: (choice) => ipcRenderer.invoke('gpu-choose', choice),
  relaunch: () => ipcRenderer.invoke('relaunch'),
  controlConfigure: (config) => ipcRenderer.invoke('control-configure', config),
  controlAdapters: () => ipcRenderer.invoke('control-adapters'),
  controlSend: (messages) => ipcRenderer.send('control-send', messages),
  onControl: (fn) => ipcRenderer.on('control', (_e, type, data) => fn(type, data)),
  autosaveWrite: (text) => ipcRenderer.invoke('autosave-write', text),
  autosaveRead: () => ipcRenderer.invoke('autosave-read'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  selftestShot: (name) => ipcRenderer.invoke('selftest-shot', name),
  selftestWrite: (name, bytes) => ipcRenderer.invoke('selftest-write', name, bytes),
  selftestUdp: (bytes, port) => ipcRenderer.invoke('selftest-udp', bytes, port),
  selftestUdpListen: (port, ms) => ipcRenderer.invoke('selftest-udp-listen', port, ms),
  selftestNdiPixels: (match, points) => ipcRenderer.invoke('selftest-ndi-pixels', match, points),
});
