'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAPI', {
  onState: (callback) => ipcRenderer.on('state', (_event, payload) => callback(payload)),
  onPose: (callback) => ipcRenderer.on('pet:pose', (_event, payload) => callback(payload)),
  onBubbleShow: (callback) => ipcRenderer.on('bubble:enter', () => callback()),
  getState: () => ipcRenderer.invoke('app:get-state'),
  getSettings: () => ipcRenderer.invoke('app:get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('app:set-settings', patch),
  refresh: () => ipcRenderer.send('app:refresh'),
  openPanel: () => ipcRenderer.send('app:open-panel'),
  closePanel: () => ipcRenderer.send('panel:close'),
  cycleSkin: () => ipcRenderer.send('app:cycle-skin'),
  moveBy: (dx, dy) => ipcRenderer.send('pet:move-by', { dx, dy }),
  reportEdges: (edges) => ipcRenderer.send('pet:content-edges', edges),
  reportBubbleHeight: (height) => ipcRenderer.send('bubble:height', height),
  reportHitMask: (mask) => ipcRenderer.send('pet:hit-mask', mask),
  contextMenu: () => ipcRenderer.send('pet:context-menu'),
  setHover: (hovering) => ipcRenderer.send('pet:hover', hovering === true),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
});
