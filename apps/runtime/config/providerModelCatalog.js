const { authHeaders } = require('./providerRegistry');

function modelListUrl(provider) {
  const base = new URL(provider.base_url);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('Invalid model list base URL');
  }
  let path = base.pathname.replace(/\/$/, '');
  if (provider.protocol === 'gemini' && !/\/v\d+(?:beta\d*|alpha\d*)?$/.test(path)) path += '/v1beta';
  if (provider.protocol === 'anthropic_messages' && !path.endsWith('/v1')) path += '/v1';
  base.pathname = path + '/models';
  return base;
}

function modelEntry(item, provider) {
  if (provider.protocol === 'gemini' &&
      Array.isArray(item.supportedGenerationMethods) && !item.supportedGenerationMethods.includes('generateContent')) return null;
  const id = provider.protocol === 'gemini' ? item.name?.replace(/^models\//, '') : item.id;
  if (typeof id !== 'string' || !id) return null;
  const capabilities = {};
  // OpenRouter publishes these fields as the model's supported parameter and modality lists.
  if (provider.preset === 'openrouter') {
    if (Array.isArray(item.architecture?.input_modalities)) capabilities.vision = item.architecture.input_modalities.includes('image');
    if (Array.isArray(item.supported_parameters)) {
      capabilities.tool_calling = item.supported_parameters.includes('tools');
      capabilities.reasoning = item.supported_parameters.includes('reasoning_effort');
    }
  }
  return { id, capabilities: { ...capabilities, ...provider.model_capabilities?.[id] } };
}

async function discoverModels(provider, apiKey, signal, skippedReason) {
  const fallback = { source: 'manual', models: [...new Set([provider.model, ...Object.keys(provider.model_capabilities || {})])]
    .map(id => ({ id, capabilities: provider.model_capabilities?.[id] || {} })) };
  if (skippedReason) return { ...fallback, reason: skippedReason };
  if (!apiKey && provider.preset !== 'openrouter') return { ...fallback, reason: 'missing_key' };
  let timeout;
  try {
    const url = modelListUrl(provider);
    timeout = AbortSignal.timeout(Number(provider.timeout_ms) || 20000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const models = new Map();
    for (let page = 0; page < 20; page++) {
      const response = await fetch(url, { headers: authHeaders(provider.protocol, apiKey), redirect: 'error', signal: requestSignal });
      if (!response.ok) {
        let code;
        if ([400, 403, 429].includes(response.status)) {
          try {
            const body = await response.json();
            code = body?.error?.code || body?.code;
          } catch { requestSignal.throwIfAborted(); }
        } else await response.body?.cancel();
        return { ...fallback, reason: ['insufficient_quota', 'INSUFFICIENT_BALANCE', 'insufficient_balance', 'billing_hard_limit_reached',
          'Arrearage', 'AccountOverdue'].includes(code) ? 'insufficient_balance' :
          ['invalid_api_key', 'API_KEY_INVALID', 'authentication_error'].includes(code) ? 'authentication_failed' : 'http_' + response.status };
      }
      const body = await response.json();
      const rows = provider.protocol === 'gemini' ? body.models : body.data;
      if (!Array.isArray(rows)) return { ...fallback, reason: 'invalid_catalog' };
      for (const row of rows) {
        const entry = modelEntry(row, provider);
        if (entry) models.set(entry.id, entry);
      }
      if (provider.protocol === 'gemini' && body.nextPageToken) url.searchParams.set('pageToken', body.nextPageToken);
      else if (provider.protocol === 'anthropic_messages' && body.has_more && body.last_id) url.searchParams.set('after_id', body.last_id);
      else return models.size ? { source: 'remote', models: [...models.values()] } : { ...fallback, reason: 'empty_catalog' };
    }
    return { source: 'remote', models: [...models.values()], partial: true };
  } catch {
    return { ...fallback, reason: signal?.aborted ? 'cancelled' : timeout?.aborted ? 'timeout' : 'network_error' };
  }
}

module.exports = { discoverModels };
