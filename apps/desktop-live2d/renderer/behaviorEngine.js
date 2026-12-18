(function expose(root) {
  const ranks = { explicit: 5, runtime: 4, llm: 3, idle: 2 };
  const runtimeMoods = { thinking:'thinking', generating:'focused', tool_running:'focused',
    awaiting_approval:'concerned', completed:'happy', error:'concerned', rate_limited:'concerned' };

  function createEmotionState({ clock = Date.now, release }) {
    let state = null;
    let timer;
    function reset() {
      clearTimeout(timer);
      const previous = state;
      state = null;
      if (previous) release(previous.id);
    }
    function current() {
      if (state?.expiresAt <= clock()) reset();
      return state;
    }
    function set(next) {
      if (current()?.priority > next.priority) return false;
      reset();
      state = { ...next, triggeredAt: clock() };
      timer = setTimeout(reset, Math.max(0, state.expiresAt - clock()));
      return true;
    }
    return { current, set, reset };
  }

  function createIdleScheduler({ tick, schedule = setInterval, clear = clearInterval }) {
    let timer;
    return { start() { if (timer == null) timer = schedule(tick, 1000); },
      stop() { if (timer != null) clear(timer); timer = null; } };
  }

  function createBehaviorEngine({ actions, clock = Date.now, visible = () => true, schedule, clear }) {
    const history = [];
    const counts = {};
    const catalog = () => actions.invoke({ method:'live2d_list_actions' });
    const emotion = createEmotionState({ clock, release: actions.releaseLease });
    let config = {};
    let session;
    let generation = 0;
    let lastInteraction = clock();
    let lastIdle = -Infinity;
    let lastIdleMotion;
    let lastRuntime;
    let activeRuntime = false;
    let recording = false;
    let inFlight;
    let lastAppliedAt = -Infinity;

    function remember(entry, result) {
      const key = result.reason || 'applied';
      counts[key] = (counts[key] ?? 0) + 1;
      history.push({ ...entry, at:clock(), ok:result.ok, reason:result.reason ?? null });
      if (history.length > 48) history.shift();
      return result;
    }

    function reset() {
      generation++;
      if (inFlight) actions.cancel(inFlight.id);
      inFlight = null;
      emotion.reset();
    }

    function focus(next) {
      if (session === next) return;
      session = next;
      lastRuntime = null;
      activeRuntime = false;
      lastAppliedAt = -Infinity;
      reset();
      lastInteraction = clock();
    }

    function interaction() {
      lastInteraction = clock();
      reset();
    }

    async function propose(mood, source, { duration = 4000, id = root.crypto.randomUUID(), revision, expiresAt = clock()+3000 } = {}) {
      const priority = ranks[source];
      const entry = { source, mood, motion:null, expression:null };
      const reject = reason => remember(entry, { ok:false, reason });
      if (!config.enabled || (source !== 'idle' && !config.emotion)) return reject('disabled');
      if (!visible()) return reject('avatar_hidden');
      if (recording) return reject('asr_active');
      if (emotion.current()?.priority > priority || inFlight?.priority >= priority) return reject('priority');
      if (inFlight) {
        const previous = inFlight;
        reset();
        const expected = generation;
        let timeout;
        try {
          await Promise.race([previous.done, new Promise(resolve => {
            timeout = setTimeout(resolve, Math.max(0,expiresAt - clock()));
          })]);
        } finally { clearTimeout(timeout); }
        if (generation !== expected || clock() >= expiresAt) return reject('interrupted');
        return propose(mood,source,{ duration,id,revision,expiresAt });
      }
      const started = clock();
      if (source !== 'explicit' && (started - lastAppliedAt < 1000 || emotion.current()?.mood === mood)) return reject('duplicate');
      const serial = generation;
      const currentConfig = config;
      let complete;
      const done = new Promise(resolve => { complete = resolve; });
      inFlight = { id, source, priority, done };
      const valid = () => serial === generation && inFlight?.id === id && currentConfig === config && clock() < expiresAt;
      try {
        const assets = await catalog();
        if (!valid()) return reject('interrupted');
        if (!assets.ok) return reject('model_unavailable');
        if (revision && assets.revision !== revision) return reject('model_changed');
        const mapping = Object.hasOwn(config.models,assets.model) ? config.models[assets.model] : null;
        const options = (mapping?.[mood] || []).map(row => {
          const motions = config.motions ? assets.motions.filter(item => item.name === row.motion && (!row.group || row.group === item.group)) : [];
          return { target:motions.length === 1 ? motions[0] : null,
            expression:config.expressions && assets.expressions.includes(row.expression) ? row.expression : null };
        }).filter(row => row.target || row.expression);
        const selection = source === 'idle' ? options.find(row => row.target && row.target.name !== lastIdleMotion) ?? options[0] : options[0];
        if (!selection) return reject('no_resource');
        const next = { id, mood, source, priority, session, model:assets.model, expiresAt:started+duration,
          motion:null, expression:null };
        const previous = emotion.current();
        if (!selection.target && previous?.motion) {
          actions.transferMotion(previous.id,id);
          next.motion = previous.motion;
        }
        if (!emotion.set(next)) return reject('priority');
        const common = { revision:assets.revision, expires:expiresAt, explicit:source === 'explicit', priority, lease:id };
        const invoke = (method, params) => actions.invoke({ method, params:{ ...common,...params }, requestId:id, expiresAt });
        let blocked;
        if (selection.target) {
          const { name, group } = selection.target;
          const result = await invoke('live2d_play_motion', { motion:name, group,
            cooldownMs:source === 'idle' ? Math.max(config.motionCooldownMs,config.idleCooldownMs) : config.motionCooldownMs });
          if (!valid()) return reject('interrupted');
          if (result.ok) { entry.motion = name; if (source === 'idle') lastIdleMotion = name; }
          else blocked = result.reason;
        }
        if (selection.expression && emotion.current()?.id === id) {
          const result = await invoke('live2d_set_expression', { expression:selection.expression, cooldownMs:config.expressionCooldownMs });
          if (!valid()) return reject('interrupted');
          if (result.ok) entry.expression = selection.expression;
          else blocked = result.reason;
        }
        if (!entry.motion && !entry.expression) { emotion.reset(); return reject(blocked || 'no_resource'); }
        const state = emotion.current();
        if (state?.id === id) Object.assign(state, { motion:entry.motion || state.motion, expression:entry.expression });
        lastAppliedAt = clock();
        return remember(entry, { ok:true, motion:entry.motion, expression:entry.expression });
      } catch {
        if (emotion.current()?.id === id) emotion.reset();
        return reject('controller_error');
      } finally {
        if (!valid() && emotion.current()?.id === id) emotion.reset();
        if (inFlight?.id === id) inFlight = null;
        complete();
      }
    }

    const scheduler = createIdleScheduler({ schedule, clear, tick() {
      const now = clock();
      if (config.enabled && config.idle && !activeRuntime && !recording && visible() && !inFlight && !emotion.current() &&
          now - Math.max(lastInteraction,lastIdle) >= config.idleIntervalMs) {
        lastIdle = now;
        void propose('idle','idle',{ duration:10000 }).catch(() => {});
      }
    }});

    return {
      configure(next) {
        if (JSON.stringify(next) === JSON.stringify(config)) return;
        reset();
        config = next;
        lastRuntime = null;
        lastIdle = clock();
        if (config.enabled && config.idle) scheduler.start();
        else scheduler.stop();
      },
      focus, interaction, propose, reset,
      modelChanged() { interaction(); lastIdleMotion = null; lastRuntime = null; lastAppliedAt = -Infinity; },
      setRecording(value) {
        if (value && !recording) interaction();
        recording = value;
      },
      cancel(id) { if (inFlight?.id === id || emotion.current()?.id === id) reset(); },
      runtime(row) {
        activeRuntime = ['thinking','generating','tool_running','awaiting_approval'].includes(row?.state);
        if (!row || ['cancelled','idle','disconnected','unknown'].includes(row.state)) {
          if (inFlight?.source === 'runtime' || emotion.current()?.source === 'runtime' || row?.state === 'cancelled') reset();
          lastRuntime = null;
          return;
        }
        const key = JSON.stringify([row.turnId,row.state]);
        if (key === lastRuntime) return;
        lastRuntime = key;
        const mood = runtimeMoods[row.state];
        if (mood && config.enabled && config.emotion) void propose(mood,'runtime').catch(() => {});
      },
      snapshot() { return { ok:true, state:emotion.current(), history:history.slice(), counts:{ ...counts } }; },
      clearHistory() { history.length = 0; for (const key of Object.keys(counts)) delete counts[key]; },
      dispose() { scheduler.stop(); reset(); }
    };
  }

  const api = { createEmotionState, createIdleScheduler, createBehaviorEngine };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Live2dBehavior = api;
})(globalThis);
