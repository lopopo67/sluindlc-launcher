'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sluindlc', {
  getStartup: () => ipcRenderer.invoke('app:startup'),
  getVersions: () => ipcRenderer.invoke('minecraft:versions'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  browseClientJar: () => ipcRenderer.invoke('dialog:client-jar'),
  browseGameDir: () => ipcRenderer.invoke('dialog:game-dir'),
  browseJava: () => ipcRenderer.invoke('dialog:java'),
  signIn: () => ipcRenderer.invoke('auth:login'),
  signInOffline: (name) => ipcRenderer.invoke('auth:offline', name),
  signOut: () => ipcRenderer.invoke('auth:logout'),
  play: (version) => ipcRenderer.invoke('game:play', version),
  checkLauncherUpdates: () => ipcRenderer.invoke('launcher:update-check'),
  installLauncherUpdate: () => ipcRenderer.invoke('launcher:update-install'),
  saveUpdateSource: (source) => ipcRenderer.invoke('launcher:update-source-save', source),
  onEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('launcher:event', listener);
    return () => ipcRenderer.removeListener('launcher:event', listener);
  }
});
