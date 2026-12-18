const { OPENROUTER_BASE } = require('./priceMatching');

const modelsUrl = OPENROUTER_BASE + '/models';
const catalogKey = 'openrouter_catalog';
const maxAge = 24 * 60 * 60 * 1000;
const retryDelay = 15_000;
const pending = new Map();
let nextRefresh = 0;

// The four token prices are USD per token in the API.
const tokenFields = { input: 'prompt', output: 'completion', cached_input: 'input_cache_read', cache_write: 'input_cache_write' };
function rate(value) {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseRates(pricing) {
  if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) throw new Error('invalid_catalog');
  const rates = Object.fromEntries(Object.entries(tokenFields).map(([key, field]) => {
    const value = rate(pricing[field]);
    return [key, value !== null && value <= Number.MAX_VALUE / 1e6 ? value * 1e6 : null];
  }));
  // Preserve other published charges in their original units. They cannot
  // safely be priced from the four text token counters.
  const other = {};
  for (const key of Object.keys(pricing).sort()) {
    if (!/^[a-z][a-z0-9_]{0,60}$/.test(key) || key === 'discount' || Object.values(tokenFields).includes(key)) continue;
    const value = rate(pricing[key]);
    if (value !== null) other[key] = value;
  }
  return { ...rates, other, discount: rate(pricing.discount) };
}

function scope(provider, model) {
  if (typeof provider !== 'string' || provider.length > 160 || !provider || provider.trim() !== provider ||
      /[\x00-\x1f]/.test(provider) || typeof model !== 'string' || model.length > 160 ||
      !/^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.:-]*$/i.test(model)) throw new TypeError('invalid_catalog_scope');
  return [provider, model];
}

function readCatalog(db, provider, model) {
  return db.get(`SELECT * FROM usage_price_variants WHERE provider=? AND model=? AND dimensions_key=?
    ORDER BY effective_at DESC LIMIT 1`, [...scope(provider, model), catalogKey]);
}

function catalogStatus(db, provider, model, now = Date.now()) {
  const row = readCatalog(db, provider, model);
  if (!row) return { status: 'unavailable', updatedAt: null };
  const updatedAt = Date.parse(row.verified_at);
  return { status: now - updatedAt >= maxAge ? 'stale' : 'available', updatedAt, ...JSON.parse(row.dimensions) };
}

function catalogPrices(row) {
  const { dimensions, ...version } = row;
  const { routes } = JSON.parse(dimensions);
  return routes.map(({ providerName, tag, serviceTier, rates }, index) => ({
    ...version, ...rates,
    endpoint: OPENROUTER_BASE, routing: providerName, tier: serviceTier,
    dimensions_key: JSON.stringify([catalogKey, providerName, tag, serviceTier, index]),
    catalogRoute: true, routeTag: tag
  }));
}

function persistCatalog(db, ids, previous, catalog, source, now) {
  const context = JSON.stringify(catalog);
  const verifiedAt = new Date(now).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (previous?.dimensions === context) {
      db.run(`UPDATE usage_price_variants SET verified_at=? WHERE provider=? AND model=? AND
        dimensions_key=? AND effective_at=?`, [verifiedAt, ...ids, catalogKey, previous.effective_at]);
    } else {
      const effectiveAt = Math.max(now, (previous?.effective_at ?? -1) + 1);
      if (previous) db.run(`UPDATE usage_price_variants SET effective_until=? WHERE provider=? AND model=? AND
        dimensions_key=? AND effective_at=?`, [effectiveAt, ...ids, catalogKey, previous.effective_at]);
      db.run(`INSERT INTO usage_price_variants
        (provider,model,effective_at,dimensions_key,dimensions,currency,source,verified_at) VALUES (?,?,?,?,?,'USD',?,?)`,
      [...ids, effectiveAt, catalogKey, context, source, verifiedAt]);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function getData(url, fetchImpl, signal) {
  const response = await fetchImpl(url, { redirect: 'error', signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('catalog_http_error');
  }
  return (await response.json())?.data;
}

function refreshCatalog(db, provider, model, { fetchImpl = fetch, clock = Date.now, throttle = true } = {}) {
  const ids = scope(provider, model);
  const key = JSON.stringify(ids);
  if (pending.has(key)) return pending.get(key);
  const now = clock();
  if (throttle && (pending.size || now < nextRefresh)) {
    return Promise.resolve({ ...catalogStatus(db, ...ids, now), refreshError: 'rate_limited' });
  }
  if (throttle) nextRefresh = now + retryDelay;
  const url = modelsUrl + '/' + model.split('/').map(encodeURIComponent).join('/') + '/endpoints';
  const task = (async () => {
    try {
      const signal = AbortSignal.timeout(12_000);
      const [models, details] = await Promise.all([getData(modelsUrl, fetchImpl, signal), getData(url, fetchImpl, signal)]);
      const entry = Array.isArray(models) && models.find(item => item?.id === model);
      if (!entry || details?.id !== model || !Array.isArray(details.endpoints)) throw new Error('invalid_catalog');
      const routes = details.endpoints.map(item => {
        if ((item?.model_id != null && item.model_id !== model) ||
            typeof item?.provider_name !== 'string' || !/^[a-z0-9][a-z0-9 _./-]{0,79}$/i.test(item.provider_name) ||
            typeof item.tag !== 'string' || !/^[a-z0-9][a-z0-9_./-]{0,159}$/i.test(item.tag)) throw new Error('invalid_route');
        return { providerName: item.provider_name, tag: item.tag,
          serviceTier: typeof item.service_tier === 'string' && /^[a-z0-9_-]{1,40}$/i.test(item.service_tier) ? item.service_tier : null,
          rates: parseRates(item.pricing) };
      }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      const catalog = { modelRates: parseRates(entry.pricing), routes };
      const updated = clock();
      persistCatalog(db, ids, readCatalog(db, ...ids), catalog, url, updated);
      return catalogStatus(db, ...ids, updated);
    } catch {
      const cached = catalogStatus(db, ...ids, clock());
      return { ...cached, status: cached.updatedAt === null ? 'unavailable' : 'stale', refreshError: 'catalog_refresh_failed' };
    }
  })().finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

module.exports = { catalogKey, catalogPrices, catalogStatus, refreshCatalog };
