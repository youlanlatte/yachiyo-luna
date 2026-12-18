const { resolveProvider, listPresets } = require('./providerRegistry');
const { resolveCredential } = require('./providerCredentials');
const { authorizedBaseUrl } = require('./providerEndpointPolicy');
const { discoverModels } = require('./providerModelCatalog');
const { OpenAIReasoner } = require('../llm/openaiReasoner');

class LlmProviderManager {
  constructor({ store, bus, chatgptPlan, credentialCodec = store.credentialCodec, validateEndpoint = Boolean(store.configPath) }) {
    this.store = store;
    this.bus = bus;
    this.chatgptPlan = chatgptPlan;
    this.credentialCodec = credentialCodec;
    this.validateEndpoint = validateEndpoint;
    this.cacheKey = null;
    this.cachedReasoner = null;
  }

  getActiveProviderSnapshot() {
    const config = this.store.load();
    const activeName = config.active_provider;
    const provider = resolveProvider(config.providers[activeName]);

    if (provider.type === 'tts_dashscope') throw new Error('Select a text provider');
    const resolvedApiKey = provider.api_key || process.env[provider.api_key_env] || null;

    return {
      active_name: activeName,
      provider,
      has_api_key: Boolean(resolvedApiKey || provider.api_key_ciphertext)
    };
  }

  getReasoner() {
    const snapshot = this.getActiveProviderSnapshot();
    const provider = snapshot.provider;
    if(provider.auth_mode==='chatgpt_plan') {
      if(!this.chatgptPlan) throw new Error('chatgpt_plan_unavailable');
      return this.chatgptPlan.credential().then(token=>this.createReasoner(snapshot,token));
    }
    if (this.validateEndpoint) authorizedBaseUrl(provider.base_url);
    if (provider.api_key_ciphertext) {
      return resolveCredential(snapshot.active_name, provider, this.credentialCodec)
        .then(apiKey => this.createReasoner(snapshot, apiKey));
    }
    return this.createReasoner(snapshot, provider.api_key || process.env[provider.api_key_env]);
  }

  createReasoner(snapshot, apiKey) {
    const provider = snapshot.provider;

    if (!apiKey) {
      throw new Error(
        `No API key for provider "${snapshot.active_name}". Configure secure storage or env ${provider.api_key_env}.`
      );
    }

    const maxRetries = Number(
      provider.max_retries !== undefined
        ? provider.max_retries
        : process.env.LLM_REQUEST_MAX_RETRIES
    );
    const retryDelayMs = Number(
      provider.retry_delay_ms !== undefined
        ? provider.retry_delay_ms
        : process.env.LLM_REQUEST_RETRY_DELAY_MS
    );

    const capabilities = Object.hasOwn(provider.model_capabilities || {}, provider.model)
      ? provider.model_capabilities[provider.model] : {};
    const unknownPresetChat = provider.preset && provider.protocol === 'chat_completions' && capabilities.reasoning !== true;
    const reasoningEffort = capabilities.reasoning === false || unknownPresetChat ? undefined : provider.reasoning_effort;
    const key = JSON.stringify({
      name: snapshot.active_name,
      protocol: provider.protocol,
      auth_mode: provider.auth_mode,
      capabilities,
      preset: provider.preset,
      region: provider.region,
      reasoning_effort: reasoningEffort,
      base_url: provider.base_url,
      model: provider.model,
      timeout_ms: provider.timeout_ms || 20000,
      api_key: apiKey,
      max_retries: Number.isFinite(maxRetries) ? maxRetries : undefined,
      retry_delay_ms: Number.isFinite(retryDelayMs) ? retryDelayMs : undefined
    });

    if (this.cacheKey === key && this.cachedReasoner) {
      return this.cachedReasoner;
    }

    let Reasoner = OpenAIReasoner;
    if (provider.type === 'openai_compatible') {
      if (provider.protocol === 'gemini') Reasoner = require('../llm/geminiReasoner').GeminiReasoner;
      if (provider.protocol === 'responses') Reasoner = require('../llm/responsesReasoner').ResponsesReasoner;
      if (provider.protocol === 'anthropic_messages') Reasoner = require('../llm/anthropicReasoner').AnthropicReasoner;
    }
    this.cachedReasoner = new Reasoner({
      apiKey,
      reasoningEffort,
      baseUrl: provider.base_url,
      model: provider.model,
      timeoutMs: Number(provider.timeout_ms) || 20000,
      chatgptPlan:provider.auth_mode==='chatgpt_plan',
      maxRetries: provider.auth_mode==='chatgpt_plan' ? 0 : Number.isFinite(maxRetries) ? maxRetries : undefined,
      retryDelayMs: Number.isFinite(retryDelayMs) ? retryDelayMs : undefined
    });
    this.cachedReasoner.capabilities = capabilities;
    this.cachedReasoner.usageBus = this.bus;
    this.cachedReasoner.usageProvider = snapshot.active_name;
    if(provider.auth_mode==='chatgpt_plan') {
      this.cachedReasoner.usageSource='chatgpt_plan';
      this.cachedReasoner.fetcher=this.chatgptPlan.fetcher;
    }
    const preset = listPresets().find(item => item.preset === provider.preset);
    const region = provider.region ?? preset?.default_region;
    if (preset?.endpoints[region] === this.cachedReasoner.baseUrl) {
      this.cachedReasoner.usageVendor = provider.preset;
      this.cachedReasoner.usageRegion = region;
    }
    this.cacheKey = key;
    return this.cachedReasoner;
  }

  listPresets() {
    return listPresets();
  }

  async listModels(name, { signal } = {}) {
    const config = this.store.load();
    const selected = name ?? config.active_provider;
    if (typeof selected !== 'string' || !Object.hasOwn(config.providers, selected)) throw new Error("Unknown provider");
    const provider = resolveProvider(config.providers[selected]);
    if (provider.type !== 'openai_compatible') throw new Error("Model discovery requires a text provider");
    if(provider.auth_mode==='chatgpt_plan') {
      if(!this.chatgptPlan) return {source:'manual',models:[],reason:'chatgpt_plan_unavailable'};
      try {return {source:'remote',models:await this.chatgptPlan.models(signal),partial:false};}
      catch(error){return {source:'manual',models:[],reason:error.message};}
    }
    let key;
    try {
      key = this.validateEndpoint ? await resolveCredential(selected, provider, this.credentialCodec)
        : provider.api_key || process.env[provider.api_key_env];
    } catch (error) {
      return discoverModels(provider, undefined, signal, error.message);
    }
    return discoverModels(provider, key, signal);
  }

  async testConnection(name, options) {
    const config = this.store.load();
    const selected = name ?? config.active_provider;
    if (typeof selected !== 'string' || !Object.hasOwn(config.providers, selected)) throw new Error('Unknown provider');
    const provider = resolveProvider(config.providers[selected]);
    const result = await this.listModels(selected, options);
    const statuses = { http_401: 'authentication_failed', http_403: 'forbidden', http_404: 'catalog_unavailable',
      http_429: 'rate_limited', http_402: 'insufficient_balance' };
    const model = provider.protocol === 'gemini' ? provider.model.replace(/^models\//, '') : provider.model;
    return {
      catalog: result.source === 'remote' ? 'reachable' : 'unverified',
      status: result.source === 'remote' ? 'catalog_reachable' : statuses[result.reason] || result.reason,
      model: result.source !== 'remote' ? 'unverified' : result.models.some(item => item.id === model) ? 'listed'
        : result.partial ? 'unverified' : 'not_listed',
      inference_verified: false,
      authentication_verified: ['authentication_failed', 'http_401'].includes(result.reason) ? false : null
    };
  }

  loadYaml() {
    return this.store.loadRawYaml();
  }

  getConfig() {
    return this.store.load();
  }

  saveYaml(rawYaml) {
    const config = this.store.saveRawYaml(rawYaml);
    this.cacheKey = null;
    this.cachedReasoner = null;
    return config;
  }

  saveConfig(config) {
    this.store.save(config);
    this.cacheKey = null;
    this.cachedReasoner = null;
    return this.store.load();
  }

  getConfigSummary() {
    const config = this.store.load();
    const activeName = config.active_provider;
    const active = resolveProvider(config.providers[activeName]);
    const hasApiKey = Boolean(active.api_key || active.api_key_ciphertext || process.env[active.api_key_env]);

    return {
      active_provider: activeName,
      providers: Object.keys(config.providers),
      active_model: active.model,
      active_base_url: active.base_url,
      active_type: active.type,
      ...(active.auth_mode ? {active_auth_mode:active.auth_mode}:{}),
      has_api_key: hasApiKey
    };
  }
}

module.exports = { LlmProviderManager };
