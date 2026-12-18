const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { UsageStore } = require('../../apps/runtime/usage/usageStore');
const { CodexQuotaClient, findCodex } = require('../../apps/runtime/quota/codexQuotaClient');
const { CodexQuotaMonitor } = require('../../apps/runtime/quota/codexQuotaMonitor');
const { normalizeQuota } = require('../../apps/runtime/quota/quotaSnapshot');

const start = 1796700000000;
const account = (id = 'workspace-1') => ({
  account: { type: 'chatgpt', accountId: id, email: 'private@example.com', planType: 'pro' },
  userId: 'user-1', requiresOpenaiAuth: true
});
const primary = { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1796800000 };
const secondary = { usedPercent: 70, windowDurationMins: 300, resetsAt: 1796710000 };
function response(id = 'workspace-1', percent = 20) {
  return {
    accountId: id, ordinaryUsageAllowed: false, rateLimitResetCredits: { availableCount: 0, credits: [{ id: 'private-credit' }] },
    rateLimits: { limitId: 'legacy', primary },
    rateLimitsByLimitId: {
      codex: { limitId: 'codex', limitName: 'Codex', primary: { ...primary, usedPercent: percent }, secondary,
        credits: { hasCredits: false, unlimited: false, balance: '0.00' }, rateLimitReachedType: 'rate_limit_reached' },
      extra: { limitId: 'extra', normalModelSlug: 'model-a',
        primary: { usedPercent: null, windowDurationMins: 60, resetsAt: null }, spendControlReached: false }
    }
  };
}

function processClient(t, fixture, { timeoutMs = 1000 } = {}) {
  let children = 0;
  const env = { ...process.env, CODEX_HOME: 'C:\\Synthetic Codex Home' };
  const client = new CodexQuotaClient({
    env, timeoutMs, resolveCli: () => 'C:\\Synthetic Tools\\codex.exe',
    spawnProcess(executable, args, settings) {
      assert.equal(executable, 'C:\\Synthetic Tools\\codex.exe');
      assert.deepEqual(args, ['app-server', '--listen', 'stdio://']);
      assert.equal(settings.shell, false);
      assert.equal(settings.env.CODEX_HOME, env.CODEX_HOME);
      return spawn(process.execPath, ['-e', fixture, String(++children)], settings);
    }
  });
  t.after(() => client.stop());
  return { client, count: () => children };
}

test('real mock stdio child handshakes once, matches out-of-order replies and refuses server requests', async t => {
  const { client, count } = processClient(t, `
    const rl = require('node:readline').createInterface({input: process.stdin});
    const send = value => process.stdout.write(JSON.stringify(value) + '\\r\\n');
    let phase = 0, first;
    process.stderr.write('non-protocol stderr');
    rl.on('line', line => {
      const req = JSON.parse(line);
      if (req.id === 'server-id') {
        if (req.error?.code !== -32601) process.exit(9);
        return;
      }
      if (req.method === 'initialize' && phase === 0 &&
          req.params.clientInfo.name === 'yachiyo-luna' && req.params.clientInfo.title === 'Yachiyo Luna' &&
          req.params.clientInfo.version && !req.params.capabilities) {
        phase = 1;
        send({id: req.id, result: {}});
      } else if (req.method === 'initialized' && phase === 1 && !Object.hasOwn(req, 'id')) {
        phase = 2;
        send({id: 'server-id', method: 'account/chatgptAuthTokens/refresh'});
      } else if (req.method === 'account/read' && req.params.refreshToken === false && phase === 2) {
        first = req.id;
      } else if (req.method === 'account/rateLimits/read' && phase === 2 && first) {
        send({id: 9999, result: 'ignore'});
        send({method: 'account/rateLimits/updated', params: {rateLimits: {}}});
        send({id: req.id, result: 'limits'});
        send({id: first, result: 'account'});
      } else process.exit(4);
    });
  `);
  const notifications = [];
  client.on('notification', method => notifications.push(method));
  assert.deepEqual(await Promise.all([client.readAccount(), client.readRateLimits()]), ['account', 'limits']);
  assert.equal(count(), 1);
  assert.deepEqual(notifications, ['account/rateLimits/updated']);
});

test('timeout kills the child, late replies cannot complete newer requests, and retries reconnect', async t => {
  const { client, count } = processClient(t, `
    const rl = require('node:readline').createInterface({input: process.stdin});
    rl.on('line', line => {
      const req = JSON.parse(line);
      if (req.method === 'initialize' || (req.method === 'account/read' && process.argv[1] === '2')) {
        console.log(JSON.stringify({id: req.id, result: {}}));
      }
    });`, { timeoutMs: 220 });
  await assert.rejects(client.readAccount(), { code: 'timeout' });
  await client.readAccount();
  assert.equal(count(), 2);
});

test('unexpected exit and older RPC failures are sanitized', async t => {
  const { client } = processClient(t, `
    require('node:readline').createInterface({input: process.stdin}).on('line', line => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') console.log(JSON.stringify({id: req.id, result: {}}));
      if (req.method === 'account/rateLimits/read') console.log(JSON.stringify({id: req.id,
        error: {code: -32601, message: 'private@example.com'}}));
      if (req.method === 'account/read') process.exit(2);
    });`);
  await assert.rejects(client.readRateLimits(), { message: 'rpc_unsupported' });
  await assert.rejects(client.readAccount(), { code: 'app_server_exited' });
});

test('normalizes multi-bucket and legacy windows, reset times, unknowns and provider USD quotas', () => {
  assert.equal(normalizeQuota({}, {}, start), null);
  assert.equal(normalizeQuota({ rateLimitsByLimitId: { empty: { limitId: 'empty' } } }, {}, start), null);
  const snapshot = normalizeQuota(response(), { planType: 'pro', userId: 'user-1' }, start);
  assert.equal(snapshot.buckets.length, 2);
  const [main, extra] = snapshot.buckets;
  assert.equal(main.primary.kind, 'weekly');
  assert.equal(main.primary.remainingPercent, 80);
  assert.equal(main.secondary.kind, 'five_hour');
  assert.equal(main.secondary.resetsAt, new Date(secondary.resetsAt * 1000).toISOString());
  assert.equal(extra.primary.kind, 'other');
  assert.equal(extra.primary.usedPercent, null);
  assert.equal(extra.primary.remainingPercent, null);
  assert.equal(extra.primary.resetsAt, null);
  assert.equal(extra.secondary, null);
  assert.equal(extra.normalModelSlug, 'model-a');
  assert.equal(snapshot.ordinaryUsageAllowed, false);
  assert.deepEqual(snapshot.rateLimitResetCredits, { availableCount: 0 });
  assert.doesNotMatch(JSON.stringify(snapshot), /workspace-1|private-credit/);
  const legacy = normalizeQuota({ rateLimitsByLimitId: { invalid: null },
    rateLimits: { limitId: 'old', primary } }, {}, start);
  assert.equal(legacy.buckets[0].limitId, 'old');
  assert.equal(legacy.accountScopeHash, null);
  const usd = normalizeQuota({ rateLimits: { limitId: 'custom', individualLimit: {
    unit: 'usd', limit: '100.00', used: '24.79', remainingPercent: 75, resetsAt: 1796800000
  }, spendControlReached: false } }, {}, start);
  assert.equal(usd.buckets[0].kind, 'provider_spend');
  assert.equal(usd.buckets[0].individualLimit.used, '24.79');
  assert.equal(usd.buckets[0].primary, null);
});

function monitorFixture(t, { pollMs = 60000, ...options } = {}) {
  const store = new UsageStore(':memory:');
  const client = new EventEmitter();
  let now = start;
  const calls = [];
  client.account = account();
  client.limits = response();
  client.readAccount = async () => { calls.push('account/read'); return client.account; };
  client.readRateLimits = async () => {
    calls.push('account/rateLimits/read');
    if (client.limits instanceof Error) throw client.limits;
    return client.limits;
  };
  client.stop = async () => {};
  const monitor = new CodexQuotaMonitor({ client, store, now: () => now, debounceMs: 5, minRefreshMs: 0,
    retryMs: 40, pollMs, ...options });
  t.after(async () => { await monitor.stop(); store.close(); });
  return { client, store, monitor, calls, move: ms => { now += ms; } };
}

test('history deduplicates each bucket, filters by time and never mixes account scopes', async t => {
  const { client, store, monitor, move } = monitorFixture(t);
  assert.equal((await monitor.refresh()).status, 'available');
  move(100);
  await monitor.refresh();
  assert.equal(monitor.history().length, 2);
  client.limits = response('workspace-1', 30);
  move(100);
  await monitor.refresh();
  assert.equal(monitor.history().length, 3);
  assert.equal(monitor.history({ from: start + 100, limitId: 'codex' })[0].bucket.primary.usedPercent, 30);
  client.emit('notification', 'account/updated', { email: 'private@example.com' });
  assert.equal(monitor.current().snapshot, null);
  assert.deepEqual(monitor.history(), []);
  client.account = account('workspace-2');
  client.limits = response('workspace-2', 40);
  await monitor.refresh();
  assert.equal(monitor.history({ limitId: 'codex' })[0].bucket.primary.usedPercent, 40);
  assert.equal(store.db.get('SELECT COUNT(*) AS n FROM quota_snapshots').n, 5);
  assert.doesNotMatch(JSON.stringify(store.db.all('SELECT * FROM quota_snapshots')), /workspace-[12]|private@example|private-credit/);
});

test('sparse update notifications debounce to one full read', async t => {
  const { client, monitor, calls } = monitorFixture(t);
  await monitor.refresh();
  client.limits = response('workspace-1', 61);
  for (let i = 0; i < 5; i++) client.emit('notification', 'account/rateLimits/updated', { rateLimits: {} });
  for (let i = 0; i < 30 && calls.length < 4; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(calls, ['account/read', 'account/rateLimits/read', 'account/read', 'account/rateLimits/read']);
  assert.equal(monitor.current().snapshot.buckets[0].primary.usedPercent, 61);
});

test('backoff, auth expiry, unsupported auth, and disconnected identities stay distinct', async t => {
  const { client, monitor, calls, move } = monitorFixture(t);
  await monitor.refresh();
  client.limits = Object.assign(new Error('private'), { code: 'rate_limited' });
  assert.equal((await monitor.refresh()).status, 'stale');
  assert.equal((await monitor.refresh()).status, 'stale');
  assert.equal(calls.length, 4);
  move(40);
  client.account = account('workspace-2');
  assert.equal((await monitor.refresh()).status, 'error');
  assert.equal(monitor.current().snapshot, null);
  move(100);
  client.limits = Object.assign(new Error('private'), { code: 'auth_expired' });
  assert.equal((await monitor.refresh()).status, 'unavailable');
  client.account = { account: { type: 'apiKey' }, requiresOpenaiAuth: true };
  const before = calls.length;
  assert.equal((await monitor.refresh()).status, 'unsupported_auth');
  assert.deepEqual(calls.slice(before), ['account/read']);
  client.account = { account: { type: 'amazonBedrock' }, requiresOpenaiAuth: false };
  assert.equal((await monitor.refresh()).status, 'unsupported_auth');
  client.account = { account: null, requiresOpenaiAuth: true };
  assert.equal((await monitor.refresh()).reason, 'not_signed_in');
});

test('provider spend and missing account IDs stay live without shared anonymous history', async t => {
  const { client, monitor } = monitorFixture(t);
  client.account = { account: null, requiresOpenaiAuth: false };
  client.limits = { rateLimits: { limitId: 'gateway', individualLimit: { unit: 'usd', used: '12.00', limit: 'unlimited' } } };
  const state = await monitor.refresh();
  assert.equal(state.snapshot.buckets[0].kind, 'provider_spend');
  assert.equal(state.historyAvailable, false);
  assert.deepEqual(monitor.history(), []);
  client.limits = response();
  assert.equal((await monitor.refresh()).status, 'unavailable');
});

test('v2 -> v3 migration preserves usage rows and stores historical quota separately', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-quota-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'usage.sqlite');
  let store = new UsageStore(filename);
  store.record({ event_id: 'e', request_id: 'r', source: 'open_yachiyo', model: 'm', provider: 'p',
    protocol: 'responses', request_kind: 'conversation', status: 'success', attempt: 1,
    timestamp: start, latency_ms: 1, total_tokens: 42 });
  store.db.exec('DROP TABLE usage_price_variants; ALTER TABLE usage_events DROP COLUMN billing_endpoint; ALTER TABLE usage_events DROP COLUMN billing_region; ALTER TABLE usage_events DROP COLUMN billing_routing; ALTER TABLE usage_events DROP COLUMN billing_tier; ALTER TABLE usage_events DROP COLUMN billing_cache_policy; DROP TABLE usage_prices; DROP TABLE quota_snapshots; PRAGMA user_version = 2;');
  store.close();
  store = new UsageStore(filename);
  const snapshot = normalizeQuota(response(), {}, start);
  assert.equal(store.recordQuota(snapshot), 2);
  store.close();
  store = new UsageStore(filename);
  try {
    assert.equal(store.db.get('PRAGMA user_version').user_version, 5);
    assert.equal(store.quotaHistory({ accountScopeHash: snapshot.accountScopeHash }).length, 2);
    assert.equal(store.aggregate({ from: start, to: start + 1 })[0].total_tokens, 42);
  } finally { store.close(); }
});

test('CLI discovery handles absent and explicitly invalid paths without starting a shell', () => {
  assert.throws(() => findCodex({ env: {} }), { code: 'cli_not_found' });
  assert.throws(() => findCodex({ env: {}, executable: path.resolve('not-a-real-codex.exe') }), { code: 'cli_path_unusable' });
});

test('account change during a read discards the previous in-flight result', async t => {
  const { client, monitor, store } = monitorFixture(t);
  let resolveOld;
  const old = new Promise(resolve => { resolveOld = resolve; });
  client.readRateLimits = () => old;
  const pending = monitor.refresh();
  await Promise.resolve();
  client.emit('notification', 'account/updated');
  resolveOld(response());
  assert.equal((await pending).reason, 'account_changed');
  assert.equal(store.db.get('SELECT COUNT(*) AS n FROM quota_snapshots').n, 0);
  assert.equal(monitor.current().snapshot, null);
});
