const { createHash } = require('node:crypto');

const dimensions = ['endpoint', 'region', 'routing', 'tier', 'cachePolicy'];
function endpointKey(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return createHash('sha256').update(url.href.replace(/\/+$/, '')).digest('hex');
  } catch { return null; }
}

function matchesContext(price, event) {
  const values = { ...event, endpoint: event.billing_endpoint, region: event.billing_region,
    routing: event.billing_routing, tier: event.billing_tier, cachePolicy: event.billing_cache_policy };
  let unresolved = false;
  for (const key of dimensions) {
    const expected = key === 'endpoint' && price.endpoint ? endpointKey(price.endpoint) : price[key];
    if (expected == null) continue;
    if (values[key] == null) unresolved = true;
    else if (values[key] !== expected) return 'no';
  }
  if (price.catalogRoute && !price.tier && values.tier && values.tier !== 'standard') return 'no';
  const tokens = event.input_tokens;
  if (price.minInput != null || price.maxInput != null) {
    if (tokens == null) unresolved = true;
    else if ((price.minInput != null && tokens < price.minInput) || (price.maxInput != null && tokens >= price.maxInput)) return 'no';
  }
  return unresolved ? 'maybe' : 'yes';
}

function rank(price) {
  return (price.region || price.endpoint ? 16 : 0) + (price.endpoint ? 1 : 0) +
    (price.routing ? 8 : 0) + (price.tier ? 4 : 0) + (price.cachePolicy ? 2 : 0) +
    (price.minInput != null || price.maxInput != null ? 1 : 0);
}

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const routerRegions = new Map([[OPENROUTER_BASE, 'intl'], ['https://eu.openrouter.ai/api/v1', 'eu'],
  ['https://us.openrouter.ai/api/v1', 'us']].map(([url, region]) => [endpointKey(url), region]));
function openRouterRegion(baseUrl) { return routerRegions.get(endpointKey(baseUrl)) ?? null; }
function openRouterHeaders(baseUrl) {
  return openRouterRegion(baseUrl) ? { 'X-OpenRouter-Metadata': 'enabled' } : {};
}

function matchPrice(versions, event) {
  const latest = new Map();
  for (const price of versions) {
    if (price.effective_at > event.timestamp) continue;
    if ((routerRegions.has(event.billing_endpoint) || event.billing_routing) && !price.routing) continue;
    if (!price.dimensions_key && price.source !== 'manual' &&
        price.source.includes('deepseek.com')) continue;
    const key = JSON.stringify([price.dimensions_key ?? JSON.stringify(Array(7).fill(null)), price.source === 'manual']);
    if (!latest.has(key) || latest.get(key).effective_at < price.effective_at) latest.set(key, price);
  }
  const candidates = [...latest.values()].map(price => ({ price, match: matchesContext(price, event) }))
    .filter(item => item.match !== 'no');
  const active = candidates.filter(({ price }) => price.effective_until == null || event.timestamp < price.effective_until);
  const exact = active.filter(item => item.match === 'yes').sort((a, b) =>
    rank(b.price) - rank(a.price) || Number(b.price.source === 'manual') - Number(a.price.source === 'manual'));
  const best = exact[0]?.price;
  if (active.some(item => item.match === 'maybe' && (!best || rank(item.price) >= rank(best)))) return { status: 'Unknown' };
  if (!best) return { status: candidates.some(item => item.match === 'yes') ? 'Expired' : 'Unknown' };
  // A provider name alone cannot distinguish endpoint variants.
  if (best.catalogRoute && active.some(({ price, match }) =>
      price !== best && price.catalogRoute && (match === 'yes' || price.routing === best.routing))) return { status: 'Unknown' };
  if (exact.slice(1).some(({ price }) => rank(price) === rank(best) &&
      (price.source === 'manual') === (best.source === 'manual'))) return { status: 'Unknown' };
  return { price: best, status: best.source === 'manual' ? 'Custom' : best.dimensions_key ? 'Official' : 'Estimated' };
}

module.exports = { dimensions, endpointKey, matchPrice, OPENROUTER_BASE, openRouterRegion, openRouterHeaders };
