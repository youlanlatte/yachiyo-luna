const test = require('node:test');
const assert = require('node:assert/strict');
const { UsageStore } = require('../../apps/runtime/usage/usageStore');
const { estimate, priceBook, savePrice } = require('../../apps/runtime/usage/priceBook');
const { OPENROUTER_BASE, endpointKey, matchPrice, openRouterHeaders } = require('../../apps/runtime/usage/priceMatching');
const { catalogStatus, refreshCatalog } = require('../../apps/runtime/usage/openRouterPrices');
const { trackUsage } = require('../../apps/runtime/usage/trackUsage');

const provider = 'router';
const model = 'publisher/model';
const basePrice = { prompt: '0.000002', completion: '1e-5', input_cache_read: '0.000001', input_cache_write: '0.000003' };
const endpoint = (provider_name, tag, pricing = basePrice, service_tier = null) => ({ provider_name, tag, pricing, service_tier });
const routerEvent = (timestamp, billing_routing = 'Alpha', billing_tier = null, base = OPENROUTER_BASE) =>
  ({ timestamp, billing_endpoint: endpointKey(base), billing_routing, billing_tier });
function fixture(t, routes) {
  const store = new UsageStore(':memory:');
  t.after(() => store.close());
  const { db } = store;
  const state = { now: 1000, routes, error: false, urls: [] };
  const refresh = () => refreshCatalog(db, provider, model, { throttle: false, clock: () => state.now,
    fetchImpl: async (url, options) => {
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal);
      assert.equal(options.headers, undefined);
      state.urls.push(url);
      if (state.error) throw new Error('secret upstream details');
      if (url === OPENROUTER_BASE + '/models') return { ok: true, json: async () => ({ data: [{ id: model, pricing: { prompt: '0' } }] }) };
      assert.equal(url, OPENROUTER_BASE + '/models/publisher/model/endpoints');
      return { ok: true, json: async () => ({ data: { id: model, endpoints: state.routes } }) };
    }
  });
  return { db, state, refresh, match: event => matchPrice(priceBook(db).versions, event) };
}

test('catalog uses both read-only APIs, preserves published units and requires a confirmed matching endpoint', async t => {
  const { db, state, refresh, match } = fixture(t, [endpoint('Alpha', 'alpha'),
    endpoint('Beta', 'beta', { ...basePrice, prompt: '0.000004', request: '0.005' })]);
  assert.equal(catalogStatus(db, provider, model).updatedAt, null);
  const request = refresh();
  assert.equal(refresh(), request);
  const catalog = await request;
  assert.equal(state.urls.length, 2);
  assert.equal(catalog.updatedAt, state.now);
  assert.equal(catalog.modelRates.input, 0);
  assert.equal(match(routerEvent(999)).status, 'Unknown');
  assert.equal(match(routerEvent(1000, null)).status, 'Unknown');
  assert.equal(match(routerEvent(1000, 'Alpha', 'priority')).status, 'Unknown');
  assert.equal(match(routerEvent(1000, 'Alpha', null, 'https://eu.openrouter.ai/api/v1')).status, 'Unknown');
  const { price } = match(routerEvent(1000));
  assert.deepEqual([price.input, price.output, price.cached_input, price.cache_write], [2, 10, 1, 3]);
  const usage = { input_tokens: 1000, output_tokens: 1000, cached_tokens: 200, cache_write_tokens: 100 };
  assert.equal(estimate({ ...usage, ...price }).totalUsd, 0.0119);
  const beta = match(routerEvent(1000, 'Beta')).price;
  assert.equal(beta.other.request, 0.005);
  assert.equal(estimate({ ...usage, ...beta }).totalUsd, null);
  await assert.rejects(async () => refreshCatalog(db, provider, 'a/../../unsafe'), /invalid_catalog_scope/);
});

test('refresh preserves version history and custom rates, retires disappeared routes and retains cache on failure', async t => {
  const { db, state, refresh, match } = fixture(t, [endpoint('Alpha', 'alpha'), endpoint('Beta', 'beta')]);
  await refresh();
  savePrice(db, { provider, model, effectiveAt: 1050, endpoint: OPENROUTER_BASE, routing: 'Alpha', input: 8 });
  state.now = 1100;
  await refresh();
  assert.equal(db.get('SELECT COUNT(*) AS n FROM usage_price_variants').n, 2);
  assert.equal(catalogStatus(db, provider, model, 1100).updatedAt, 1100);
  state.now = 1200;
  state.routes = [endpoint('Alpha', 'alpha', { ...basePrice, prompt: '0.000003' })];
  await refresh();
  assert.equal(match(routerEvent(1000)).price.input, 2);
  assert.equal(match(routerEvent(1200)).price.input, 8);
  assert.equal(match(routerEvent(1100, 'Beta')).price.input, 2);
  assert.equal(match(routerEvent(1200, 'Beta')).status, 'Expired');
  state.now = 1400;
  state.error = true;
  const failure = await refresh();
  assert.equal(failure.status, 'stale');
  assert.equal(failure.updatedAt, 1200);
  assert.equal(failure.routes.length, 1);
  assert.doesNotMatch(JSON.stringify(failure), /secret/);
});

test('provider name cannot select competing variants, and an explicit tier can disambiguate', async t => {
  const { state, refresh, match } = fixture(t, [endpoint('Alpha', 'alpha'), endpoint('Alpha', 'alpha/variant')]);
  await refresh();
  assert.equal(match(routerEvent(1000)).status, 'Unknown');
  state.now = 2000;
  state.routes = [endpoint('Alpha', 'alpha', basePrice, 'standard'), endpoint('Alpha', 'alpha/priority', { ...basePrice, prompt: '0.000006' }, 'priority')];
  await refresh();
  assert.equal(match(routerEvent(2000)).status, 'Unknown');
  assert.equal(match(routerEvent(2000, 'Alpha', 'priority')).price.input, 6);
  assert.equal(match(routerEvent(1000)).status, 'Unknown');
});

test('billing telemetry trusts official endpoint responses and explicit Anthropic cache write TTLs', async () => {
  const events = [];
  async function observe(baseUrl, protocol, observations) {
    await trackUsage({ baseUrl, model, usageBus: { publish(_, event) { events.push(event); } } }, {}, protocol, true, async tracker => {
      const attempt = tracker.startAttempt();
      for (const args of observations) attempt.observe(...args);
      attempt.finish('success', 200);
    });
    return events.at(-2);
  }
  const metadata = { endpoints: { available: [{ provider: 'Ignored' }, { model, provider: 'Alpha', selected: true }] } };
  const region = 'https://us.openrouter.ai/api/v1';
  const confirmed = await observe(region, 'responses', [[{}, { model, service_tier: 'priority', openrouter_metadata: metadata }]]);
  assert.deepEqual([confirmed.billing_region, confirmed.billing_routing, confirmed.billing_tier], ['us', 'Alpha', 'priority']);
  assert.equal((await observe(region, 'chat_completions', [[{}, { provider: 'Alpha' }], [{}, { provider: 'Beta' }]])).billing_routing, null);
  assert.equal((await observe(region, 'responses', [[{}, { model: 'publisher/fallback', openrouter_metadata: metadata }]])).billing_routing, null);
  assert.equal((await observe(region, 'responses', [[{ is_byok: true }, { openrouter_metadata: metadata }]])).billing_routing, null);
  assert.equal((await observe('https://other.example/v1', 'responses', [[{}, { openrouter_metadata: metadata }]])).billing_routing, undefined);
  const cache = (short, long) => [{ cache_creation_input_tokens: short + long,
    cache_creation: { ephemeral_5m_input_tokens: short, ephemeral_1h_input_tokens: long } }];
  assert.equal((await observe('https://api.anthropic.com/v1', 'anthropic_messages', [cache(0, 20)])).billing_cache_policy, '1h');
  assert.equal((await observe('https://api.anthropic.com/v1', 'anthropic_messages', [cache(10, 10)])).billing_cache_policy, null);
  assert.deepEqual(openRouterHeaders(region), { 'X-OpenRouter-Metadata': 'enabled' });
  assert.deepEqual(openRouterHeaders('https://openrouter.ai.example/v1'), {});
});
