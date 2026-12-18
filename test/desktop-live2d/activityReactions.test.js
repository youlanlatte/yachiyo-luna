const test = require('node:test');
const assert = require('node:assert/strict');
const { createActivityReactions } = require('../../apps/desktop-live2d/main/activityReactions');
const { createLive2dActionMutex } = require('../../apps/desktop-live2d/renderer/live2dActionMutex');
const { runActivityReaction, activityBlocked } = require('../../apps/desktop-live2d/renderer/activityGuard');

function fixture(config) {
  let now = 100000;
  const actions = [];
  const bubbles = [];
  const assets = { Motions: { Work: [{}], Idle: [{}] }, Expressions: [{ Name: 'Think' }] };
  const reactions = createActivityReactions({ config, assets, clock: () => now,
    apply: async action => { actions.push(action); return { ok: true, acted: Boolean(action.motion || action.expression) }; },
    bubble: text => bubbles.push(text) });
  return { actions, bubbles, reactions, advance: amount => { now += amount; }, async state(state, overrides) {
    await reactions.update({ transitions: [{ source: 'open_yachiyo', sessionId: 'a', turnId: 'turn', state,
      confidence: 'confirmed', timestamp: now, ...overrides }] });
  } };
}

test('maps supported assets, rejects unsupported names, filters focus and throttles repeated notices', async () => {
  const f = fixture({ enabled: true, sessionId: 'a', cooldownMs: 2000,
    map: { thinking: { motion: 'Missing', expression: 'Think' } } });
  await f.state('generating', { sessionId: 'other' });
  await f.state('thinking');
  assert.deepEqual(f.actions, [{ motion: null, expression: 'Think' }]);
  await f.state('completed');
  assert.equal(f.bubbles.length, 1);
  f.advance(2500);
  await f.state('completed');
  await f.state('completed', { confidence: 'unknown' });
  assert.equal(f.bubbles.length, 1);
  await f.state('awaiting_approval', { turnId: 'new' });
  assert.match(f.bubbles.at(-1), /原应用/);
});

test('historical snapshots, muted, do-not-disturb and disabled linkage do not show notifications', async () => {
  for (const config of [{ enabled: false }, { enabled: true, muted: true }, { enabled: true, doNotDisturb: true }]) {
    const f = fixture(config);
    await f.reactions.update({ sessions: [{ state: 'completed' }], transitions: [] });
    await f.state('completed', { timestamp: 1 });
    await f.state('completed');
    assert.equal(f.bubbles.length, 0);
    assert.equal(f.actions.length, 0);
  }
});

test('desktop config loads activity controls from the existing JSON file', t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { loadDesktopLive2dUiConfig } = require('../../apps/desktop-live2d/main/config');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-config-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'desktop-live2d.json');
  fs.writeFileSync(filename, JSON.stringify({ activity: { enabled: true, sources: ['codex', 'invalid'],
    sessionId: 'focused', cooldownMs: 7000, doNotDisturb: true, map: { idle: { motion: 'Idle' } } } }));
  const config = loadDesktopLive2dUiConfig(filename).activity;
  assert.deepEqual(config, { enabled: true, sources: ['codex'], sessionId: 'focused',
    cooldownMs: 7000, muted: false, doNotDisturb: true, map: { idle: { motion: 'Idle', expression: null } } });
});

test('desktop uses a distinct local activity subscription and ignores mixed traffic', async () => {
  const { EventEmitter } = require('node:events');
  const { GatewayRuntimeClient } = require('../../apps/desktop-live2d/main/gatewayRuntimeClient');
  const sockets = [];
  class Socket extends EventEmitter {
    constructor(url) { super(); this.url = new URL(url); sockets.push(this); }
    close() { this.emit('close'); }
  }
  const received = [];
  let disconnected = 0;
  const client = new GatewayRuntimeClient({ gatewayUrl: 'http://127.0.0.1:8000', activityNotifications: true,
    onNotification: event => received.push(event.data.name), onActivityDisconnect: () => disconnected++, WebSocketImpl: Socket });
  client.startNotificationStream();
  assert.equal(sockets[0].url.searchParams.has('activity'), false);
  assert.equal(sockets[1].url.searchParams.get('activity'), '1');
  const event = name => JSON.stringify({ jsonrpc: '2.0', method: 'runtime.event', params: { name } });
  sockets[1].emit('message', event('voice.job.completed'));
  sockets[0].emit('message', event('activity.snapshot'));
  sockets[0].emit('message', event('voice.job.completed'));
  sockets[1].emit('message', event('activity.snapshot'));
  assert.deepEqual(received, ['voice.job.completed', 'activity.snapshot']);
  sockets[1].close();
  assert.equal(disconnected, 1);
  client.stopNotificationStream();
});

test('renderer skips busy capture, interaction and high priority motion, and rechecks inside mutex', async () => {
  const baseline = { modelLoaded: true, sinceInteraction: 3000 };
  assert.equal(activityBlocked(baseline), false);
  for (const override of [{ captureActive: true }, { dragging: true }, { queueRunning: true },
    { motionPriority: 3 }, { sinceInteraction: 50 }, { modelLoaded: false }]) {
    assert.equal(activityBlocked({ ...baseline, ...override }), true);
  }
  const mutex = createLive2dActionMutex();
  let blocked = false;
  let called = false;
  const task = runActivityReaction({ mutex, blocked: () => blocked, apply: () => { called = true; } });
  blocked = true;
  assert.equal((await task).skipped, true);
  assert.equal(called, false);
});
