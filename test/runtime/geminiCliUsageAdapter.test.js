const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { UsageStore } = require('../../apps/runtime/usage/usageStore');
const { GeminiCliUsageAdapter, localRoots } = require('../../apps/runtime/usage/geminiCliUsageAdapter');
const { costs, savePrice } = require('../../apps/runtime/usage/priceBook');

const sessionId = '00000000-0000-4000-8000-000000000001';
const agentId = '00000000-0000-4000-8000-000000000002';
const sharedId = '00000000-0000-4000-8000-000000000003';
const model = 'gemini-2.5-flash-lite';
const timestamp = '2026-12-09T00:00:00.000Z';
const time = Date.parse(timestamp);
const range = { from: time - 86400000, to: time + 86400000 };
const tokens = { input: 100, output: 30, cached: 20, thoughts: 10, tool: 5, total: 145 };
const message = (id, overrides = {}) => ({ id, type: 'gemini', timestamp, model, tokens, content: 'private', ...overrides });
const meta = (id = sessionId) => ({ sessionId: id, projectHash: 'sample' });
const lines = (...rows) => rows.map(row => JSON.stringify(row) + '\n').join('');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yachiyo-gemini-'));
  const chats = path.join(root, 'tmp', 'project', 'chats');
  const agents = path.join(chats, sessionId);
  await fs.mkdir(agents, { recursive: true });
  const db = path.join(root, 'usage.sqlite');
  const f = { root, chats, agents, db, file: path.join(chats, 'session-demo.jsonl'), store: new UsageStore(db) };
  f.reopen = () => { f.store.close(); f.store = new UsageStore(db); };
  f.adapter = () => new GeminiCliUsageAdapter({ store: f.store, roots: [root] });
  f.messages = () => f.store.db.all('SELECT * FROM usage_events ORDER BY total_tokens DESC');
  t.after(async () => { f.store.close(); await fs.rm(root, { recursive: true, force: true }); });
  return f;
}

test('imports JSON, migrated JSONL and subagents once, with correct token components', async t => {
  const f = await fixture(t);
  const a = message(sharedId);
  const b = message('local-same');
  await fs.writeFile(path.join(f.chats, 'session-demo.json'), JSON.stringify({ ...meta(), messages: [a, b] }, null, 2));
  assert.equal((await f.adapter().import()).imported, 2);
  await fs.writeFile(f.file, lines({ $set: { ...meta(), messages: [a, b] } }, a));
  await fs.writeFile(path.join(f.agents, agentId + '.jsonl'), lines(meta(agentId), a,
    message('local-same', { model: 'gemini-other' })));
  await fs.writeFile(path.join(f.root, 'oauth_creds.json'), JSON.stringify({ ...meta(), messages: [message('ignored')] }));
  assert.equal((await f.adapter().import()).imported, 1);
  assert.equal((await f.adapter().import()).bytes, 0);
  const rows = f.messages();
  assert.equal(rows.length, 3);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
  assert.ok(rows.every(row => row.input_tokens === 105 && row.output_tokens === 40 && row.cached_tokens === 20 &&
    row.reasoning_tokens === 10 && row.tool_prompt_tokens === 5 && row.total_tokens === 145));
  const [day] = f.store.aggregate({ ...range, source: 'gemini_cli' });
  assert.equal(day.gemini_cli_usage_records, 3);
  assert.equal(day.api_attempts, 0);
  assert.equal(f.store.aggregate({ ...range, source: 'gemini_cli', sessionId: agentId, groupBy: 'model' })[0].model, 'gemini-other');
});

test('handles metadata, patches and rewind without subtracting or double counting', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, lines(meta(), message('a'), message('b')));
  assert.equal((await f.adapter().import()).imported, 2);
  const updated = { ...tokens, output: 60, total: 175 };
  await fs.appendFile(f.file, lines({ $set: { lastUpdated: timestamp } },
    { $patch: { id: 'a', content: 'hidden', tokens: updated, removeIds: ['b'] } },
    { $patch: { updates: [{ id: 'b', tokens: { output: 45, total: 160 } }] } },
    { $rewindTo: 'a' }, message('a')));
  assert.equal((await f.adapter().import()).imported, 0);
  assert.deepEqual(f.messages().map(row => [row.output_tokens, row.total_tokens]), [[70, 175], [55, 160]]);
  await fs.writeFile(f.file + '.tmp', lines(meta(), message('a'), message('c')));
  await fs.rename(f.file + '.tmp', f.file);
  assert.equal((await f.adapter().import()).imported, 1);
  assert.deepEqual(f.messages().map(row => row.total_tokens), [175, 160, 145]);
  await fs.writeFile(f.file, lines(meta(), message('d')));
  assert.equal((await f.adapter().import()).imported, 1);
  assert.equal(f.messages().length, 4);
});

test('retains literal zero and official total, distinguishes missing and inconsistent counts', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, lines(meta(),
    message('a', { model: undefined, tokens: { cached: 0, input: 10, output: 5, total: 0 } }),
    message('b', { tokens: { input: 10, output: 5, total: 15 } }),
    message('c', { tokens: { ...tokens, total: undefined } }),
    message('d', { type: 'user' })));
  assert.equal((await f.adapter().import()).imported, 3);
  const rows = f.messages();
  assert.deepEqual(rows.map(row => [row.total_tokens, row.cached_tokens, row.status]), [
    [15, null, 'incomplete'], [0, 0, 'incomplete'], [null, 20, 'incomplete']
  ]);
  assert.equal(rows[0].input_tokens, 10);
  assert.equal(rows[0].output_tokens, 5);
  assert.equal(rows[1].model, '');
  assert.equal(rows[2].input_tokens, 105);
  assert.equal(rows[2].output_tokens, 40);
});

test('cursor and raw counters survive interruption, partial lines and restart', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, lines(meta(), message('a', { tokens: { input: 100, output: 30 } })) +
    lines({ $patch: { id: 'a', tokens: { ...tokens } } }).slice(0, -1));
  await f.adapter().import();
  const cursor = f.store.db.get('SELECT position FROM source_cursors');
  assert.equal(f.messages()[0].total_tokens, null);
  f.reopen();
  await fs.appendFile(f.file, '\n' + lines(message('b')));
  f.store.record = () => { throw new Error('synthetic interruption'); };
  assert.equal((await f.adapter().import()).errors, 1);
  assert.deepEqual(f.store.db.get('SELECT position FROM source_cursors'), cursor);
  assert.equal(f.messages()[0].total_tokens, null);
  f.reopen();
  assert.equal((await f.adapter().import()).imported, 1);
  assert.deepEqual(f.messages().map(row => row.total_tokens), [145, 145]);
});

test('cost uses only explicitly supplied compatible estimates and preserves existing default', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, lines(meta(), message('a'), message('b', { tokens: { ...tokens, total: 0 } })));
  await f.adapter().import();
  const query = { ...range, today: time, month: time };
  assert.equal(costs(f.store.db, query).summary.selected.unknown, 0);
  const selected = { ...query, source: 'gemini_cli', sessionId };
  assert.equal(costs(f.store.db, selected).summary.selected.unknown, 2);
  savePrice(f.store.db, { provider: 'gemini', model, effectiveAt: time, input: 1, output: 2, cachedInput: 0.5 });
  const result = costs(f.store.db, selected);
  assert.equal(result.kind, 'api_equivalent_estimate');
  assert.equal(result.actualApiBill, null);
  assert.equal(result.subscriptionIncluded, false);
  assert.equal(result.summary.selected.unknown, 1);
  assert.ok(Math.abs(result.summary.selected.totalUsd - 0.000175) < 1e-12);
});

test('resolves official home and sandbox directories and manual Windows/WSL overrides', () => {
  assert.deepEqual(localRoots({ env: {}, home: '/home/user', platform: 'linux' }), ['/home/user/.gemini']);
  assert.deepEqual(localRoots({ env: { GEMINI_CLI_HOME: '/custom', SANDBOX: 'sandbox-exec' }, platform: 'darwin' }), ['/custom/.cache/.gemini']);
  assert.deepEqual(localRoots({ env: {}, home: 'C:\\Users\\user', platform: 'win32' }), ['C:\\Users\\user\\.gemini']);
  const wsl = '\\\\wsl.localhost\\Ubuntu\\home\\user\\.gemini';
  assert.deepEqual(localRoots({ env: { YACHIYO_GEMINI_DATA_DIR: wsl }, platform: 'win32' }), [wsl]);
});
