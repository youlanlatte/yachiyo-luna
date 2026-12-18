const { createHash } = require('node:crypto');

const TOPIC = 'activity.snapshot';
const SOURCES = ['open_yachiyo', 'codex', 'claude_code', 'gemini_cli'];
const ACTIVE = new Set(['thinking', 'generating', 'tool_running', 'awaiting_approval']);
const TERMINAL = new Set(['completed', 'cancelled', 'error', 'rate_limited']);
const STATES = new Set(['idle', ...ACTIVE, ...TERMINAL, 'unknown', 'disconnected']);
const id = value => typeof value === 'string' && /^[\w./:@+-]{1,160}$/.test(value) ? value : null;
const digest = value => createHash('sha256').update(value).digest('hex');

function normalizeRuntime(event, now) {
  const turnId = id(event?.trace_id);
  const sessionId = id(event?.session_id);
  if (!turnId || !sessionId || !Number.isSafeInteger(event?.seq) || event.seq < 1) return null;
  const seq = event.activity_seq ?? event.seq;
  if (!Number.isSafeInteger(seq) || seq < 1) return null;
  const payload = event.payload;
  const phases = { plan: 'thinking', done: 'completed', 'llm.stream.delta': 'generating', 'tool.call': 'tool_running' };
  const state = event.event === 'tool.progress' || (event.event === 'tool.result' && !payload?.approval_required) ? 'tool_running'
    : event.event === 'tool.result' && payload?.approval_required === true ? 'awaiting_approval'
    : event.event === 'activity.phase' && STATES.has(payload?.state) ? payload.state
    : Object.hasOwn(phases, event.event) ? phases[event.event] : null;
  return state && { source: 'open_yachiyo', sessionId, turnId, parentSessionId: id(event.parent_session_id),
    eventId: turnId + ':' + seq, seq, state, timestamp: event.activity_at ?? now, start: event.event === 'plan',
    model: id(payload?.model), confidence: 'confirmed', toolCall: id(payload?.call_id), kind: event.event };
}

// The external sources expose timestamps, not liveness. This adapter consumes
// only the existing metadata index and never starts an Agent or reads its IPC.
function recentActivityAdapter(source, load) {
  return {
    source,
    read(since) {
      return load(source, since).flatMap(row => {
        const sessionId = id(row.session_id);
        if (!sessionId) return [];
        return [{ source, sessionId, parentSessionId: id(row.parent_session_id), turnId: null,
          eventId: digest(JSON.stringify([source, sessionId, row.timestamp, row.model])),
          state: 'unknown', timestamp: row.timestamp, model: id(row.model), confidence: 'unknown' }];
      });
    }
  };
}

class SessionMonitor {
  constructor({ bus, adapters = [], clock = Date.now, activeTimeout = 180000,
    retention = 86400000, debounce = 180, enabledSources = SOURCES } = {}) {
    this.bus = bus;
    this.adapters = adapters;
    this.clock = clock;
    this.activeTimeout = activeTimeout;
    this.retention = retention;
    this.debounce = debounce;
    this.enabledSources = new Set(enabledSources);
    this.sessions = new Map();
    this.seen = new Map();
    this.transitions = new Map();
    this.approvals = new Map();
    this.sourceHealth = new Map();
    const receive = event => {
      try {
        const normalized = normalizeRuntime(event, this.clock());
        if (normalized) this.observe(normalized);
      } catch { /* Activity is optional. */ }
    };
    this.unsubs = [bus.subscribe('runtime.event', receive), bus.subscribe('activity.runtime.phase', receive)];
  }

  observe(event) {
    const { source, state, timestamp, seq } = event;
    const now = this.clock();
    const sessionId = id(event.sessionId);
    const turnId = id(event.turnId);
    const eventId = id(event.eventId);
    if (!this.enabledSources.has(source) || !sessionId || !eventId || !STATES.has(state) ||
        !Number.isSafeInteger(timestamp) || timestamp < now - this.retention || timestamp > now + 30000) return false;
    const key = JSON.stringify([source, sessionId]);
    const seenKey = JSON.stringify([key, eventId]);
    const previous = this.sessions.get(key);
    if (this.seen.has(seenKey)) return false;
    const sameTurn = Boolean(previous && previous.turnId === turnId);
    if (previous && timestamp < previous.lastActivityAt) return false;
    if (sameTurn && seq != null && previous.seq != null && seq <= previous.seq) return false;
    if (previous && !sameTurn && !event.start) return false;
    if (!previous && turnId && !event.start) return false;
    if (sameTurn && previous.ended) return false;
    this.seen.set(seenKey, now);
    const confidence = ['confirmed', 'inferred'].includes(event.confidence) ? event.confidence : 'unknown';
    const startedAt = event.start && confidence === 'confirmed' ? timestamp : sameTurn ? previous.startedAt : null;
    const tools = new Set(sameTurn ? previous.tools : []);
    if (event.kind === 'tool.progress' && (!event.toolCall || !tools.has(event.toolCall))) return false;
    if (event.kind === 'tool.call' && event.toolCall) tools.add(event.toolCall);
    if (event.kind === 'tool.result' && event.toolCall) tools.delete(event.toolCall);
    const resolvedState = state === 'generating' && tools.size ? 'tool_running'
      : event.kind === 'tool.result' && state === 'tool_running' && !tools.size ? 'thinking' : state;
    const changed = !sameTurn || previous.state !== resolvedState || previous.confidence !== confidence;
    const next = { source, sessionId, turnId, eventId, state: resolvedState, timestamp, tools, ended: TERMINAL.has(state),
      lastActivityAt: Math.max(timestamp, sameTurn ? previous.lastActivityAt : timestamp),
      parentSessionId: id(event.parentSessionId) ?? (sameTurn ? previous.parentSessionId : null),
      model: id(event.model) ?? (sameTurn ? previous.model : null), confidence, startedAt, seq,
      durationMs: startedAt != null && confidence === 'confirmed' && TERMINAL.has(state) ? Math.max(0, timestamp - startedAt) : null };
    if (previous && next.lastActivityAt - (previous.publishedAt ?? 0) < 1000 && !changed && next.model === previous.model) {
      next.publishedAt = previous.publishedAt;
    } else next.publishedAt = next.lastActivityAt;
    this.sessions.set(key, next);
    if (this.sessions.size > 1000) {
      const oldest = [...this.sessions.entries()].sort((a, b) => a[1].lastActivityAt - b[1].lastActivityAt)[0][0];
      this.sessions.delete(oldest);
      this.transitions.delete(oldest);
      this.approvals.delete(oldest);
    }
    if (this.seen.size > 10000) this.seen.delete(this.seen.keys().next().value);
    if (!sameTurn) this.approvals.delete(key);
    if (changed && this.sessions.has(key)) {
      this.transitions.set(key, next);
      if (resolvedState === 'awaiting_approval') this.approvals.set(key, next);
    }
    if (changed || next.model !== previous?.model || next.publishedAt !== previous?.publishedAt) this.schedule();
    return true;
  }

  schedule() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      const transitions = [...this.transitions.keys()].map(key => this.publicRow(this.sessions.get(key)));
      for (const [key, approval] of this.approvals) {
        const latest = this.sessions.get(key);
        if (latest && !latest.ended && latest.state !== 'awaiting_approval') transitions.push(this.publicRow(approval));
      }
      this.approvals.clear();
      this.transitions.clear();
      this.bus.publish(TOPIC, { ...this.snapshot(), transitions });
    }, this.debounce);
    this.flushTimer.unref?.();
  }

  publicRow({ seq, tools, ended, publishedAt, ...row }) { return row; }

  snapshot() {
    const sessions = [...this.sessions.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt).map(this.publicRow);
    return { sessions, activeCount: sessions.filter(row => ACTIVE.has(row.state)).length,
      sources: SOURCES.map(source => ({ source, status: !this.enabledSources.has(source) ? 'disabled'
        : this.sourceHealth.get(source) ?? (source === 'open_yachiyo' ? 'connected' : 'unknown') })) };
  }

  refreshExternal() {
    for (const adapter of this.adapters) {
      if (!this.enabledSources.has(adapter.source)) continue;
      let status = 'recent_only';
      try {
        for (const event of adapter.read(this.clock() - this.retention)) this.observe(event);
      } catch { status = 'disconnected'; }
      if (status !== this.sourceHealth.get(adapter.source)) {
        this.sourceHealth.set(adapter.source, status);
        this.schedule();
      }
    }
  }

  expire() {
    const now = this.clock();
    for (const [key, row] of this.sessions) {
      if (now - row.lastActivityAt >= this.retention) {
        this.sessions.delete(key);
        this.transitions.delete(key);
        this.schedule();
      } else if (row.ended && TERMINAL.has(row.state) && now - row.lastActivityAt >= 10000) {
        const idle = { ...row, state: 'idle', timestamp: now, eventId: row.eventId + ':idle' };
        this.sessions.set(key, idle);
        this.transitions.set(key, idle);
        this.schedule();
      } else if (ACTIVE.has(row.state) && now - row.lastActivityAt >= this.activeTimeout) {
        const expired = { ...row, state: 'unknown', confidence: 'unknown', timestamp: now, eventId: row.eventId + ':expired' };
        this.sessions.set(key, expired);
        this.transitions.set(key, expired);
        this.schedule();
      }
    }
    for (const [key, at] of this.seen) if (now - at >= this.retention) this.seen.delete(key);
  }

  start() {
    this.refreshExternal();
    this.externalTimer = setInterval(() => this.refreshExternal(), 30000);
    this.expiryTimer = setInterval(() => this.expire(), 5000);
    this.externalTimer.unref();
    this.expiryTimer.unref();
  }

  close() {
    this.unsubs.forEach(unsubscribe => unsubscribe());
    clearTimeout(this.flushTimer);
    clearInterval(this.externalTimer);
    clearInterval(this.expiryTimer);
  }
}

module.exports = { SessionMonitor, recentActivityAdapter, normalizeRuntime, TOPIC, SOURCES, ACTIVE };
