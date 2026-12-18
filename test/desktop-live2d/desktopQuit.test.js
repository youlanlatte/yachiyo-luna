const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { waitForDesktopTeardown } = require('../../apps/desktop-live2d/main/desktopQuit');

test('normal quit waits for a single teardown and repeated quit requests stay deferred', async () => {
  const app = new EventEmitter();
  let completed = false;
  let exits = 0;
  let release;
  const step = new Promise(resolve => { release = resolve; });
  app.quit = () => {
    let paused = false;
    app.emit('before-quit', { preventDefault: () => { paused = true; } });
    if (!paused) {
      assert.equal(completed, true);
      exits++;
    }
  };
  let calls = 0;
  waitForDesktopTeardown(app, async () => { calls++; await step; completed = true; }, assert.fail);
  app.quit();
  app.quit();
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(exits, 0);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(exits, 1);
});
