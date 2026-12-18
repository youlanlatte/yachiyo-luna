const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { count, normalizedUsage } = require('./usageTokens');
const { fingerprint, runningWslRoots, scanJsonl } = require('./incrementalJsonl');

const SOURCE = 'gemini_cli';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const identifier = value => typeof value === 'string' && /^[\w-]{1,160}$/.test(value) ? value : null;
const modelId = value => typeof value === 'string' && /^[\w][\w./:-]{0,159}$/.test(value) ? value : null;
const tokenFields = { prompt: 'input', candidates: 'output', cached: 'cached', reasoning: 'thoughts', toolPrompt: 'tool', total: 'total' };

function localRoots({ env = process.env, home = os.homedir(), platform = process.platform, temp = os.tmpdir() } = {}) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (env.YACHIYO_GEMINI_DATA_DIR) return [paths.resolve(env.YACHIYO_GEMINI_DATA_DIR)];
  const cliHome = env.GEMINI_CLI_HOME || home;
  const base = paths.resolve(cliHome || temp);
  return [paths.join(base, ...(cliHome && env.SANDBOX === 'sandbox-exec' ? ['.cache'] : []), '.gemini')];
}

async function entries(directory) {
  try {
    if (!(await fs.lstat(directory)).isDirectory()) return [];
    return (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

async function* sessionFiles(root) {
  const temp = path.join(root, 'tmp');
  for (const project of await entries(temp)) {
    if (!project.isDirectory()) continue;
    const chats = path.join(temp, project.name, 'chats');
    for (const entry of await entries(chats)) {
      const full = path.join(chats, entry.name);
      if (entry.isFile() && /^session-[\w.-]+\.jsonl?$/i.test(entry.name)) yield full;
      if (!entry.isDirectory() || !identifier(entry.name)) continue;
      for (const child of await entries(full)) {
        if (child.isFile() && /^[\w-]+\.jsonl?$/i.test(child.name)) yield path.join(full, child.name);
      }
    }
  }
}

function tokenCounts(tokens) {
  return Object.fromEntries(Object.entries(tokenFields).flatMap(([key, field]) => {
    const value = count(tokens?.[field]);
    return value === null ? [] : [[key, value]];
  }));
}

function usageFields(counters) {
  const fields = { ...normalizedUsage('gemini', counters), total_tokens: count(counters.total) };
  // CLI writes 0 when upstream omitted a counter. Preserve the literal total,
  // and flag any inconsistent snapshot so it cannot supply a cost estimate.
  const { input_tokens: input, output_tokens: output, total_tokens: total, cached_tokens: cached } = fields;
  const complete = total > 0 && input !== null && output !== null && total !== null && total === input + output &&
    cached !== null && cached <= input;
  return { ...fields, status: complete ? 'success' : 'incomplete' };
}

function messageRecord(message, state, patch = false) {
  const { sessionId } = state;
  const messageId = identifier(message?.id);
  if (!sessionId || !messageId || (!patch && message.type !== 'gemini')) return null;
  const counters = tokenCounts(message.tokens);
  const model = modelId(message.model);
  const timestamp = typeof message.timestamp === 'string' ? count(Date.parse(message.timestamp)) : null;
  if (!Object.keys(counters).length && (!patch || !model)) return null;

  // Official message IDs are UUIDs, including when a session copies an agent
  // message. Scope legacy/non-UUID IDs to their session.
  const id = SOURCE + ':' + fingerprint(UUID.test(messageId) ? [messageId.toLowerCase()] : [sessionId, messageId]);
  const event = patch || timestamp === null ? null : {
    ...usageFields(counters), event_id: id, request_id: id, source: SOURCE, protocol: 'gemini',
    provider: 'gemini', model, session_id: sessionId, timestamp, attempt: 1, request_kind: 'local_log'
  };
  return { id, event, counters, model };
}

function records(items, state, patch) {
  return Array.isArray(items) ? items.map(item => messageRecord(item, state, patch)).filter(Boolean) : [];
}

function parseRecord(data, state) {
  if (!data || typeof data !== 'object') return null;
  if (typeof data.$rewindTo === 'string') return null;
  if (data.$patch) return records([data.$patch, ...(Array.isArray(data.$patch.updates) ? data.$patch.updates : [])], state, true);
  const metadata = data.$set ?? data;
  const id = identifier(metadata.sessionId);
  if (id) state.sessionId = id;
  if (Array.isArray(metadata.messages)) return records(metadata.messages, state);
  return data.$set ? null : messageRecord(data, state);
}

function parse(bytes, state) {
  let data;
  try { data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); } catch { return null; }
  return parseRecord(data, state);
}

function mergeSnapshots(previous, event, record, state) {

  const old = state.counters ?? {};
  const counters = { ...old, ...record.counters };
  // An old file or checkpoint can be rediscovered after a newer snapshot.
  // Keep known cumulative counters and never charge a snapshot twice.
  for (const field of Object.keys(tokenFields)) {
    if (old[field] != null && (counters[field] == null || old[field] > counters[field])) counters[field] = old[field];
  }
  state.counters = counters;
  state.model = state.model || record.model;
  const current = previous ?? event;
  if (!current) return null;
  return { ...current, ...usageFields(counters),
    timestamp: previous && event ? Math.min(previous.timestamp, event.timestamp) : current.timestamp,
    model: previous?.model || state.model || ''
  };
}

class GeminiCliUsageAdapter {
  constructor({ store, roots, maxBytes = 8 * 1024 * 1024 }) {
    this.store = store;
    this.roots = roots;
    this.maxBytes = maxBytes;
  }

  import() {
    if (!this.pending) this.pending = this.scan().finally(() => { this.pending = null; });
    return this.pending;
  }

  async scan() {
    const roots = this.roots || localRoots();
    if (!this.roots && process.platform === 'win32' && !process.env.GEMINI_CLI_HOME && !process.env.YACHIYO_GEMINI_DATA_DIR) {
      roots.push(...await runningWslRoots('GEMINI_CLI_HOME', '.gemini', { homeOverride: true }));
    }
    const result = { imported: 0, bytes: 0, errors: 0, has_more: false };
    for (const root of new Set(roots)) {
      try {
        for await (const file of sessionFiles(root)) {
          if (result.bytes >= this.maxBytes) return { ...result, has_more: true };
          const legacy = file.toLowerCase().endsWith('.json');
          try {
            const part = await scanJsonl(file, this.maxBytes - result.bytes, {
              store: this.store, source: SOURCE, maxLine: legacy ? 64 * 1024 * 1024 : 16 * 1024 * 1024,
              initialState: cursor => ({ sessionId: cursor?.sessionId ?? null }),
              parse, parseDocument: legacy ? (bytes, state) => {
                const data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
                if (!identifier(data?.sessionId) || !Array.isArray(data.messages)) throw new Error('Invalid session document');
                return parseRecord(data, state);
              } : undefined, mergeSnapshots, persistSnapshotState: true
            });
            result.imported += part.imported;
            result.bytes += part.bytes;
            result.has_more ||= part.has_more;
          } catch { result.errors++; }
        }
      } catch { result.errors++; }
    }
    return result;
  }
}

module.exports = { GeminiCliUsageAdapter, localRoots };
