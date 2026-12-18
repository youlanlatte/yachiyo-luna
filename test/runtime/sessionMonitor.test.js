const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { RuntimeEventBus } = require('../../apps/runtime/bus/eventBus');
const { SessionMonitor, recentActivityAdapter, TOPIC } = require('../../apps/runtime/activity/sessionMonitor');

function setup(t, adapters = []) {
  let now = 1000;
  const bus = new RuntimeEventBus();
  const monitor = new SessionMonitor({ bus, adapters, clock: () => now, activeTimeout: 100, debounce: 1 });
  t.after(() => monitor.close());
  return { bus, monitor, advance: amount => { now += amount; }, emit(event, seq, opts = {}) {
    bus.publish('runtime.event', { event, seq, trace_id: 'turn-a', session_id: 'main', activity_at: now, ...opts });
  } };
}

test('Runtime transitions isolate concurrent main/subagent sessions, stale turns and sensitive payloads', t => {
  const { monitor, emit, advance } = setup(t);
  emit('plan', 1, { payload: { input: 'secret-prompt' } });
  emit('plan', 1, { session_id: 'child', parent_session_id: 'main', trace_id: 'turn-child' });
  emit('activity.phase', 2, { payload: { state: 'thinking', model: 'model-a' } });
  advance(10);
  emit('llm.stream.delta', 3, { payload: { text: 'secret-text' } });
  emit('tool.call', 4, { payload: { call_id: 'tool-a', args: 'secret-args' } });
  emit('tool.call', 5, { payload: { call_id: 'tool-b' } });
  emit('tool.result', 6, { payload: { call_id: 'tool-a' } });
  assert.equal(monitor.snapshot().sessions.find(row => row.sessionId === 'main').state, 'tool_running');
  emit('tool.result', 7, { payload: { call_id: 'tool-b', approval_required: true } });
  emit('llm.stream.delta', 3);
  emit('tool.call', 7);
  assert.equal(monitor.snapshot().sessions.find(row => row.sessionId === 'main').state, 'awaiting_approval');
  advance(10);
  emit('done', 8);
  let snapshot = monitor.snapshot();
  assert.equal(snapshot.activeCount, 1);
  assert.equal(snapshot.sessions[0].durationMs, 20);
  assert.equal(snapshot.sessions[0].model, 'model-a');
  assert.equal(snapshot.sessions[1].parentSessionId, 'main');
  assert.doesNotMatch(JSON.stringify(snapshot), /secret/);
  emit('plan', 1, { trace_id: 'turn-b' });
  emit('done', 9);
  assert.equal(monitor.snapshot().sessions.find(row => row.sessionId === 'main').turnId, 'turn-b');
  assert.equal(monitor.snapshot().activeCount, 2);
});

test('phase errors can follow a thinking phase without another public runtime event', t => {
  const { bus, monitor, emit } = setup(t);
  emit('plan', 1, { activity_seq: 1 });
  for (const [state, sequence] of [['thinking', 2], ['rate_limited', 3]]) {
    bus.publish('activity.runtime.phase', { trace_id: 'turn-a', session_id: 'main', seq: 1,
      activity_seq: sequence, event: 'activity.phase', payload: { state, model: 'fixture' } });
  }
  assert.equal(monitor.snapshot().sessions[0].state, 'rate_limited');
});

test('external adapters use recent unknown evidence and recover from index failure', t => {
  let failed = false;
  const sources = ['codex', 'claude_code', 'gemini_cli'];
  const adapters = sources.map(source => recentActivityAdapter(source, () => {
    if (failed && source === 'codex') throw new Error('failure');
    return [{ session_id: 'same', timestamp: 900, model: 'fixture', output: 'private' }];
  }));
  const { monitor } = setup(t, adapters);
  monitor.refreshExternal();
  const initial = monitor.snapshot();
  assert.equal(initial.sessions.length, 3);
  assert.equal(initial.activeCount, 0);
  assert.ok(initial.sessions.every(row => row.state === 'unknown' && row.confidence === 'unknown' && row.durationMs === null));
  assert.doesNotMatch(JSON.stringify(initial), /private/);
  failed = true;
  monitor.refreshExternal();
  assert.equal(monitor.snapshot().sources.find(row => row.source === 'codex').status, 'disconnected');
  failed = false;
  monitor.refreshExternal();
  assert.equal(monitor.snapshot().sources.find(row => row.source === 'codex').status, 'recent_only');
});

test('pushes coalesced snapshots, expires active sessions to unknown, and accepts a later confirmed event', async t => {
  const { monitor, bus, emit, advance } = setup(t);
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  let push = once(bus.emitter, TOPIC);
  emit('plan', 1);
  emit('llm.stream.delta', 2);
  const [initial] = await push;
  assert.deepEqual(initial.transitions.map(row => row.state), ['generating']);
  advance(101);
  push = once(bus.emitter, TOPIC);
  monitor.expire();
  const [expired] = await push;
  assert.equal(expired.sessions[0].state, 'unknown');
  assert.equal(expired.activeCount, 0);
  emit('activity.phase', 3, { payload: { state: 'cancelled' } });
  assert.equal(monitor.snapshot().sessions[0].state, 'cancelled');
  advance(10000);
  monitor.expire();
  assert.equal(monitor.snapshot().sessions[0].state, 'idle');
});
