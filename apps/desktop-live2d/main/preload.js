const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = {
  invoke: 'live2d:rpc:invoke',
  result: 'live2d:rpc:result',
  rendererReady: 'live2d:renderer:ready',
  rendererError: 'live2d:renderer:error',
  getRuntimeConfig: 'live2d:get-runtime-config',
  chatInputSubmit: 'live2d:chat:input:submit',
  chatPanelToggle: 'live2d:chat:panel-toggle',
  chatStateSync: 'live2d:chat:state-sync',
  chatStreamSync: 'live2d:chat:stream-sync',
  chatImagePreviewOpen: 'live2d:chat:image-preview-open',
  bubbleStateSync: 'live2d:bubble:state-sync',
  bubbleMetricsUpdate: 'live2d:bubble:metrics-update',
  modelBoundsUpdate: 'live2d:model:bounds-update',
  actionTelemetry: 'live2d:action:telemetry',
  windowDrag: 'live2d:window:drag',
  windowControl: 'live2d:window:control',
  chatPanelVisibility: 'live2d:chat:panel-visibility',
  windowResizeRequest: 'live2d:window:resize-request',
  windowStateSync: 'live2d:window:state-sync',
  windowInteractivity: 'live2d:window:interactivity'
};

contextBridge.exposeInMainWorld('desktopLive2dBridge', {
  openModels:()=>ipcRenderer.invoke('luna:models'),
  pocket:action=>ipcRenderer.invoke('luna:pocket',action),
  onPocketAudio:fn=>ipcRenderer.on('luna:audio',(_,value)=>fn(value)),
  onPocketStatus:fn=>ipcRenderer.on('luna:voice-status',(_,value)=>fn(value)),
  pocketFinished:(id,ok)=>ipcRenderer.send('luna:audio-ended',id,ok),
  openRolePanel: () => ipcRenderer.invoke('live2d:codex-capsule', 'panel'),
  launchChatGPT: () => ipcRenderer.invoke('live2d:codex-capsule', 'launch'),
  onCapsule(handler) {
    const listener = (_, data) => handler(data);
    ipcRenderer.on('live2d:codex-capsule', listener);
    return () => ipcRenderer.off('live2d:codex-capsule', listener);
  },
  onInvoke(handler) {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on(CHANNELS.invoke, listener);
    return () => ipcRenderer.off(CHANNELS.invoke, listener);
  },
  sendResult(payload) {
    ipcRenderer.send(CHANNELS.result, payload);
  },
  notifyReady(payload = {}) {
    ipcRenderer.send(CHANNELS.rendererReady, payload);
  },
  notifyError(payload = {}) {
    ipcRenderer.send(CHANNELS.rendererError, payload);
  },
  sendChatInput(payload = {}) {
    ipcRenderer.send(CHANNELS.chatInputSubmit, payload);
  },
  sendChatPanelToggle(payload = {}) {
    ipcRenderer.send(CHANNELS.chatPanelToggle, payload);
  },
  sendChatImagePreviewOpen(payload = {}) {
    ipcRenderer.send(CHANNELS.chatImagePreviewOpen, payload);
  },
  sendModelBounds(payload = {}) {
    ipcRenderer.send(CHANNELS.modelBoundsUpdate, payload);
  },
  sendBubbleMetrics(payload = {}) {
    ipcRenderer.send(CHANNELS.bubbleMetricsUpdate, payload);
  },
  sendActionTelemetry(payload = {}) {
    ipcRenderer.send(CHANNELS.actionTelemetry, payload);
  },
  onChatStateSync(handler) {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on(CHANNELS.chatStateSync, listener);
    return () => ipcRenderer.off(CHANNELS.chatStateSync, listener);
  },
  onChatStreamSync(handler) {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on(CHANNELS.chatStreamSync, listener);
    return () => ipcRenderer.off(CHANNELS.chatStreamSync, listener);
  },
  onBubbleStateSync(handler) {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on(CHANNELS.bubbleStateSync, listener);
    return () => ipcRenderer.off(CHANNELS.bubbleStateSync, listener);
  },
  sendWindowDrag(payload = {}) {
    ipcRenderer.send(CHANNELS.windowDrag, payload);
  },
  sendWindowControl(payload = {}) {
    ipcRenderer.send(CHANNELS.windowControl, payload);
  },
  sendWindowResize(payload = {}) {
    ipcRenderer.send(CHANNELS.windowResizeRequest, payload);
  },
  sendWindowInteractivity(payload = {}) {
    ipcRenderer.send(CHANNELS.windowInteractivity, payload);
  },
  sendChatPanelVisibility(payload = {}) {
    ipcRenderer.send(CHANNELS.chatPanelVisibility, payload);
  },
  onWindowStateSync(handler) {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on(CHANNELS.windowStateSync, listener);
    return () => ipcRenderer.off(CHANNELS.windowStateSync, listener);
  },
  openWebUi() { return ipcRenderer.invoke('live2d:open-webui'); },
  asr(action, payload) { return ipcRenderer.invoke('live2d:asr', action, payload); },
  onAsrInterrupt(handler) {
    const listener = () => handler();
    ipcRenderer.on('live2d:asr:interrupt', listener);
    return () => ipcRenderer.off('live2d:asr:interrupt', listener);
  },
  onControlCancelled(handler) { ipcRenderer.on('live2d:control:cancel', (_, id) => handler(id)); },
  onBehavior(handler) { ipcRenderer.on('live2d:behavior', (_, value) => handler(value)); },
  onControlPriority(handler) { ipcRenderer.on('live2d:control:priority', (_, priority) => handler(priority)); },
  stopChatTurn() { ipcRenderer.send('live2d:chat:stop-turn'); },
  getRuntimeConfig() {
    return ipcRenderer.invoke(CHANNELS.getRuntimeConfig);
  },
});
