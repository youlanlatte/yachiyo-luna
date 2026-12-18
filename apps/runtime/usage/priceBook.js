const { dimensions, endpointKey, matchPrice } = require('./priceMatching');
const { count } = require('./usageTokens');
const { catalogKey, catalogPrices } = require('./openRouterPrices');

const RATE_FIELDS = ['input', 'output', 'cachedInput', 'cacheWrite'];
const VERIFIED = '2026-12-08';
const basePresets = [
  ['openai', 'gpt-4o-mini', 0.15, 0.60, 0.075, null, 'https://developers.openai.com/api/docs/models/gpt-4o-mini', '标准文本费率'],
  ['openai', 'gpt-4o-mini-2024-07-18', 0.15, 0.60, 0.075, null, 'https://developers.openai.com/api/docs/models/gpt-4o-mini', '标准文本费率'],
  ['anthropic', 'claude-haiku-4-5-20251001', 1, 5, 0.10, null, 'https://platform.claude.com/docs/en/models/haiku-4-5/overview', '标准费率，缓存写入取决于 TTL'],
  ['gemini', 'gemini-2.5-flash-lite', 0.10, 0.40, 0.01, null, 'https://ai.google.dev/gemini-api/docs/pricing', '标准付费文本、图片及视频费率'],
  ['deepseek', 'deepseek-flash', 0.30, 1.20, 0.006, null, 'https://api-docs.deepseek.com/quick_start/pricing/', '高峰公布价等价估算'],
  ['minimax', 'MiniMax-M2.7', 0.30, 1.20, 0.06, 0.375, 'https://platform.minimax.io/subscribe/token-plan?tab=api-enterprise', '国际按量标准费率']
].map(([vendor, model, input, output, cachedInput, cacheWrite, source, note]) =>
  ({ vendor, model, input, output, cachedInput, cacheWrite, source, note, verifiedAt: VERIFIED }));

const contextualPresets = [
  ['gemini','gemini-2.5-flash-lite','https://generativelanguage.googleapis.com/v1beta','batch',0.05,0.20,null,null,'https://ai.google.dev/gemini-api/docs/pricing',{}],
  ['anthropic','claude-haiku-4-5-20251001','https://api.anthropic.com/v1','standard',1,5,0.1,1.25,'https://platform.claude.com/docs/en/models/haiku-4-5/overview',{ cachePolicy:'5m' }],
  ['anthropic','claude-haiku-4-5-20251001','https://api.anthropic.com/v1','standard',1,5,0.1,2,'https://platform.claude.com/docs/en/models/haiku-4-5/overview',{ cachePolicy:'1h' }],
  ['xai','grok-4.6','https://api.x.ai/v1','standard',2,6,0.5,null,'https://docs.x.ai/developers/pricing',{ maxInput:200000, region:'intl' }],
  ['xai','grok-4.6','https://api.x.ai/v1','standard',4,12,1,null,'https://docs.x.ai/developers/pricing',{ minInput:200000, region:'intl' }],
  ['xai','grok-4.6','https://us.api.x.ai/v1','standard',2.2,6.6,0.55,null,'https://docs.x.ai/developers/pricing',{ maxInput:200000, region:'us' }],
  ['xai','grok-4.6','https://us.api.x.ai/v1','standard',4.4,13.2,1.1,null,'https://docs.x.ai/developers/pricing',{ minInput:200000, region:'us' }],
  ['deepseek','deepseek-flash','https://api.deepseek.com','off_peak',0.15,0.60,0.003,null,'https://api-docs.deepseek.com/quick_start/pricing/',{}]
].map(([vendor,model,endpoint,tier,input,output,cachedInput,cacheWrite,source,extra]) =>
  ({ vendor,model,endpoint,tier,input,output,cachedInput,cacheWrite,source,verifiedAt:VERIFIED,...extra }));
const endpoints = {
  openai:'https://api.openai.com/v1', anthropic:'https://api.anthropic.com/v1',
  gemini:'https://generativelanguage.googleapis.com/v1beta', deepseek:'https://api.deepseek.com', minimax:'https://api.minimax.io/v1'
};
const presets = [...basePresets.map(price => ({ ...price, endpoint:endpoints[price.vendor],
  tier:price.vendor === 'deepseek' ? 'peak' : 'standard' })), ...contextualPresets]
  .map((price, index) => ({ currency:'USD', unit:'per_million_tokens', effectiveFrom: Date.parse(VERIFIED+'T00:00:00Z'),
    ...price, id: String(index) }));

const advancedMigration = `
  ALTER TABLE usage_events ADD COLUMN billing_endpoint TEXT;
  ALTER TABLE usage_events ADD COLUMN billing_region TEXT;
  ALTER TABLE usage_events ADD COLUMN billing_routing TEXT;
  ALTER TABLE usage_events ADD COLUMN billing_tier TEXT;
  ALTER TABLE usage_events ADD COLUMN billing_cache_policy TEXT;
  CREATE TABLE usage_price_variants (
    provider TEXT NOT NULL, model TEXT NOT NULL,
    effective_at INTEGER NOT NULL, effective_until INTEGER,
    dimensions_key TEXT NOT NULL, dimensions TEXT NOT NULL,
    currency TEXT NOT NULL, input REAL, output REAL, cached_input REAL, cache_write REAL,
    source TEXT NOT NULL, verified_at TEXT,
    PRIMARY KEY (provider, model, dimensions_key, source, effective_at)
  );
`;

const migration = `
  CREATE TABLE usage_prices (
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    effective_at INTEGER NOT NULL,
    input REAL, output REAL, cached_input REAL, cache_write REAL,
    source TEXT NOT NULL,
    verified_at TEXT,
    PRIMARY KEY (provider, model, effective_at)
  );
`;

function identifier(value) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 &&
    value.length <= 160 && !/[\x00-\x1f]/.test(value);
}

function savePrice(db, draft) {
  if (!draft || !identifier(draft.provider) || !identifier(draft.model) || count(draft.effectiveAt) === null ||
      draft.effectiveAt > 8640000000000000) throw new TypeError('invalid_price');
  let price = draft;
  let source = 'manual';
  let verifiedAt = null;
  if (draft.presetId !== undefined || draft.presetVendor !== undefined) {
    price = presets.find(item => item.model === draft.model && (draft.presetId !== undefined
      ? item.id === draft.presetId : item.vendor === draft.presetVendor));
    if (!price || draft.effectiveAt < Date.parse(price.verifiedAt + 'T00:00:00Z')) throw new TypeError('invalid_preset_date');
    source = price.source;
    verifiedAt = price.verifiedAt;
  }
  const values = RATE_FIELDS.map(key => price[key] ?? null);
  if (values.every(value => value === null) ||
      values.some(value => value !== null && (!Number.isFinite(value) || value < 0 || value > 1000000))) {
    throw new TypeError('invalid_rates');
  }
  const context = Object.fromEntries([...dimensions, 'minInput', 'maxInput'].map(key => [key, price[key] ?? null]));
  const currency = price.currency ?? 'USD';
  const until = draft.effectiveUntil ?? null;
  if (!['USD','CNY'].includes(currency) || (until !== null &&
      (count(until) === null || until <= draft.effectiveAt || until > 8640000000000000)) ||
      dimensions.some(key => context[key] !== null && !identifier(context[key])) ||
      (context.endpoint && !endpointKey(context.endpoint)) ||
      ['minInput','maxInput'].some(key => context[key] !== null && count(context[key]) === null) ||
      (context.maxInput !== null && context.maxInput <= (context.minInput ?? 0))) throw new TypeError('invalid_price_dimensions');
  if (context.endpoint && /(?:^|\.)openrouter\.ai$/.test(new URL(context.endpoint).hostname) && !context.routing) {
    throw new TypeError('routing_required');
  }
  const key = JSON.stringify(Object.values(context).map((value, index) =>
    index === 0 && value ? endpointKey(value) : value));
  const authority = source === 'manual' ? 'manual' : 'official';
  const existing = db.get(`SELECT 1 FROM usage_price_variants WHERE provider=? AND model=? AND
    dimensions_key=? AND effective_at=? AND (CASE WHEN source='manual' THEN 'manual' ELSE 'official' END)=?`,
    [draft.provider, draft.model, key, draft.effectiveAt, authority]);
  if (existing || (source === 'manual' && Object.values(context).every(value => value === null) &&
      db.get("SELECT 1 FROM usage_prices WHERE provider=? AND model=? AND effective_at=? AND source='manual'",
        [draft.provider, draft.model, draft.effectiveAt]))) throw new TypeError('price_version_exists');
  db.run(`INSERT INTO usage_price_variants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [draft.provider, draft.model, draft.effectiveAt, until, key, JSON.stringify(context), currency, ...values, source, verifiedAt]);
}

function versions(db) {
  return [...db.all('SELECT * FROM usage_prices').map(row => ({ ...row, currency:'USD' })),
    ...db.all('SELECT * FROM usage_price_variants').flatMap(row => {
      if (row.dimensions_key === catalogKey) return catalogPrices(row);
      const { dimensions, ...price } = row;
      return [{ ...price, ...JSON.parse(dimensions) }];
    })];
}

function priceBook(db) {
  return {
    currency: 'USD', unit: 'per_million_tokens', presets,
    versions: versions(db).sort((a,b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model) || b.effective_at-a.effective_at)
  };
}

function estimate(row) {
  const input = count(row.input_tokens);
  const output = count(row.output_tokens);
  const cached = count(row.cached_tokens);
  // Anthropic has distinct cache-write pricing. Other rates may explicitly
  // define a write price. An observed write always requires its own rate.
  const writes = count(row.cache_write_tokens) ?? (row.protocol === 'anthropic_messages' || row.cache_write != null ? null : 0);
  const charge = (tokens, rate) => tokens === 0 && row.effective_at != null ? 0
    : tokens === null || rate == null ? null : tokens * rate / 1e6;
  const split = input === 0 || (input !== null && cached !== null && writes !== null && cached + writes <= input);
  const baseInput = count(row.uncached_input_tokens) ?? (split ? input - (cached ?? 0) - (writes ?? 0) : null);
  const inputUsd = charge(baseInput, row.input);
  const cachedUsd = charge(input === 0 ? 0 : cached, row.cached_input);
  const writeUsd = charge(input === 0 ? 0 : writes, row.cache_write);
  const outputUsd = charge(output, row.output);
  const cacheUsd = cachedUsd === null || writeUsd === null ? null : cachedUsd + writeUsd;
  // Supplemental charges can have separate meters, such as image count.
  const unmetered = row.catalogRoute && (row.discount > 0 || Object.values(row.other).some(rate => rate > 0));
  return { inputUsd, outputUsd, cacheUsd,
    totalUsd: unmetered || [inputUsd, outputUsd, cacheUsd].includes(null) ? null : inputUsd + outputUsd + cacheUsd };
}

function costs(db, { from = 0, to, today, month, provider, model, source, sessionId, usdCny } = {}) {
  if ([from, to, today, month].some(value => count(value) === null) || from >= to ||
      today > to || month > to || (usdCny !== undefined && (!Number.isFinite(usdCny) || usdCny <= 0 || usdCny > 1e6)) || [provider, model, sessionId].some(value => value !== undefined && !identifier(value)) ||
      (source !== undefined && !['open_yachiyo', 'claude_code', 'gemini_cli'].includes(source))) {
    throw new TypeError('invalid_cost_query');
  }
  const empty = () => ({ inputUsd: null, outputUsd: null, cacheUsd: null, totalUsd: null, known: 0, unknown: 0, priceStates: {} });
  const summary = { today: empty(), month: empty(), lifetime: empty(), selected: empty() };
  const days = new Map();
  const providers = new Map();
  const models = new Map();
  const filters = [];
  // Preserve the existing default scope. Claude Code estimates are opt-in.
  const selectedSource = source ?? 'open_yachiyo';
  const params = [selectedSource, to];
  for (const [field, value] of Object.entries({ provider, model, session_id: sessionId })) {
    if (value !== undefined) { filters.push('AND e.' + field + ' = ?'); params.push(value); }
  }
  const statement = db.prepare(`SELECT e.timestamp, e.status, e.protocol, e.provider, e.model, e.input_tokens, e.output_tokens,
    e.cached_tokens, e.cache_write_tokens, e.uncached_input_tokens,
    e.billing_endpoint, e.billing_region, e.billing_routing, e.billing_tier, e.billing_cache_policy
    FROM usage_events e
    WHERE e.source=? AND e.attempt>0 AND e.timestamp<? ${filters.join(' ')}`);
  const book = new Map();
  for (const price of versions(db)) {
    const key = JSON.stringify([price.provider, price.model]);
    if (!book.has(key)) book.set(key, []);
    book.get(key).push(price);
  }
  const claudePresets = new Map();
  if (selectedSource === 'claude_code') {
    for (const entry of presets.filter(price => price.vendor === 'anthropic')) {
      if (!claudePresets.has(entry.model)) claudePresets.set(entry.model, []);
      claudePresets.get(entry.model).push({
        ...entry, effective_at: entry.effectiveFrom, cached_input: entry.cachedInput, cache_write: entry.cacheWrite,
        dimensions_key: JSON.stringify([endpointKey(entry.endpoint), null, null, entry.tier, entry.cachePolicy ?? null, null, null])
      });
    }
  }
  function add(bucket, cost) {
    bucket.priceStates[cost.priceStatus] = (bucket.priceStates[cost.priceStatus] ?? 0) + 1;
    bucket[cost.totalUsd === null ? 'unknown' : 'known']++;
    for (const [key, value] of Object.entries(cost)) if (typeof value === 'number') bucket[key] = (bucket[key] ?? 0) + value;
  }
  function addGroup(map, key, dimension, cost) {
    if (!map.has(key)) map.set(key, { ...dimension, ...empty() });
    add(map.get(key), cost);
  }
  try {
    for (const row of statement.iterate(params)) {
      let prices = book.get(JSON.stringify([row.provider, row.model])) || [];
      if (selectedSource === 'claude_code') {
        // The Claude Code view estimates equivalent standard Anthropic list pricing.
        // Never infer the actual account, upstream endpoint or service tier.
        row.billing_endpoint = endpointKey(endpoints.anthropic);
        row.billing_tier = 'standard';
        const applicable = (claudePresets.get(row.model) || []).filter(entry =>
          Boolean(entry.cachePolicy) === (row.cache_write_tokens !== 0));
        prices = [...prices, ...applicable];
      }
      if (selectedSource === 'gemini_cli') {
        // CLI does not record its billing mode. Only explicitly configured,
        // context-independent manual rates can be used as API equivalents.
        prices = row.status === 'success' ? prices.filter(price => price.source === 'manual' &&
          dimensions.every(key => price[key] == null)) : [];
      }
      const { price, status } = matchPrice(prices, row);
      const divisor = price?.currency === 'CNY' ? usdCny : 1;
      const rates = divisor ? { ...price } : {};
      if (divisor) for (const field of ['input','output','cached_input','cache_write']) {
        if (typeof rates[field] === 'number') rates[field] /= divisor;
      }
      const subtotal = estimate({ ...row, ...rates });
      const cost = { ...subtotal, priceStatus: subtotal.totalUsd === null && status !== 'Expired' ? 'Unknown' : status };
      add(summary.lifetime, cost);
      if (row.timestamp >= month) add(summary.month, cost);
      if (row.timestamp >= today) add(summary.today, cost);
      if (row.timestamp < from) continue;
      add(summary.selected, cost);
      const day = Math.floor(row.timestamp / 86400000) * 86400000;
      addGroup(days, day, { day }, cost);
      addGroup(providers, row.provider, { provider: row.provider }, cost);
      addGroup(models, JSON.stringify([row.provider, row.model]), { provider: row.provider, model: row.model }, cost);
    }
  } finally { statement.finalize(); }
  const ranked = group => [...group.values()].sort((a, b) => (b.totalUsd ?? -1) - (a.totalUsd ?? -1));
  return {
    kind: 'api_equivalent_estimate', actualApiBill: null, subscriptionIncluded: false, source: selectedSource,
    summary, days: [...days.values()].sort((a, b) => a.day - b.day),
    providers: ranked(providers), models: ranked(models),
    filters: {
      providers: (provider || model ? [] : db.all('SELECT DISTINCT provider FROM usage_events WHERE source=? AND attempt>0', [selectedSource])).map(row => row.provider),
      models: (provider || model ? [] : db.all("SELECT DISTINCT model FROM usage_events WHERE source=? AND attempt>0 AND model <> ''", [selectedSource])).map(row => row.model)
    }
  };
}

module.exports = { migration, advancedMigration, priceBook, savePrice, estimate, costs };
