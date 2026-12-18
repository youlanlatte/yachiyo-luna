const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWebUiWindow, createWebUiHandler, webUiTarget } = require('../../apps/desktop-live2d/main/webUiWindow');

function fixture({ status = 200, loadError } = {}) {
  const windows = [], errors = [], requests = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = callback => { this.popup = callback; };
      windows.push(this);
    }
    async loadURL(url) { this.url = url; if (loadError) throw loadError; }
    isDestroyed() { return this.destroyed === true; }
    isMinimized() { return this.minimized === true; }
    restore() { this.minimized = false; }
    show() { this.shown = true; }
    focus() { this.focused = true; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const controller = createWebUiWindow({ BrowserWindow: Window, gatewayUrl: 'http://localhost:5555',
    logger: { error: (...args) => errors.push(args) },
    fetcher: async (url, options) => {
      requests.push([url.href, options.redirect]);
      return { ok: status === 200, status, json: async () => ({ ok: true, uptime_seconds: 3, runtime: {} }) };
    }
  });
  return { controller, windows, errors, requests };
}

test('only the chat top frame can open the existing WebUI', async () => {
  const { controller, windows } = fixture();
  const contents = {};
  const chatUrl = 'file:///app/chat.html';
  const handler = createWebUiHandler(contents, chatUrl, controller);
  assert.deepEqual(handler({ sender: {}, senderFrame: { url: chatUrl } }), { ok: false, error: 'webui_forbidden' });
  assert.deepEqual(handler({ sender: contents, senderFrame: { url: 'file:///app/another.html' } }), { ok: false, error: 'webui_forbidden' });
  assert.deepEqual(handler({ sender: contents, senderFrame: { url: chatUrl, parent: {} } }), { ok: false, error: 'webui_forbidden' });
  assert.deepEqual(await handler({ sender: contents, senderFrame: { url: chatUrl } }), { ok: true });
  assert.equal(windows.length, 1);
});

test('concurrent and repeated requests load a single sandboxed existing WebUI window', async () => {
  const { controller, windows, requests } = fixture();
  const one = controller.open(), two = controller.open();
  assert.equal(one, two);
  assert.deepEqual(await one, { ok: true });
  assert.deepEqual(requests, [['http://localhost:5555/health', 'error']]);
  windows[0].minimized = true;
  assert.deepEqual(await controller.open(), { ok: true });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].url, 'http://localhost:5555/');
  assert.equal(windows[0].minimized, false);
  assert.ok(windows[0].shown && windows[0].focused);
  assert.deepEqual(windows[0].options.webPreferences, { contextIsolation: true, nodeIntegration: false, sandbox: true });
  let rejected = false;
  windows[0].webContents.emit('will-navigate', { preventDefault: () => { rejected = true; } }, 'https://other.invalid/');
  assert.equal(rejected, true);
  assert.deepEqual(windows[0].popup({url:'https://other.invalid/'}), { action: 'deny' });
  assert.deepEqual(windows[0].popup({url:'http://localhost:5555/onboarding.html'}), { action: 'deny' });
  assert.equal(windows[0].url,'http://localhost:5555/onboarding.html');
  controller.close();
  assert.equal(windows[0].destroyed, true);
});

test('failed Gateway health and navigation return safe status plus full main errors', async () => {
  const down = fixture({ status: 503 });
  const unreachable=await down.controller.open();
  assert.equal(unreachable.ok,false);
  assert.equal(unreachable.error,'gateway_unavailable');
  assert.match(unreachable.detail,/HTTP 503/);
  assert.equal(down.windows.length, 0);
  assert.match(down.errors[0][1].error, /HTTP 503/);

  const failedPage = fixture({ loadError: new Error('ERR_CONNECTION_REFUSED') });
  const unloaded=await failedPage.controller.open();
  assert.equal(unloaded.ok,false);
  assert.equal(unloaded.error,'webui_load_failed');
  assert.match(unloaded.detail,/ERR_CONNECTION_REFUSED/);
  assert.ok(failedPage.windows[0].destroyed);
  assert.match(failedPage.errors[0][1].error, /ERR_CONNECTION_REFUSED/);
  assert.throws(() => webUiTarget('file:///'), { code: 'invalid_gateway_url' });
  assert.throws(() => webUiTarget('https://fixture:key@localhost'), { code: 'invalid_gateway_url' });
  assert.equal(webUiTarget('https://localhost/work?secret=value#anchor').href, 'https://localhost/work/');
});
