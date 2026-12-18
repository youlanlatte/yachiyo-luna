const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { count, mergeUsage, normalizedUsage } = require('./usageTokens');
const { scanJsonl, runningWslRoots, fingerprint } = require('./incrementalJsonl');

const SOURCE = 'claude_code';
const SESSION_LOG = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.jsonl$/i;
const AGENT_LOG = /^agent-[\w-]+\.jsonl$/i;
const safeId = value => typeof value === 'string' && /^[\w][\w.:/-]{0,159}$/.test(value) ? value : null;

function localRoot({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const value = env.CLAUDE_CONFIG_DIR?.trim();
  return /^~[/\\]/.test(value || '') ? paths.join(home, value.slice(2))
    : paths.resolve(value || paths.join(home, '.claude'));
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
  const projects = path.join(root, 'projects');
  for (const project of await entries(projects)) {
    if (!project.isDirectory()) continue;
    const directory = path.join(projects, project.name);
    for (const entry of await entries(directory)) {
      const full = path.join(directory, entry.name);
      if (entry.isFile() && (SESSION_LOG.test(entry.name) || AGENT_LOG.test(entry.name))) {
        yield [full, SESSION_LOG.test(entry.name) ? path.basename(full, '.jsonl') : null];
      }
      if (!entry.isDirectory() || !SESSION_LOG.test(entry.name + '.jsonl')) continue;
      const agents = path.join(full, 'subagents');
      for (const agent of await entries(agents)) {
        if (agent.isFile() && AGENT_LOG.test(agent.name)) yield [path.join(agents, agent.name), entry.name];
      }
    }
  }
}

function parseLine(bytes, state) {
  let row;
  try { row = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); } catch { return null; }
  if (row?.type !== 'assistant' || row.isApiErrorMessage || row.message?.model === '<synthetic>') return null;
  const { message } = row;
  const counts = {};
  mergeUsage('anthropic_messages', counts, message?.usage);
  if (!Object.keys(counts).length) return null;
  const timestamp = Date.parse(row.timestamp);
  if (count(timestamp) === null) return null;
  // Message IDs identify the same response across content blocks, forks and copied logs.
  const response = safeId(message.id) || safeId(row.requestId) || safeId(row.uuid);
  if (!response) return null;
  const id = SOURCE + ':' + fingerprint([response]);
  const short = count(message.usage.cache_creation?.ephemeral_5m_input_tokens);
  const long = count(message.usage.cache_creation?.ephemeral_1h_input_tokens);
  let policy = null;
  if (counts.cacheWrite > 0 && short !== null && long !== null && short + long === counts.cacheWrite) {
    policy = long === 0 ? '5m' : short === 0 ? '1h' : 'mixed';
  }
  return { id, event: {
    ...normalizedUsage('anthropic_messages', counts), event_id: id, request_id: id, source: SOURCE,
    protocol: 'anthropic_messages', provider: 'anthropic', model: safeId(message.model),
    session_id: safeId(row.sessionId) ?? state.sessionId, timestamp, attempt: 1,
    request_kind: 'local_log', status: 'success', billing_cache_policy: policy
  } };
}

function mergeSnapshots(previous, next) {
  const max = (a, b) => a == null ? b : b == null ? a : Math.max(a, b);
  const counts = {
    uncached: max(previous.uncached_input_tokens, next.uncached_input_tokens),
    cached: max(previous.cached_tokens, next.cached_tokens),
    cacheWrite: max(previous.cache_write_tokens, next.cache_write_tokens),
    output: max(previous.output_tokens, next.output_tokens),
    reasoning: max(previous.reasoning_tokens, next.reasoning_tokens)
  };
  const policies = new Set([previous, next].filter(row => row.cache_write_tokens === counts.cacheWrite &&
    row.billing_cache_policy).map(row => row.billing_cache_policy));
  return { ...normalizedUsage('anthropic_messages', counts),
    timestamp: Math.min(previous.timestamp, next.timestamp),
    model: previous.model || next.model || '', session_id: previous.session_id ?? next.session_id,
    billing_cache_policy: policies.size > 1 ? 'mixed' : [...policies][0] ?? null
  };
}

class ClaudeCodeUsageAdapter {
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
    const roots = this.roots || [localRoot()];
    if (!this.roots && process.platform === 'win32' && !process.env.CLAUDE_CONFIG_DIR?.trim()) {
      roots.push(...await runningWslRoots('CLAUDE_CONFIG_DIR', '.claude'));
    }
    const result = { imported: 0, bytes: 0, errors: 0, has_more: false };
    for (const root of new Set(roots)) {
      try {
        for await (const [file, sessionId] of sessionFiles(root)) {
          if (result.bytes >= this.maxBytes) return { ...result, has_more: true };
          try {
            const part = await scanJsonl(file, this.maxBytes - result.bytes, {
              store: this.store, source: SOURCE, maxLine: 4 * 1024 * 1024,
              initialState: () => ({ sessionId }), parse: parseLine,
              mergeSnapshots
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

module.exports = { ClaudeCodeUsageAdapter, localRoot };
