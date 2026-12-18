const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmotionState, createIdleScheduler, createBehaviorEngine } = require('../../apps/desktop-live2d/renderer/behaviorEngine');
const { defaults, valid, moodEnabled } = require('../../apps/desktop-live2d/shared/behaviorConfig');

test('state rejects lower priorities and releases the right lease on expiry and reset', () => {
  let now = 0;
  const releases = [];
  const state = createEmotionState({ clock:() => now, release:id => releases.push(id) });
  assert.equal(state.set({ id:'first',priority:4,expiresAt:500 }),true);
  assert.equal(state.set({ id:'lower',priority:3,expiresAt:500 }),false);
  assert.equal(state.set({ id:'higher',priority:5,expiresAt:500 }),true);
  now = 501;
  assert.equal(state.current(),null);
  state.reset();
  assert.deepEqual(releases,['first','higher']);
});

test('IdleScheduler owns one interval and releases it on stop', () => {
  let starts = 0, stops = 0;
  const scheduler = createIdleScheduler({ tick(){}, schedule(){ starts++; return 1; }, clear(){ stops++; } });
  scheduler.start(); scheduler.start(); scheduler.stop(); scheduler.stop();
  assert.deepEqual([starts,stops],[1,1]);
  scheduler.start(); scheduler.stop();
  assert.deepEqual([starts,stops],[2,2]);
});

function fixture() {
  let now = 0, tick, revision = 'one', delay, visible = true;
  const calls = [];
  const actions = {
    releaseLease(id) { calls.push(['release',id]); },
    transferMotion(from,to) { calls.push(['transfer',from,to]); },
    cancel(id) { calls.push(['cancel',id]); },
    async invoke({ method,params }) {
      if (method === 'live2d_list_actions') return { ok:true, model:'avatar', revision,
        motions:[{ name:'wave',group:'g' },{ name:'dance',group:'g' }], expressions:['smile','eyes'] };
      calls.push([method,params.motion ?? params.expression]);
      if (delay) await delay;
      return { ok:true };
    }
  };
  const engine = createBehaviorEngine({ actions, clock:() => now, schedule:fn => { tick = fn; return 1; },
    clear:() => { tick = null; }, visible:() => visible });
  const config = { ...defaults, enabled:true, emotion:true, llmMood:true, motions:true,expressions:true, idle:true,
    models:{ avatar:{ happy:[{ motion:'wave',group:'g',expression:'smile' }],
      thinking:[{ motion:'missing', expression:'eyes' }], idle:[{ motion:'wave' },{ motion:'dance' }] } } };
  engine.configure(config);
  engine.focus('first');
  return { engine, config, now:ms=> {now=ms;}, tick:()=>tick?.(), calls, change:() => { revision = 'two';engine.modelChanged(); },
    delay:promise=> {delay=promise;}, hide:()=>{visible=false;} };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('mood validates the model revision, downgrades missing resources and separates sessions', async t => {
  const f = fixture();
  t.after(() => f.engine.dispose());
  const { engine } = f;
  assert.equal((await engine.propose('happy','llm',{ revision:'wrong' })).reason,'model_changed');
  assert.equal((await engine.propose('surprised','llm')).reason,'no_resource');
  assert.equal((await engine.propose('happy','llm')).ok,true);
  assert.equal(engine.snapshot().state.session,'first');
  assert.equal((await engine.propose('happy','llm')).reason,'duplicate');
  f.now(2000);
  engine.runtime({ state:'thinking',turnId:'a' });
  await flush();
  assert.equal(engine.snapshot().state.expression,'eyes');
  assert.equal(engine.snapshot().state.motion,'wave');
  assert.equal((await engine.propose('happy','llm')).reason,'priority');
  engine.focus('second');
  assert.equal(engine.snapshot().state,null);
  f.change();
  assert.equal((await engine.propose('happy','llm',{ revision:'one' })).reason,'model_changed');
  engine.clearHistory();
  assert.deepEqual(engine.snapshot().history,[]);
});

test('concurrent intents and pending actions are cancelled on user, session, config or model changes', async t => {
  for (const cancel of ['interaction','focus','configure','model','timeout']) await t.test(cancel,async t => {
    const f = fixture();
    t.after(() => f.engine.dispose());
    let resume;
    f.delay(new Promise(resolve => { resume = resolve; }));
    const task = f.engine.propose('happy','llm',{ id:'pending',expiresAt:100 });
    await flush();
    assert.equal((await f.engine.propose('happy','llm')).reason,'priority');
    if (cancel === 'model') f.change();
    else if (cancel === 'timeout') f.now(200);
    else if (cancel === 'configure') f.engine.configure(defaults);
    else f.engine[cancel]('other');
    resume();
    assert.equal((await task).reason,'interrupted');
    assert.ok(!f.calls.some(([name])=>name==='live2d_set_expression'));
  });
});

test('higher priority intent can supersede a lower priority asset load', async t => {
  const f = fixture();
  t.after(() => f.engine.dispose());
  let resume;
  f.delay(new Promise(resolve => { resume = resolve; }));
  const low = f.engine.propose('happy','llm',{ id:'lower' });
  await flush();
  const high = f.engine.propose('thinking','explicit',{ id:'higher' });
  resume();
  assert.equal((await low).reason,'interrupted');
  assert.equal((await high).ok,true);
  assert.equal(f.engine.snapshot().state.id,'higher');
});

test('idle waits, rotates motions, observes runtime/visibility and keeps bounded history', async t => {
  const f = fixture();
  t.after(() => f.engine.dispose());
  f.now(59999); f.tick(); await flush();
  assert.equal(f.engine.snapshot().state,null);
  f.now(60000); f.tick(); await flush();
  assert.equal(f.engine.snapshot().state.motion,'wave');
  f.now(120000); f.tick(); await flush();
  assert.equal(f.engine.snapshot().state.motion,'dance');
  f.engine.reset();
  f.engine.runtime({ state:'tool_running',turnId:'one' });
  f.now(200000); f.tick(); await flush();
  assert.equal(f.engine.snapshot().state,null);
  f.hide();
  f.engine.runtime(null);
  f.tick(); await flush();
  assert.equal(f.engine.snapshot().state,null);
  for(let i=0;i<80;i++) await f.engine.propose('happy','llm');
  assert.equal(f.engine.snapshot().history.length,48);
  f.engine.configure(defaults);
  assert.equal(f.tick(),undefined);
});

test('behavior settings are opt-in and reject paths or invalid timers', () => {
  assert.equal(valid(defaults),true);
  assert.equal(moodEnabled(defaults),false);
  assert.equal(valid({ ...defaults, idleIntervalMs:0 }),false);
  assert.equal(valid({ ...defaults, models:{ avatar:{ happy:[{ motion:'../bad' }] } } }),false);
});
