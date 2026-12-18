const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { UsageStore } = require('../../apps/runtime/usage/usageStore');
const { ClaudeCodeUsageAdapter, localRoot } = require('../../apps/runtime/usage/claudeCodeUsageAdapter');
const { costs, savePrice } = require('../../apps/runtime/usage/priceBook');

const session = '01234567-abcd-4012-9012-abcdefabcdef';
const sibling = '12345678-abcd-4012-9012-abcdefabcdef';
const model = 'claude-haiku-4-5-20251001';
const now = Date.parse('2026-12-09T00:00:00Z');
const range = { from: now - 86400000, to: now + 86400000 };
const usage = { input_tokens: 100, output_tokens: 30, cache_creation_input_tokens: 20, cache_read_input_tokens: 50,
  cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 0 } };
function line(id, options = {}) {
  return JSON.stringify({ type: 'assistant', sessionId: session, timestamp: new Date(now).toISOString(),
    requestId: 'req-' + id, ...options,
    message: { id, model, usage, content: [{ type: 'tool_use', input: { hidden: 'private-body' } }], ...options.message } }) + '\n';
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yachiyo-claude-'));
  const project = path.join(root, 'projects', 'synthetic-project');
  const agents = path.join(project, session, 'subagents');
  await fs.mkdir(agents, { recursive: true });
  const filename = path.join(root, 'usage.sqlite');
  const data = { root, project, agents, filename, file: path.join(project, session + '.jsonl'), store: new UsageStore(filename) };
  data.adapter = () => new ClaudeCodeUsageAdapter({ store: data.store, roots: [root] });
  t.after(async () => { data.store.close(); await fs.rm(root, { recursive: true, force: true }); });
  return data;
}

test('imports historical sessions and subagents with metadata only, deduping copied responses and enriching snapshots', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, line('msg-a', { message: { usage: { ...usage, output_tokens: 1 } } }) +
    line('msg-a') + line('msg-b', { message: { model: 'claude-sonnet-4-6', usage: { input_tokens: 11 } } }) +
    line('synthetic', { message: { model: '<synthetic>' } }) + line('user', { type: 'user' }));
  await fs.writeFile(path.join(f.agents, 'agent-delegate.jsonl'), line('msg-c', { sessionId: undefined }));
  await fs.writeFile(path.join(f.project, sibling + '.jsonl'), line('msg-a', { sessionId: sibling }) +
    line('msg-d', { sessionId: sibling, message: { model: undefined } }));
  await fs.writeFile(path.join(f.root, 'credentials.jsonl'), line('ignored'));
  await fs.writeFile(path.join(f.project, 'unrelated.jsonl'), line('ignored'));
  const adapter = f.adapter();
  assert.equal((await adapter.import()).imported, 4);
  assert.equal((await adapter.import()).bytes, 0);
  const rows = f.store.db.all('SELECT * FROM usage_events');
  assert.equal(rows.length, 4);
  assert.doesNotMatch(JSON.stringify(rows), /private-body|req-msg/);
  const known = rows.filter(row => row.model === model);
  assert.equal(known.length, 2);
  assert.ok(known.every(row => row.input_tokens === 170 && row.output_tokens === 30 && row.total_tokens === 200 &&
    row.cached_tokens === 50 && row.cache_write_tokens === 20 && row.session_id === session));
  const sparse = rows.find(row => row.model === 'claude-sonnet-4-6');
  assert.equal(sparse.input_tokens, null);
  assert.equal(sparse.uncached_input_tokens, 11);
  assert.equal(sparse.cached_tokens, null);
  const modelGroups = f.store.aggregate({ ...range, source: 'claude_code', groupBy: 'model' });
  assert.ok(modelGroups.some(group => group.model === null));
  assert.equal(f.store.aggregate({ ...range, source: 'claude_code', sessionId: session, groupBy: 'session' })[0].claude_code_usage_records, 3);
  assert.equal(f.store.aggregate({ ...range })[0].api_attempts, 0);
});

test('append, incomplete newline, truncation and rotation recover after restart', async t => {
  const f = await fixture(t);
  const a = line('msg-a');
  const b = line('msg-b');
  await fs.writeFile(f.file, a + b.slice(0, -1));
  assert.equal((await f.adapter().import()).imported, 1);
  assert.equal((await f.adapter().import()).bytes, 0);
  f.store.close();
  f.store = new UsageStore(f.filename);
  await fs.appendFile(f.file, '\n' + line('msg-a', { message: { usage: { ...usage, output_tokens: 50 } } }));
  assert.equal((await f.adapter().import()).imported, 1);
  assert.equal(f.store.db.get('SELECT MAX(output_tokens) AS peak FROM usage_events').peak, 50);
  await fs.writeFile(f.file, line('msg-c')); // shorter and same path
  assert.equal((await f.adapter().import()).imported, 1);
  await fs.rename(f.file, path.join(f.project, sibling + '.jsonl'));
  await fs.writeFile(f.file, a + line('msg-d'));
  assert.equal((await f.adapter().import()).imported, 1);
  assert.equal(f.store.db.get('SELECT COUNT(*) AS count FROM usage_events').count, 4);
});

test('transaction rollback preserves cursor and duplicate response updates for retry', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, line('msg-a'));
  await f.adapter().import();
  const cursor = f.store.db.get('SELECT * FROM source_cursors');
  await fs.appendFile(f.file, line('msg-a', { message: { usage: { ...usage, output_tokens: 44 } } }) + line('msg-b'));
  const record = f.store.record.bind(f.store);
  f.store.record = () => { throw new Error('interrupted'); };
  assert.equal((await f.adapter().import()).errors, 1);
  assert.deepEqual(f.store.db.get('SELECT * FROM source_cursors'), cursor);
  assert.equal(f.store.db.get('SELECT output_tokens FROM usage_events').output_tokens, 30);
  f.store.record = record;
  f.store.close();
  f.store = new UsageStore(f.filename);
  assert.equal((await f.adapter().import()).imported, 1);
  assert.equal(f.store.db.get('SELECT MAX(output_tokens) AS peak FROM usage_events').peak, 44);
});

test('cost view is opt-in, applies standard Anthropic rates and honors history, unknowns and session filters', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, line('msg-a') +
    line('msg-b', { sessionId: sibling, message: { usage: { ...usage, cache_creation_input_tokens: 0 } } }) +
    line('msg-c', { timestamp: '2025-12-08T00:00:00Z' }) +
    line('msg-d', { message: { model: 'unknown-model' } }) +
    line('msg-e', { message: { usage: { ...usage, cache_creation: undefined } } }));
  await f.adapter().import();
  const query = { from: 0, to: range.to, today: now, month: now };
  assert.equal(costs(f.store.db, query).summary.selected.totalUsd, null);
  const claude = costs(f.store.db, { ...query, source: 'claude_code', model, sessionId: session });
  assert.equal(claude.actualApiBill, null);
  assert.equal(claude.subscriptionIncluded, false);
  assert.equal(claude.summary.selected.known, 1);
  assert.equal(claude.summary.selected.unknown, 2);
  assert.ok(Math.abs(claude.summary.selected.totalUsd - 0.00028) < 1e-12);
  const uncachedWrite = costs(f.store.db, { ...query, source: 'claude_code', sessionId: sibling });
  assert.ok(Math.abs(uncachedWrite.summary.selected.totalUsd - 0.000255) < 1e-12);
  savePrice(f.store.db, { provider: 'anthropic', model, effectiveAt: 1, input: 1, output: 5, cachedInput: 0.1, cacheWrite: 1.25 });
  const historical = costs(f.store.db, { ...query, to: range.from, today: 0, month: 0, source: 'claude_code' });
  assert.equal(historical.summary.selected.known, 1);
});

test('config paths support Windows, UNC, macOS and POSIX defaults', () => {
  assert.equal(localRoot({ env: {}, platform: 'darwin', home: '/Users/example' }), '/Users/example/.claude');
  assert.equal(localRoot({ env: { CLAUDE_CONFIG_DIR: '~/custom' }, platform: 'linux', home: '/home/example' }), '/home/example/custom');
  assert.equal(localRoot({ env: {}, platform: 'win32', home: 'C:\\Users\\example' }), 'C:\\Users\\example\\.claude');
  const unc = '\\\\wsl.localhost\\Ubuntu\\home\\example\\.claude';
  assert.equal(localRoot({ env: { CLAUDE_CONFIG_DIR: unc }, platform: 'win32' }), unc);
});
