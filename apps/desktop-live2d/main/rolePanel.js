const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { webUiTarget } = require('./webUiWindow');
const { watchCodex, quotaSummary, openChatGPT } = require('./codexCapsule');

const CHANNEL = 'live2d:role-panel';
const CAPSULE = 'live2d:codex-capsule';
const DAY = 86400000;

function panelBounds({ x, y }, area) {
  const width = Math.min(336, area.width);
  const height = Math.min(258, area.height);
  const place = (cursor, start, size, span) => Math.max(start, Math.min(
    cursor + size + 10 > start + span ? cursor - size - 10 : cursor + 10, start + span - size));
  return { x: place(x, area.x, width, area.width), y: place(y, area.y, height, area.height), width, height };
}

async function readPanel(gatewayUrl, refresh, signal, now = Date.now(), fetcher = fetch) {
  const base = webUiTarget(gatewayUrl);
  async function request(route, method = 'GET') {
    const result = await fetcher(new URL(route, base), {
      method, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
    });
    if (!result.ok) throw Error('Gateway unavailable');
    const body = await result.json();
    if (!body.ok) throw Error('Query failed');
    return body.data;
  }
  const imported = refresh ? await request('api/usage/codex/import', 'POST').catch(() => null) : undefined;
  const aggregate = from => request('api/usage/aggregate?source=codex&groupBy=day&from='+from+'&to='+(now+1));
  const today = new Date(now).setHours(0, 0, 0, 0);
  const [quota, days, localDay, rolling, minute] = await Promise.all([
    refresh ? request('api/quota/codex/refresh', 'POST') : request('api/quota/codex/current'),
    aggregate(0), aggregate(today), aggregate(now - DAY), aggregate(now - 60000)
  ].map(job => job.catch(() => null)));
  return { quota, days, localDay, rolling, minute, now, importFailed: imported === null || Boolean(imported?.errors) };
}

function attachRolePanel({ avatarWindow, BrowserWindow, screen, ipcMain, gatewayUrl, webUi, logger, avatarPath, launch = openChatGPT }) {
  const avatar = avatarWindow.webContents;
  const avatarUrl = pathToFileURL(avatarPath).href;
  const send = data => { if (!avatar.isDestroyed()) avatar.send(CAPSULE, data); };
  const lifetime = new AbortController();
  let launching, reading, stopWatching, quotaTimer, initialRefresh;
  const file = path.join(__dirname, '../renderer/rolePanel.html');
  const url = pathToFileURL(file).href;
  let panel;
  let pending;
  let controller;
  let closed = false;
  function dismiss() {
    controller?.abort();
    pending = null;
    if (panel && !panel.isDestroyed()) panel.destroy();
    panel = null;
  }
  function show() {
    if (closed) return;
    const rect = avatarWindow.getBounds();
    const cursor = screen.getCursorScreenPoint();
    const point = cursor.x>=rect.x && cursor.x<rect.x+rect.width && cursor.y>=rect.y && cursor.y<rect.y+rect.height
      ? cursor : { x: Math.round(rect.x + rect.width/2), y: rect.y+rect.height-46 };
    const bounds = panelBounds(point, screen.getDisplayNearestPoint(point).workArea);
    if (panel && !panel.isDestroyed()) {
      panel.setBounds(bounds);
      panel.focus();
      return;
    }
    const win = panel = new BrowserWindow({
      ...bounds, title: '八千代 · 角色面板', frame: false, transparent: true, resizable: false,
      show: false, alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true,
        preload: path.join(__dirname, 'rolePanelPreload.js') }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.on('blur', () => { if (panel === win) dismiss(); });
    win.on('closed', () => { if (panel === win) { panel = null; dismiss(); } });
    win.loadFile(file).then(() => {
      if (panel === win && !win.isDestroyed()) { win.show(); win.focus(); }
    }).catch(error => {
      if (panel === win) { logger.error('[desktop-live2d] role panel load failed', error); dismiss(); }
    });
  }
  ipcMain.handle(CHANNEL, async (event, action) => {
    if (!panel || event.sender !== panel.webContents || event.senderFrame?.url !== url || event.senderFrame.parent) return null;
    if (action === 'settings' || action === 'usage') return (await webUi.open(action)).ok;
    if (action !== 'current' && action !== 'refresh') return null;
    if (!pending) {
      controller = new AbortController();
      const job = readPanel(gatewayUrl, action === 'refresh', controller.signal).then(data => {
        if (!closed && panel?.webContents === event.sender) send({quota:quotaSummary(data.quota)});
        return data;
      });
      pending = job.catch(() => null).finally(() => { if (panel?.webContents === event.sender) pending = null; });
    }
    return pending;
  });
  function readQuota() {
    if (closed || !avatarWindow.isVisible() || reading) return;
    reading = (async () => {
      const url = new URL('api/quota/codex/current', webUiTarget(gatewayUrl));
      const result = await fetch(url, { redirect:'error', signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(5000)]) });
      const body = result.ok && await result.json();
      if (!closed) send({quota:body.ok ? quotaSummary(body.data) : null});
    })().catch(()=>{ if (!closed) send({quota:null}); }).finally(()=>{reading=null;});
  }
  ipcMain.handle(CAPSULE, async (event, action) => {
    if (event.sender !== avatar || event.senderFrame?.url !== avatarUrl || event.senderFrame.parent || closed) return false;
    if (action === 'panel') { show(); return true; }
    if (action === 'launch') {
      if (!launching) launching=launch().finally(()=>{ launching=null; });
      return launching;
    }
    return false;
  });
  function ready() {
    if (avatar.getURL() !== avatarUrl || closed) return;
    if (!stopWatching && (!process.env.YACHIYO_ACTIVITY_SOURCES ||
        process.env.YACHIYO_ACTIVITY_SOURCES.split(',').some(item=>item.trim()==='codex'))) {
      stopWatching=watchCodex(label=>send({label}));
    }
    readQuota();
    if (!quotaTimer) {
      // The local gateway can still be starting when the avatar becomes visible.
      initialRefresh=setTimeout(readQuota,5000);
      quotaTimer=setInterval(readQuota,60000);
    }
  }
  avatar.on('did-finish-load', ready);
  avatarWindow.on('show', readQuota);
  avatarWindow.on('hide', dismiss);
  return () => {
    closed = true;
    lifetime.abort();
    clearTimeout(initialRefresh);
    clearInterval(quotaTimer);
    stopWatching?.();
    ipcMain.removeHandler(CAPSULE);
    avatar.off('did-finish-load',ready);
    avatarWindow.off('show',readQuota);
    avatarWindow.off('hide', dismiss);
    ipcMain.removeHandler(CHANNEL);
    dismiss();
  };
}

module.exports = { attachRolePanel, panelBounds, readPanel };
