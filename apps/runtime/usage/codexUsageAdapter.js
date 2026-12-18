const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { scanJsonl, runningWslRoots } = require('./incrementalJsonl');
const { SOURCE, fingerprint, parseUsageLine, applyUsageRecord } = require('./codexUsageRecords');

const ROLLOUT = /^rollout-.*\.jsonl$/i;
const THREAD_ID = /([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i;

function localRoots({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const configured = env.YACHIYO_CODEX_DATA_DIR?.trim() || env.CODEX_HOME?.trim();
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const root = configured?.trim();
  if (root?.startsWith('~/') || root?.startsWith('~\\')) return [paths.join(home, root.slice(2))];
  return [paths.resolve(root || paths.join(home, '.codex'))];
}

async function* rolloutFiles(root) {
  const name = path.basename(root).toLowerCase();
  const locations = ['sessions', 'archived_sessions'].includes(name) ? [root]
    : [path.join(root, 'sessions'), path.join(root, 'archived_sessions')];
  async function* walk(directory, level) {
    let entries;
    try {
      if (!(await fs.lstat(directory)).isDirectory()) return;
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
      throw error;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isFile() && ROLLOUT.test(entry.name)) yield full;
      if (entry.isDirectory() && level < 3 && (level === 0 ? /^\d{4}$/ : /^\d{2}$/).test(entry.name)) {
        yield* walk(full, level + 1);
      }
    }
  }
  for (const location of locations) yield* walk(location, 0);
}

class CodexUsageAdapter {
  constructor({ store, roots, maxBytes = 8 * 1024 * 1024 } = {}) {
    this.store = store;
    this.roots = roots;
    this.maxBytes = maxBytes;
  }

  async import() {
    if (this.pending) return this.pending;
    this.pending = this.scan();
    try { return await this.pending; }
    finally { this.pending = null; }
  }

  async scan() {
    const roots = this.roots || localRoots();
    if (!this.roots && process.platform === 'win32' &&
        !process.env.YACHIYO_CODEX_DATA_DIR && !process.env.CODEX_HOME) roots.push(...await runningWslRoots('CODEX_HOME', '.codex'));
    const result = { imported: 0, bytes: 0, errors: 0, has_more: false };
    const files = new Set();
    for (const root of new Set(roots)) {
      try {
        for await (const file of rolloutFiles(root)) files.add(file);
      } catch { result.errors++; }
    }
    // Archive and live files share the same timestamp-based rollout naming.
    const ordered = [...files].sort((left, right) => path.basename(left).localeCompare(path.basename(right)));
    for (const file of ordered) {
      if (result.bytes >= this.maxBytes) {
        result.has_more = true;
        break;
      }
      try {
        const part = await this.scanFile(file, this.maxBytes - result.bytes);
        result.imported += part.imported;
        result.bytes += part.bytes;
        result.has_more ||= part.has_more;
      } catch { result.errors++; }
    }
    return result;
  }

  scanFile(file, budget) {
    return scanJsonl(file, budget, {
      store: this.store, source: SOURCE, maxLine: 64 * 1024,
      initialState: cursor => ({
        sessionId: cursor ? cursor.sessionId : THREAD_ID.exec(file)?.[1] || 'rollout-' + fingerprint([path.basename(file)]),
        model: cursor?.model ?? null,
        hasSessionMeta: cursor?.hasSessionMeta ?? false,
        continuation: cursor?.continuation ?? false
      }),
      parse: parseUsageLine, apply: applyUsageRecord
    });
  }
}

module.exports = { CodexUsageAdapter, localRoots, rolloutFiles };
