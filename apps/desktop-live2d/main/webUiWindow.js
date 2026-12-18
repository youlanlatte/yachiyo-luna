const fs = require('node:fs/promises');
const path = require('node:path');
const { inspect } = require('node:util');

const CHANNEL = 'live2d:open-webui';

function isPlanLogin(destination,target) {
  return destination.origin === target.origin && ['127.0.0.1','localhost','[::1]'].includes(target.hostname) &&
    /^\/api\/config\/chatgpt-plan\/authorize\/[A-Za-z0-9_-]{43}$/.test(destination.pathname) &&
    !destination.search && !destination.hash && !destination.username && !destination.password;
}

function webUiTarget(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw webUiError('invalid_gateway_url', 'Invalid WebUI Gateway URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw webUiError('invalid_gateway_url', 'WebUI requires an HTTP(S) URL without credentials');
  }
  url.search = '';
  url.hash = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function webUiError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code });
}

async function checkHealth(target, fetcher) {
  const url = new URL('health', target);
  try {
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error('HTTP '+response.status);
    const state = await response.json();
    if (state?.ok !== true || !Number.isFinite(state.uptime_seconds) || !state.runtime) {
      throw new Error('Unexpected Gateway health response');
    }
  } catch (cause) {
    throw webUiError('gateway_unavailable', 'Gateway failed its health check at '+url.href, cause);
  }
}

async function loadWindow(window, target) {
  let timer;
  try {
    await Promise.race([
      window.loadURL(target.href),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(webUiError('webui_load_failed', 'Timed out loading '+target.href)), 10000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createWebUiWindow({ BrowserWindow, gatewayUrl, logsDir, logger = console, fetcher = fetch, openExternal }) {
  let window;
  let pending;
  let closed = false;
  async function open(page) {
    let target;
    let candidate;
    try {
      target = webUiTarget(gatewayUrl);
      await checkHealth(target, fetcher);
      if (page === 'settings') target = new URL('config-v2.html', target);
      if (page === 'usage') target = new URL('usage.html#quota', target);
      if (closed) return { ok: false, error: 'webui_closed' };
      if (!window || window.isDestroyed()) {
        candidate = new BrowserWindow({
          title: '月见八千代  月見 るなみ ヤチヨ',
          autoHideMenuBar: true,
          icon: path.join(__dirname,'../../../assets/yachiyo.png'),
          width: 1120,
          height: 780,
          show: true,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
        });
        window = candidate;
        window.removeMenu?.();
        window.on('page-title-updated', event => event.preventDefault());
        window.webContents.on('will-prevent-unload', event => {
          const choice = require('electron').dialog.showMessageBoxSync(candidate, {
            type:'question', message:'设置尚未保存，确定离开吗？', buttons:['继续编辑','放弃修改'], cancelId:0
          });
          if (choice === 1) event.preventDefault();
        });
        window.webContents.setWindowOpenHandler(details => {
          try {
            const destination = new URL(details.url);
            const localLogin = isPlanLogin(destination,target);
            const usage = ['https://chatgpt.com/settings/usage','https://claude.ai/settings/usage'].includes(destination.href);
            if ((localLogin || usage) && openExternal) {
              void openExternal(destination.href).catch(error => logger.error?.('[desktop-live2d] ChatGPT browser launch failed',error.code ?? 'launch_failed'));
            } else if (destination.origin === target.origin && !localLogin) {
              void candidate.loadURL(destination.href).catch(error => logger.error?.('[desktop-live2d] WebUI navigation failed', error));
            }
          } catch { /* Ignore invalid popup targets. */ }
          return { action: 'deny' };
        });
        const constrain = (event, destination) => {
          try {
            if (new URL(destination).origin === target.origin) return;
          } catch { /* Block invalid destinations. */ }
          event.preventDefault();
        };
        window.webContents.on('will-navigate', constrain);
        window.webContents.on('will-redirect', constrain);
        window.once('closed', () => { if (window === candidate) window = null; });
        await loadWindow(candidate, target);
      } else if (page && !(page === 'settings' && window.webContents.getURL().split('#')[0] === target.href)) {
        await loadWindow(window, target);
      }
      if (closed) return { ok: false, error: 'webui_closed' };
      if (!window || window.isDestroyed()) throw webUiError('webui_load_failed', 'WebUI window closed while loading');
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return { ok: true };
    } catch (error) {
      if (candidate && !candidate.isDestroyed()) candidate.destroy();
      if (closed) return { ok: false, error: 'webui_closed' };
      const code = ['invalid_gateway_url', 'gateway_unavailable'].includes(error.code) ? error.code : 'webui_load_failed';
      const detail = inspect(error, { depth: 4, colors: false });
      logger.error?.('[desktop-live2d] failed to open WebUI', { code, url: target?.href, error: detail });
      if (logsDir) {
        await fs.appendFile(path.join(logsDir, 'desktop-webui.log'),
          '['+new Date().toISOString()+'] '+code+'\n'+detail+'\n','utf8')
          .catch(writeError => logger.error?.('[desktop-live2d] failed to write WebUI error log', writeError));
      }
      return { ok: false, error: code, detail };
    }
  }
  return {
    open(page) {
      if (closed) return Promise.resolve({ ok: false, error: 'webui_closed' });
      if (pending && page) return pending.then(() => this.open(page));
      if (!pending) pending = open(page).finally(() => { pending = null; });
      return pending;
    },
    close() {
      closed = true;
      if (window && !window.isDestroyed()) window.destroy();
    }
  };
}

function createWebUiHandler(chatContents, chatUrl, webUi) {
  return event => event.sender === chatContents && event.senderFrame?.url === chatUrl && !event.senderFrame.parent
    ? webUi.open()
    : { ok: false, error: 'webui_forbidden' };
}

module.exports = { CHANNEL, createWebUiWindow, createWebUiHandler, webUiTarget, isPlanLogin };
