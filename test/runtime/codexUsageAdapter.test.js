const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { UsageStore } = require('../../apps/runtime/usage/usageStore');
const { CodexUsageAdapter, localRoots } = require('../../apps/runtime/usage/codexUsageAdapter');

const date = '2026-12-08T00:15:00+08:00';
const query = { from: Date.parse('2026-12-07T00:00:00Z'), to: Date.parse('2026-12-09T00:00:00Z') };
const usage = (total, input = total - 2) => ({
  input_tokens: input, output_tokens: total - input, total_tokens: total,
  cached_input_tokens: Math.min(2, input), reasoning_output_tokens: 1
});
const meta = (id, model) => ({ type: 'session_meta', payload: { id, model } });
const context = model => ({ type: 'turn_context', payload: { model } });
const token = (last, total, timestamp = date, eventId) => ({
  timestamp, type: 'event_msg', payload: {
    type: 'token_count', event_id: eventId,
    info: { last_token_usage: last, total_token_usage: total }
  }
});
const durable = (session, id, last, total) => ({
  timestamp: date, type: 'token_usage_record', payload: {
    thread_id: session, response_id: id, usage: last, thread_token_usage: total
  }
});
const lines = (...rows) => rows.map(row => JSON.stringify(row) + '\r\n').join('');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-usage-'));
  const folder = path.join(root, 'sessions', '2026', '12', '08');
  const archived = path.join(root, 'archived_sessions');
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(archived);
  const filename = path.join(root, 'usage.sqlite');
  let store = new UsageStore(filename);
  t.after(async () => {
    store.close();
    await fs.rm(root, { force: true, recursive: true });
  });
  return {
    root, folder, archived,
    get store() { return store; },
    adapter: options => new CodexUsageAdapter({ store, roots: [root], ...options }),
    reopen() {
      store.close();
      store = new UsageStore(filename);
    },
    file: name => path.join(folder, 'rollout-' + name + '.jsonl')
  };
}

test('discovery handles Windows, WSL, Linux, macOS and overrides without probing real homes', () => {
  assert.deepEqual(localRoots({ env: {}, home: 'C:\\Users\\Tester', platform: 'win32' }), ['C:\\Users\\Tester\\.codex']);
  assert.deepEqual(localRoots({ env: { CODEX_HOME: '\\\\wsl.localhost\\Ubuntu\\home\\user\\work' }, platform: 'win32' }),
    ['\\\\wsl.localhost\\Ubuntu\\home\\user\\work']);
  assert.deepEqual(localRoots({ env: { CODEX_HOME: '~/.custom' }, home: '/home/user', platform: 'linux' }), ['/home/user/.custom']);
  assert.deepEqual(localRoots({ env: { CODEX_HOME: '/unused', YACHIYO_CODEX_DATA_DIR: '/custom/sessions' },
    home: '/Users/user', platform: 'darwin' }), ['/custom/sessions']);
});

test('imports only rollout logs, resumes from complete byte boundaries and ignores messages and auth files', async t => {
  const fx = await fixture(t);
  const first = token(usage(10), usage(10));
  const second = token(usage(5), usage(15, 11), '2026-12-08T00:16:00+08:00');
  const content = lines(meta('s1', 'model-a'), first, {
    type: 'response_item', payload: { content: 'sensitive token_count text', message: 'sensitive-message' }
  });
  const entry = JSON.stringify(second);
  const log = fx.file('session');
  await fs.writeFile(log, content + entry.slice(0, -4));
  await fs.writeFile(path.join(fx.root, 'auth.json'), lines(meta('never', 'never'), first));
  await fs.writeFile(path.join(fx.folder, 'other.jsonl'), lines(meta('never', 'never'), first));
  assert.equal((await fx.adapter().import()).imported, 1);
  assert.equal((await fx.adapter().import()).bytes, 0);
  assert.equal(fx.store.db.get('SELECT position FROM source_cursors').position, Buffer.byteLength(content));
  fx.reopen();
  await fs.appendFile(log, entry.slice(-4) + '\r\n');
  const result = await fx.adapter().import();
  assert.equal(result.imported, 1);
  assert.equal(result.bytes, Buffer.byteLength(entry + '\r\n'));
  assert.equal((await fx.adapter().import()).imported, 0);
  assert.equal(fx.store.aggregate(query)[0].total_tokens, 15);
  assert.doesNotMatch(JSON.stringify(fx.store.db.all('SELECT * FROM usage_events')), /sensitive|never/);
  assert.equal(await fs.readFile(log, 'utf8'), content + entry + '\r\n');
});

test('increment + snapshot counts once, repeated durable and legacy snapshots share a baseline', async t => {
  const fx = await fixture(t);
  const first = usage(10, 8);
  const next = usage(5, 3);
  const together = { ...usage(15, 11), cached_input_tokens: 4, reasoning_output_tokens: 2 };
  await fs.writeFile(fx.file('mixed'), lines(
    meta('mixed', 'first'), token(first, first), token(first, first),
    context('second'), durable('mixed', 'resp-a', next, together),
    token(next, together, '2026-12-08T00:16:00+08:00'),
    token(null, { ...usage(20, 14), cached_input_tokens: 6, reasoning_output_tokens: 3 }, '2026-12-08T00:17:00+08:00'),
    token(null, usage(6), '2026-12-08T00:18:00+08:00'),
    token(null, { ...usage(24, 16), cached_input_tokens: 8, reasoning_output_tokens: 4 }, '2026-12-08T00:19:00+08:00')
  ));
  assert.equal((await fx.adapter().import()).imported, 4);
  const models = fx.store.aggregate({ ...query, groupBy: 'model' });
  assert.deepEqual(models.map(row => [row.model, row.total_tokens]), [['first', 10], ['second', 14]]);
  assert.equal(models[1].api_attempts, 0);
  assert.equal(models[1].codex_usage_records, 3);
  assert.equal(models[1].reasoning_tokens, 3);
});

test('cumulative-only and incremental-only sessions coexist and keep unknown metrics null', async t => {
  const fx = await fixture(t);
  const stamp = '2026-12-08T00:20:00+08:00';
  await fs.writeFile(fx.file('a'), lines(meta('only-total'), token(null, { total_tokens: 12 }),
    token(null, { total_tokens: 18 }, stamp)));
  await fs.writeFile(fx.file('b'), lines(meta('only-delta', 'model-b'), token(usage(7), null, date, 'event-b'),
    token(usage(7), null, stamp, 'event-b'), token(usage(3), null, stamp)));
  assert.equal((await fx.adapter().import()).imported, 4);
  const totals = fx.store.aggregate({ ...query, source: 'codex', groupBy: 'session' });
  assert.deepEqual(totals.map(row => [row.session_id, row.total_tokens]), [['only-delta', 10], ['only-total', 18]]);
  assert.equal(totals[1].input_tokens, null);
  assert.equal(totals[1].incomplete_usage_records, 2);
  assert.equal(fx.store.aggregate({ ...query, groupBy: 'model' }).find(row => row.model === null).total_tokens, 18);
  const hour = fx.store.aggregate({ ...query, groupBy: 'hour', sessionId: 'only-total' })[0];
  assert.equal(hour.bucket_start, Date.parse('2026-12-07T16:00:00Z'));
  assert.deepEqual(fx.store.aggregate({ ...query, source: 'open_yachiyo' }), []);
});

test('same-file truncation, replacement, Windows-style CRLF and moved archives do not double count', async t => {
  const fx = await fixture(t);
  const log = fx.file('rotate');
  const old = lines(meta('rotate', 'model'), token(usage(10), usage(10)));
  await fs.writeFile(log, old);
  const adapter = fx.adapter();
  await adapter.import();
  await fs.writeFile(log, old.replace('model', 'model2') + lines(
    token(usage(5), usage(15, 11), '2026-12-08T00:16:00+08:00')));
  assert.equal((await adapter.import()).imported, 1);
  await fs.rename(log, path.join(fx.archived, path.basename(log)));
  await fs.writeFile(log, lines(meta('rotate', 'model2'),
    token(usage(5), usage(20, 14), '2026-12-08T00:17:00+08:00')));
  assert.equal((await adapter.import()).imported, 1);
  await fs.truncate(log, 0);
  await adapter.import();
  await fs.writeFile(log, lines(meta('rotate'), token(null, { total_tokens: 25 }, '2026-12-08T00:18:00+08:00')));
  assert.equal((await adapter.import()).imported, 1);
  assert.equal(fx.store.aggregate(query)[0].total_tokens, 25);
});

test('import failure rolls back event IDs, counters and offset; restart safely replays', async t => {
  const fx = await fixture(t);
  await fs.writeFile(fx.file('transaction'), lines(meta('transaction'), token(usage(4), usage(4))));
  fx.store.db.exec(`CREATE TRIGGER fail_cursor BEFORE INSERT ON source_cursors
    BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
  assert.equal((await fx.adapter().import()).errors, 1);
  for (const table of ['usage_events', 'imported_event_ids', 'source_session_state', 'source_cursors']) {
    assert.equal(fx.store.db.get('SELECT COUNT(*) AS n FROM ' + table).n, 0);
  }
  fx.store.db.exec('DROP TRIGGER fail_cursor');
  fx.reopen();
  assert.equal((await fx.adapter().import()).imported, 1);
  assert.equal((await fx.adapter().import()).imported, 0);
  assert.equal(fx.store.aggregate(query)[0].total_tokens, 4);
});

test('v1 SQLite database upgrades without losing existing rows', async t => {
  const fx = await fixture(t);
  const store = fx.store;
  store.record({ event_id: 'legacy1', request_id: 'legacy1', provider: 'openai', source: 'open_yachiyo',
    protocol: 'responses', model: 'mock', attempt: 1, timestamp: Date.parse(date), latency_ms: 5,
    request_kind: 'conversation', status: 'success', total_tokens: 42 });
  store.db.exec('DROP TABLE usage_price_variants; ALTER TABLE usage_events DROP COLUMN billing_endpoint; ALTER TABLE usage_events DROP COLUMN billing_region; ALTER TABLE usage_events DROP COLUMN billing_routing; ALTER TABLE usage_events DROP COLUMN billing_tier; ALTER TABLE usage_events DROP COLUMN billing_cache_policy; DROP TABLE usage_prices; DROP TABLE quota_snapshots; DROP TABLE source_session_state; DROP TABLE imported_event_ids; DROP TABLE source_cursors;' +
    ' DROP INDEX usage_events_source_session_time_idx; PRAGMA user_version = 1;');
  fx.reopen();
  assert.equal(fx.store.db.get('PRAGMA user_version').user_version, 5);
  assert.equal(fx.store.aggregate(query)[0].total_tokens, 42);
  assert.equal(fx.store.aggregate(query)[0].api_attempts, 1);
  await fs.writeFile(fx.file('combined'), lines(meta('combined'), token(usage(4), usage(4))));
  await fx.adapter().import();
  assert.equal(fx.store.aggregate(query)[0].total_tokens, 46);
  assert.equal(fx.store.aggregate(query)[0].avg_attempt_latency_ms, 5);
  assert.equal(fx.store.aggregate({ ...query, source: 'codex' })[0].total_tokens, 4);
});

test('mirrored increment-only and dual-field records count once in either order', async t => {
  const fx = await fixture(t);
  const cumulative = token(usage(5), usage(5), date, 'summary');
  const incremental = token(usage(5), null, date, 'increment');
  await fs.writeFile(fx.file('forward'), lines(meta('forward'), incremental, cumulative));
  await fs.writeFile(fx.file('reverse'), lines(meta('reverse'), cumulative, incremental));
  assert.equal((await fx.adapter().import()).imported, 2);
  assert.deepEqual(fx.store.aggregate({ ...query, groupBy: 'session' }).map(row => row.total_tokens), [5, 5]);
});

test('small scan budgets preserve progress without re-reading completed prefixes', async t => {
  const fx = await fixture(t);
  await fs.writeFile(fx.file('budget'), lines(
    meta('budget'), { type: 'response_item', payload: { content: 'x'.repeat(80000) } },
    token(null, { total_tokens: 7 }),
    ...Array.from({ length: 600 }, () => ({ type: 'response_item', payload: { content: 'x'.repeat(190) } })),
    token(null, { total_tokens: 9 }, '2026-12-08T00:16:00+08:00')
  ));
  const adapter = fx.adapter({ maxBytes: 500 });
  const scans = [];
  for (let index = 0; index < 6; index++) {
    const result = await adapter.import();
    scans.push(result);
    if (!result.has_more) break;
  }
  assert.equal(scans[0].has_more, true);
  assert.equal(scans.at(-1).has_more, false);
  assert.equal(fx.store.aggregate(query)[0].total_tokens, 9);
  assert.equal((await adapter.import()).bytes, 0);
});

test('forked cumulative history starts from a baseline instead of charging inherited tokens', async t => {
  const fx = await fixture(t);
  const first = meta('fork');
  first.payload.forked_from_id = 'parent';
  await fs.writeFile(fx.file('fork'), lines(first, token(null, { total_tokens: 50 }),
    token(null, { total_tokens: 57 }, '2026-12-08T00:16:00+08:00')));
  assert.equal((await fx.adapter().import()).imported, 1);
  const [sum] = fx.store.aggregate({ ...query, source: 'codex', groupBy: 'session' });
  assert.equal(sum.session_id, 'fork');
  assert.equal(sum.total_tokens, 7);
  assert.equal(sum.incomplete_usage_records, 1);
});
