const sources = ['open_yachiyo', 'codex', 'claude_code', 'gemini_cli'];
const states = ['idle', 'thinking', 'generating', 'tool_running', 'awaiting_approval', 'completed',
  'cancelled', 'error', 'rate_limited', 'unknown', 'disconnected', 'listening', 'transcribing'];
const priority = { awaiting_approval: 5, rate_limited: 4, error: 4, generating: 3, tool_running: 3, thinking: 2,
  completed: 1, cancelled: 1, idle: 0, unknown: 0, disconnected: 0 };
const messages = {
  awaiting_approval: '等待授权，请回到原应用处理。',
  completed: '本轮任务已结束。',
  error: '本轮任务遇到错误。',
  rate_limited: '请求触发限流，请稍后再试。'
};

function activityConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const map = {};
  for (const state of states) {
    const value = input.map?.[state];
    if (value && typeof value === 'object') {
      map[state] = {
        motion: typeof value.motion === 'string' ? value.motion.slice(0, 128) : null,
        expression: typeof value.expression === 'string' ? value.expression.slice(0, 128) : null
      };
    }
  }
  return {
    enabled: input.enabled === true,
    sources: Array.isArray(input.sources) ? sources.filter(source => input.sources.includes(source)) : ['open_yachiyo'],
    sessionId: typeof input.sessionId === 'string' ? input.sessionId.slice(0, 160) : null,
    muted: input.muted === true,
    doNotDisturb: input.doNotDisturb === true,
    cooldownMs: Number.isFinite(input.cooldownMs) ? Math.max(2000, Math.min(300000, input.cooldownMs)) : 15000,
    map
  };
}

function createActivityReactions({ config: raw, assets = {}, apply, bubble, clock = Date.now }) {
  const config = activityConfig(raw);
  const motions = assets.Motions ?? {};
  const expressions = new Set((assets.Expressions ?? []).map(expression => expression.Name));
  const defaults = { idle: { motion: 'Idle' }, cancelled: { motion: 'Idle' }, thinking: { expression: 'Thinking' },
    generating: { motion: 'Work' }, tool_running: { motion: 'Work' }, completed: { motion: 'Complete' } };
  let running = false;
  let voice = null;
  let lastActionAt = -Infinity;
  let lastBubbleAt = -Infinity;
  let lastAction = '';
  let lastNotice = '';
  function mapping(state) {
    const entry = config.map[state] ?? defaults[state];
    return {
      motion: Object.hasOwn(motions, entry?.motion) && motions[entry.motion]?.length ? entry.motion : null,
      expression: expressions.has(entry?.expression) ? entry.expression : null
    };
  }
  async function update(snapshot, disconnected = false, bubbleOnly = false) {
    if (!config.enabled || config.doNotDisturb || voice || running || !Array.isArray(snapshot?.transitions)) return;
    const candidates = snapshot.transitions.filter(row => config.sources.includes(row?.source) &&
      (!config.sessionId || row.sessionId === config.sessionId) &&
      (row.confidence === 'confirmed' || disconnected || (row.source === 'open_yachiyo' && row.state === 'unknown')) &&
      Object.hasOwn(priority, row.state) && (!disconnected || row.state === 'disconnected'));
    const isActive = row => row?.confidence === 'confirmed' && ['thinking', 'generating', 'tool_running', 'awaiting_approval'].includes(row.state);
    const focus = (Array.isArray(snapshot.sessions) ? snapshot.sessions : []).filter(row => isActive(row) &&
      config.sources.includes(row.source) && (!config.sessionId || config.sessionId === row.sessionId));
    const row = candidates.sort((a, b) => priority[b.state] - priority[a.state] || b.timestamp - a.timestamp)[0];
    if (!row || focus.some(item => item.sessionId !== row.sessionId && priority[item.state] > priority[row.state])) return;
    const now = clock();
    if (!Number.isFinite(row.timestamp) || now - row.timestamp > 10000 || row.timestamp > now + 30000) return;
    const action = mapping(row.state);
    const neutral = ['idle', 'cancelled', 'unknown', 'disconnected'].includes(row.state);
    if (neutral && !action.expression) action.clearExpression = true;
    const actionKey = JSON.stringify(action);
    const noticeKey = JSON.stringify([row.source, row.sessionId, row.turnId, row.state]);
    const reserved = !bubbleOnly && Boolean(action.motion || action.expression || action.clearExpression) && actionKey !== lastAction &&
      (neutral || now - lastActionAt >= Math.min(config.cooldownMs, 2500));
    const text = !config.muted && now - lastBubbleAt >= config.cooldownMs && noticeKey !== lastNotice
      ? Object.hasOwn(messages, row.state) && messages[row.state] : null;
    if (!reserved && !text) return;
    running = true;
    try {
      const result = await apply(reserved ? action : {});
      if (result?.ok !== true) return;
      if (reserved && result.acted) { lastActionAt = now; lastAction = actionKey; }
      if (text && bubble(text) !== false) { lastBubbleAt = now; lastNotice = noticeKey; }
    } catch { /* Reactions are best effort. */ }
    finally { running = false; }
  }
  function disconnect() {
    const source = config.sources[0];
    if (source) void update({ transitions: [{ source, sessionId: config.sessionId, state: 'disconnected',
      confidence: 'unknown', timestamp: clock() }] }, true);
  }
  function voiceState(state) {
    const previous = voice;
    voice = state;
    if (!config.enabled || config.doNotDisturb || state === previous) return;
    const action = state ? mapping(state) : { clearExpression:true };
    void Promise.resolve().then(() => apply(action)).catch(() => {});
  }
  return { update, disconnect, voiceState };
}

module.exports = { activityConfig, createActivityReactions };

