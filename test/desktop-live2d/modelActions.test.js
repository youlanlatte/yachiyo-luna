const test = require('node:test');
const assert = require('node:assert/strict');
const { createModelActions } = require('../../apps/desktop-live2d/renderer/modelActions');
const { createLive2dActionMutex } = require('../../apps/desktop-live2d/renderer/live2dActionMutex');
const { allowed, defaults, explicitRequest } = require('../../apps/desktop-live2d/shared/modelControl');

function fixture() {
  let tick = 100;
  let busy = false;
  const calls = [];
  const expressions = { definitions: [{ Name: 'smile' }], expressions: [{}],
    defaultExpression: {}, loadExpression: async () => true };
  const manager = { state: {}, expressionManager: expressions, loadMotion: async () => true,
    definitions: { Idle: [{ File: 'idle.motion3.json' }], Hello: [{ File: 'motions/wave.motion3.json' }] } };
  const model = { internalModel: { motionManager: manager },
    async motion(group, index, priority) { Object.assign(manager.state, { currentGroup: group, currentIndex: index, currentPriority: priority });
      calls.push(['motion', group, priority]); return true; },
    async expression(name) { expressions.currentExpression = expressions.expressions[0]; calls.push(['set', name]); return true; } };
  const actions = createModelActions({ getModel: () => model, getName: () => 'Test', mutex: createLive2dActionMutex(),
    blocked: () => busy, setFace() {}, reset() { calls.push(['reset']); return { ok: true }; }, clock: () => tick });
  const list = () => actions.invoke({ method: 'live2d_list_actions' });
  const invoke = (method, params, requestId = 'call') => actions.invoke({ method, requestId, expiresAt: tick + 200,
    params: { explicit: false, cooldownMs: 1000, expires: tick + 200, ...params } });
  return { list, invoke, actions, manager, calls, advance: n => { tick += n; }, interact: () => { busy = true; } };
}

test('loaded definitions, optional group, unknown/ambiguous names and expression reset', async () => {
  const f = fixture();
  const catalog = await f.list();
  assert.deepEqual(catalog.groups, ['Idle','Hello']);
  assert.deepEqual(catalog.expressions, ['smile']);
  const { revision } = catalog;
  assert.equal((await f.invoke('live2d_set_expression', { revision, expression: 'other' })).reason,'unknown_expression');
  assert.equal((await f.invoke('live2d_play_motion', { revision, motion: '../wave' })).reason,'unknown_motion');
  f.manager.definitions.Other = [{ Name: 'wave', File: 'other.motion3.json' }];
  assert.equal((await f.invoke('live2d_play_motion', { revision, motion: 'wave' })).reason,'ambiguous_motion');
  const result = await f.invoke('live2d_play_motion', { revision, motion: 'wave', group: 'Hello' });
  assert.equal(result.state.motionGroup, 'Hello');
  assert.equal((await f.invoke('live2d_set_expression', { revision, expression: 'smile' })).state.expression,'smile');
  assert.equal((await f.invoke('live2d_reset_expression', { revision })).reason,'cooldown');
  f.advance(1001);
  const reset = await f.invoke('live2d_reset_expression', { revision });
  assert.equal(reset.state.expression, null);
  assert.equal(reset.state.motionGroup, 'Hello');
});

test('concurrent requests and interrupted asset loads never start late actions', async t => {
  for (const cause of ['cancel', 'expired', 'replace', 'drag', 'asr', 'approval']) await t.test(cause, async () => {
    const f = fixture();
    const { revision } = await f.list();
    let resume, started;
    const loading = new Promise(resolve => { started = resolve; });
    f.manager.loadMotion = () => { started(); return new Promise(resolve => { resume = resolve; }); };
    const params = { revision, motion: 'wave' };
    const task = f.invoke('live2d_play_motion', params);
    await loading;
    assert.equal((await f.invoke('live2d_play_motion',params,'other')).reason, 'busy');
    if (cause === 'cancel') f.actions.cancel('call');
    if (cause === 'replace') f.actions.changed();
    if (cause === 'expired') f.advance(201);
    if (cause === 'drag') f.interact();
    if (cause === 'asr') f.actions.setPriority({ recording: true });
    if (cause === 'approval') f.actions.setPriority({ criticalUntil: 900 });
    resume(true);
    assert.equal((await task).reason, 'interrupted');
    assert.deepEqual(f.calls, []);
  });
});

test('explicit motion can displace an autonomous motion but cannot displace direct interaction', async () => {
  const f = fixture();
  const { revision } = await f.list();
  assert.equal((await f.invoke('live2d_play_motion',{ revision, motion: 'wave' })).ok,true);
  assert.equal((await f.invoke('live2d_play_motion',{ revision, motion: 'idle' })).reason,'busy');
  assert.equal((await f.invoke('live2d_play_motion',{ revision, motion: 'idle', explicit: true })).state.priority,3);
  f.actions.releaseMotion();
  assert.equal((await f.invoke('live2d_play_motion',{ revision, motion: 'wave', explicit: true })).reason,'busy');
});

test('config permissions distinguish requested actions from optional conversation reactions', () => {
  assert.equal(allowed('live2d_list_actions',defaults,true),false);
  const cfg = { ...defaults, enabled: true, expression: false };
  assert.equal(explicitRequest('今天好累。'),false);
  assert.equal(explicitRequest('给我打个招呼。'),true);
  assert.equal(explicitRequest('换个表情'),true);
  assert.equal(explicitRequest('不要换个表情'),false);
  assert.equal(allowed('live2d_play_motion',cfg,false),false);
  assert.equal(allowed('live2d_set_expression',cfg,true),false);
  assert.equal(allowed('live2d_play_motion',{ ...cfg, autonomous: true },false),true);
});
