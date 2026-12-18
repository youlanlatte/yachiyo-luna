const test = require('node:test');
const assert = require('node:assert/strict');
const { UsageStore } = require('../../apps/runtime/usage/usageStore');
const { costs, estimate, savePrice, priceBook } = require('../../apps/runtime/usage/priceBook');

test('cached input and reasoning are subsets, and cache writes require a separate rate', () => {
  const row = { input_tokens: 1e6, cached_tokens: 2e5, output_tokens: 1e6, reasoning_tokens: 5e5,
    input: 2, cached_input: 1, output: 4, effective_at: 0 };
  assert.deepEqual(estimate(row), { inputUsd: 1.6, outputUsd: 4, cacheUsd: 0.2, totalUsd: 5.8 });
  assert.equal(estimate({ ...row, cached_tokens: null }).totalUsd, null);
  assert.equal(estimate({ ...row, output_tokens: null }).outputUsd, null);
  assert.equal(estimate({ ...row, cache_write_tokens: 1e5 }).totalUsd, null);
  assert.equal(estimate({ ...row, cache_write_tokens: 1e5, cache_write: 3 }).totalUsd, 5.9);
  assert.equal(estimate({ ...row, cached_tokens: 2e6 }).totalUsd, null);
});

test('price versions match exact provider and model at request time, excluding Codex and logical rows', t => {
  const store = new UsageStore(':memory:');
  t.after(() => store.close());
  const db = store.db;
  const rate = (provider, model, effectiveAt, input) => ({ provider, model, effectiveAt, input, output: 1, cachedInput: 0 });
  for (const draft of [rate('a', 'm', 5, 1), rate('a', 'm', 20, 2), rate('b', 'm', 5, 3), rate('a', 'other', 5, 4)]) savePrice(db, draft);
  assert.throws(() => savePrice(db, rate('a', 'm', 5, 99)), /price_version_exists/);
  function event(timestamp, provider, model, opts = {}) {
    const id = String(timestamp) + provider + model + JSON.stringify(opts);
    store.record({ source: 'open_yachiyo', protocol: 'chat_completions', provider, model, attempt: 1, timestamp,
      event_id: id, request_id: id, request_kind: 'conversation', status: 'success', latency_ms: 0,
      input_tokens: 1e6, output_tokens: 0, cached_tokens: 0, ...opts });
  }
  event(1, 'a', 'm');
  event(10, 'a', 'm');
  event(20, 'a', 'm');
  event(25, 'b', 'm');
  event(26, 'a', 'other');
  event(27, 'a', 'unpriced');
  event(28, 'a', 'm', { source: 'codex' });
  event(29, 'a', 'm', { attempt: 0 });
  const query = { from: 15, to: 40, today: 25, month: 9 };
  const report = costs(db, query);
  assert.equal(report.actualApiBill, null);
  assert.equal(report.subscriptionIncluded, false);
  assert.equal(report.summary.lifetime.totalUsd, 10);
  assert.equal(report.summary.lifetime.unknown, 2);
  assert.equal(report.summary.selected.totalUsd, 9);
  assert.equal(report.summary.today.totalUsd, 7);
  assert.equal(report.summary.month.totalUsd, 10);
  assert.equal(costs(db, { ...query, provider: 'a', model: 'm' }).summary.lifetime.totalUsd, 3);
  assert.equal(costs(db, { ...query, model: 'unpriced' }).summary.selected.totalUsd, null);
  assert.equal(store.aggregate({ from: 0, to: 40 })[0].logical_requests, 1);
});

test('official prices retain source and verification metadata without silently backdating', t => {
  const store = new UsageStore(':memory:');
  t.after(() => store.close());
  const { presets } = priceBook(store.db);
  const preset = presets.find(row => row.vendor === 'openai');
  const draft = { provider: 'configured-openai', model: preset.model, presetVendor: 'openai' };
  assert.throws(() => savePrice(store.db, { ...draft, effectiveAt: 1 }), /invalid_preset_date/);
  savePrice(store.db, { ...draft, effectiveAt: Date.parse('2026-12-08T00:00:00Z') });
  const [saved] = priceBook(store.db).versions;
  assert.equal(saved.cached_input, 0.075);
  assert.equal(saved.source, preset.source);
  assert.equal(saved.verified_at, '2026-12-08');
});

test('context matching respects region, routed vendor, tier, batch, cache policy and context thresholds', () => {
  const { endpointKey, matchPrice } = require('../../apps/runtime/usage/priceMatching');
  const endpoint = 'https://openrouter.ai/api/v1';
  const event = { timestamp: 100, billing_endpoint: endpointKey(endpoint), billing_region: 'eu',
    billing_routing: 'vendor-a', billing_tier: 'batch', billing_cache_policy: '5m', input_tokens: 200000 };
  const p = (key, props) => ({ dimensions_key: key, effective_at: 1, source: 'official', ...props });
  const exact = p('a', { endpoint, region: 'eu', routing: 'vendor-a', tier: 'batch', cachePolicy: '5m', minInput: 200000 });
  const variants = [exact,
    p('other route', { endpoint, region: 'eu', routing: 'vendor-b', tier: 'batch' }),
    p('other region', { endpoint, region: 'us', routing: 'vendor-a', tier: 'batch' }),
    p('other tier', { endpoint, region: 'eu', routing: 'vendor-a', tier: 'standard' }),
    p('short', { endpoint, region: 'eu', routing: 'vendor-a', tier: 'batch', maxInput: 200000 })];
  assert.deepEqual(matchPrice(variants, event), { status: 'Official', price: exact });
  for (const key of ['billing_region', 'billing_routing', 'billing_tier', 'billing_cache_policy', 'input_tokens']) {
    assert.equal(matchPrice(variants, { ...event, [key]: null }).status, 'Unknown');
  }
  const custom = { ...exact, source: 'manual' };
  assert.deepEqual(matchPrice([...variants, custom], event), { price: custom, status: 'Custom' });
  assert.equal(matchPrice([p('generic', {})], event).status, 'Unknown');
  const update = { ...exact, effective_at: 110, effective_until: 120 };
  assert.equal(matchPrice([exact, update], { ...event, timestamp: 109 }).price, exact);
  assert.equal(matchPrice([exact, update], { ...event, timestamp: 110 }).price, update);
  assert.equal(matchPrice([exact, update], { ...event, timestamp: 120 }).status, 'Expired');
});

test('v4 migration preserves existing prices and request-time context with native CNY prices', t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { endpointKey } = require('../../apps/runtime/usage/priceMatching');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yachiyo-price-'));
  const filename = path.join(folder, 'usage.sqlite');
  let store = new UsageStore(filename);
  t.after(() => { store.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  store.db.exec(`DROP TABLE usage_price_variants;
    ALTER TABLE usage_events DROP COLUMN billing_endpoint;
    ALTER TABLE usage_events DROP COLUMN billing_region;
    ALTER TABLE usage_events DROP COLUMN billing_routing;
    ALTER TABLE usage_events DROP COLUMN billing_tier;
    ALTER TABLE usage_events DROP COLUMN billing_cache_policy;
    INSERT INTO usage_prices VALUES ('old','model',1,2,3,0,NULL,'manual',NULL);
    PRAGMA user_version = 4;`);
  store.close();
  store = new UsageStore(filename);
  assert.equal(store.db.get('PRAGMA user_version').user_version, 5);
  assert.equal(priceBook(store.db).versions[0].input, 2);
  const endpoint = 'https://api.example.org/v1';
  savePrice(store.db, { provider: 'p', model: 'm', effectiveAt: 5, endpoint, region: 'cn', tier: 'batch',
    currency: 'CNY', input: 7, output: 0, cachedInput: 0 });
  store.record({ source:'open_yachiyo', protocol:'chat_completions', provider:'p', model:'m',
    event_id:'e', request_id:'r', status:'success', request_kind:'conversation', attempt:1, latency_ms:1,
    timestamp: 10, input_tokens: 1e6, output_tokens: 0, cached_tokens: 0,
    billing_endpoint: endpointKey(endpoint), billing_region:'cn', billing_tier:'batch' });
  const query = { from:0, to:20, today:0, month:0 };
  assert.equal(costs(store.db, query).summary.selected.totalUsd, null);
  const report = costs(store.db, { ...query, usdCny: 7 });
  assert.equal(report.summary.selected.totalUsd, 1);
  assert.deepEqual(report.summary.selected.priceStates, { Custom: 1 });
});
