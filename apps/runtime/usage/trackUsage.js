const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { mergeUsage, normalizedUsage } = require('./usageTokens');

const { endpointKey, openRouterRegion } = require('./priceMatching');

const USAGE_TOPIC = 'usage.llm.request';
const NO_ATTEMPT = { observe() {}, finish() {} };

function usageStatus(caller, timedOut = false) {
  if (caller?.aborted) return 'cancelled';
  return timedOut ? 'timeout' : 'error';
}

async function trackUsage(reasoner, options, protocol, streaming, run) {
  const bus = reasoner.usageBus || options.usageBus;
  if (!bus) return run({ startAttempt: () => NO_ATTEMPT });

  const requestId = randomUUID();
  const routerRegion = openRouterRegion(reasoner.baseUrl);
  const metadata = {
    request_id: requestId,
    source: reasoner.usageSource ?? 'open_yachiyo',
    protocol,
    provider: reasoner.usageProvider || protocol,
    model: reasoner.model,
    billing_endpoint: endpointKey(reasoner.baseUrl),
    billing_region: routerRegion ?? reasoner.usageRegion ?? null,
    session_id: options.sessionId ?? null,
    turn_id: options.turnId ?? null,
    request_kind: options.requestKind || 'direct',
    streaming
  };

  function event(attempt) {
    const timestamp = Date.now();
    const start = performance.now();
    let finished = false;
    return (status, counters = {}, httpStatus = null, billing = {}) => {
      if (finished) return;
      finished = true;
      try {
        bus.publish(USAGE_TOPIC, {
          ...metadata, ...billing, event_id: requestId + ':' + attempt, attempt, timestamp,
          latency_ms: Math.round(performance.now() - start), status, http_status: httpStatus,
          ...normalizedUsage(protocol, counters)
        });
      } catch {
        // Telemetry listeners must never interrupt the request.
      }
    };
  }

  const finish = event(0);
  let attemptNumber = 0;
  const tracker = {
    startAttempt() {
      const complete = event(++attemptNumber);
      const counters = {};
      const billing = {};
      const routes = new Set();
      let incompatibleRoute = false;
      return {
        observe(native, response, envelope) {
          const tier = response?.service_tier ?? response?.serviceTier ?? native?.service_tier;
          if (typeof tier === 'string' && /^[a-z0-9_-]{1,40}$/i.test(tier)) billing.billing_tier = tier === 'default' ? 'standard' : tier;
          if (routerRegion) {
            const metadata = response?.openrouter_metadata ?? envelope?.openrouter_metadata;
            const endpoints = metadata?.endpoints?.available;
            const selected = Array.isArray(endpoints) ? endpoints.filter(item => item?.selected === true) : [];
            if (selected.length > 1 || metadata?.is_byok === true || native?.is_byok === true ||
                (response?.model && response.model !== reasoner.model) ||
                (selected[0]?.model && selected[0].model !== reasoner.model)) incompatibleRoute = true;
            for (const route of [response?.provider, envelope?.provider, selected[0]?.provider]) {
              if (typeof route === 'string' && /^[a-z0-9][a-z0-9 _./-]{0,79}$/i.test(route)) routes.add(route);
            }
            billing.billing_routing = !incompatibleRoute && routes.size === 1 ? [...routes][0] : null;
          }
          if (protocol === 'anthropic_messages' && native?.cache_creation) {
            const { ephemeral_5m_input_tokens: short, ephemeral_1h_input_tokens: long } = native.cache_creation;
            const total = native.cache_creation_input_tokens;
            // Only a single, explicitly measured TTL can select one rate.
            billing.billing_cache_policy = Number.isSafeInteger(total) && total > 0
              ? short === total && long === 0 ? '5m' : long === total && short === 0 ? '1h' : null
              : null;
          }
          try { mergeUsage(protocol, counters, native); } catch { /* Ignore invalid telemetry. */ }
        },
        finish: (status, httpStatus) => complete(status, counters, httpStatus, billing)
      };
    }
  };
  try {
    const result = await run(tracker);
    finish('success');
    return result;
  } catch (error) {
    finish(usageStatus(options.signal, error?.name === 'TimeoutError'));
    throw error;
  }
}

module.exports = { USAGE_TOPIC, trackUsage, usageStatus };
