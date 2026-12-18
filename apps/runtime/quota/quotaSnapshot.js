const { createHash } = require('node:crypto');

const SOURCE = 'codex_app_server';
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const slug = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value) ? value : null;
const label = value => typeof value === 'string' && /^[\p{L}\p{N} ._()+/-]{1,120}$/u.test(value) ? value : null;
const boolean = value => typeof value === 'boolean' ? value : null;
const number = value => Number.isFinite(value) && value >= 0 ? value : null;
const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const amount = value => typeof value === 'string' && /^(?:unlimited|\d{1,24}(?:\.\d{1,16})?)$/.test(value) ? value : null;
const percentage = value => number(value);

function instant(seconds) {
  const value = integer(seconds);
  return value === null || value > 8640000000000 ? null : new Date(value * 1000).toISOString();
}

function windowOf(value) {
  if (!object(value)) return null;
  const usedPercent = percentage(value.usedPercent);
  const windowDurationMins = integer(value.windowDurationMins);
  return {
    usedPercent, remainingPercent: usedPercent === null ? null : Math.max(0, 100 - usedPercent),
    windowDurationMins, resetsAt: instant(value.resetsAt),
    kind: windowDurationMins === 300 ? 'five_hour' : windowDurationMins === 10080 ? 'weekly'
      : windowDurationMins ? 'other' : null
  };
}

function spendOf(value) {
  if (!object(value)) return null;
  return {
    unit: value.unit === 'usd' || value.unit === 'credit' ? value.unit : null,
    limit: amount(value.limit), used: amount(value.used),
    remainingPercent: percentage(value.remainingPercent), resetsAt: instant(value.resetsAt)
  };
}

function accountScope(accountId, userId) {
  if (!accountId) return null;
  return createHash('sha256').update(JSON.stringify([SOURCE, accountId, userId || null])).digest('hex');
}

function accountOf(response) {
  const account = response?.account;
  return {
    authMode: ['chatgpt', 'chatgptAuthTokens', 'apiKey', 'apikey', 'amazonBedrock', 'bedrockApiKey', 'gcp',
      'agentIdentity', 'personalAccessToken'].includes(account?.type) ? account.type : object(account) ? 'unknown' : null,
    planType: slug(account?.planType),
    accountId: slug(account?.accountId ?? response?.accountId),
    userId: slug(response?.userId),
    requiresOpenaiAuth: boolean(response?.requiresOpenaiAuth)
  };
}

function normalizeQuota(response, account, now) {
  const entries = object(response?.rateLimitsByLimitId)
    ? Object.entries(response.rateLimitsByLimitId).filter(([, value]) => object(value) && Object.keys(value).length)
    : [];
  if (!entries.length && object(response?.rateLimits) && Object.keys(response.rateLimits).length) entries.push([null, response.rateLimits]);
  const accountId = slug(response?.accountId);
  const availableCount = integer(response?.rateLimitResetCredits?.availableCount);
  const buckets = entries.map(([key, raw]) => {
    const primary = windowOf(raw.primary);
    const secondary = windowOf(raw.secondary);
    const individualLimit = spendOf(raw.individualLimit);
    const providerSpend = !accountId && individualLimit?.unit === 'usd' && !primary && !secondary &&
      raw.credits == null && raw.planType == null && availableCount === null && response.ordinaryUsageAllowed == null;
    return {
      // The map key is authoritative when supplied; keep the reported ID independently.
      bucketKey: slug(key) ?? slug(raw.limitId),
      limitId: slug(raw.limitId) ?? slug(key),
      limitName: label(raw.limitName), normalModelSlug: slug(raw.normalModelSlug),
      kind: providerSpend ? 'provider_spend' : primary || secondary ? 'subscription' : 'unclassified',
      planType: slug(raw.planType) ?? (providerSpend ? null : account.planType),
      primary, secondary, individualLimit,
      credits: object(raw.credits) ? {
        hasCredits: boolean(raw.credits.hasCredits), unlimited: boolean(raw.credits.unlimited), balance: amount(raw.credits.balance)
      } : null,
      spendControlReached: boolean(raw.spendControlReached),
      rateLimitReachedType: slug(raw.rateLimitReachedType ?? response.rateLimitReachedType)
    };
  });
  if (!buckets.some(bucket => bucket.primary || bucket.secondary || bucket.individualLimit || bucket.credits ||
    bucket.spendControlReached !== null || bucket.rateLimitReachedType !== null || availableCount !== null ||
    boolean(response.ordinaryUsageAllowed) !== null)) {
    return entries.length && entries[0][0] !== null
      ? normalizeQuota({ ...response, rateLimitsByLimitId: null }, account, now) : null;
  }
  return {
    source: SOURCE, capturedAt: new Date(now).toISOString(),
    accountScopeHash: buckets.every(bucket => bucket.kind === 'provider_spend') ? null
      : accountScope(accountId || account.accountId, account.userId),
    ordinaryUsageAllowed: boolean(response.ordinaryUsageAllowed),
    rateLimitResetCredits: object(response.rateLimitResetCredits) ? { availableCount } : null,
    buckets
  };
}

module.exports = { SOURCE, accountOf, accountScope, normalizeQuota };
