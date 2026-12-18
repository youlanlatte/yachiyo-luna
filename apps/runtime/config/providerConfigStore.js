const { randomUUID } = require('node:crypto');
const { createChildCredentialCodec, sealProviderKeys } = require('./providerCredentials');
const { resolveProvider } = require('./providerRegistry');
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');
const { getRuntimePaths } = require('../skills/runtimePaths');

const DEFAULT_CONFIG = {
  active_provider: 'openai',
  providers: {
    openai: {
      type: 'openai_compatible',
      display_name: 'OpenAI',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      api_key_env: 'OPENAI_API_KEY',
      timeout_ms: 20000
    }
  }
};

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const SUPPORTED_TYPES = ['openai_compatible'];

function validateConfig(config) {
  if (!isObject(config)) {
    throw new Error('providers.yaml root must be an object');
  }

  const providers = config.providers;
  const activeProvider = config.active_provider;

  if (!isObject(providers) || Object.keys(providers).length === 0) {
    throw new Error('providers must be a non-empty map');
  }

  if (typeof activeProvider !== 'string' || !activeProvider) {
    throw new Error('active_provider must be a non-empty string');
  }

  if (!providers[activeProvider]) {
    throw new Error(`active_provider not found in providers: ${activeProvider}`);
  }

  for (const [name, entry] of Object.entries(providers)) {
    if (!isObject(entry)) {
      throw new Error(`provider ${name} must be an object`);
    }

    if (entry.type === 'tts_dashscope') continue; // Preserved legacy configuration.
    const provider = resolveProvider(entry);
    const type = provider.type;
    if (!SUPPORTED_TYPES.includes(type)) {
      throw new Error(`provider ${name} type must be one of: ${SUPPORTED_TYPES.join(', ')}`);
    }

    // openai_compatible 需要 base_url + model
    if (type === 'openai_compatible') {
      if (provider.protocol !== undefined && !['chat_completions', 'responses', 'anthropic_messages', 'gemini'].includes(provider.protocol)) {
        throw new Error(`provider ${name} has unsupported protocol`);
      }
      if (provider.reasoning_effort !== undefined &&
          (typeof provider.reasoning_effort !== 'string' || !provider.reasoning_effort.trim())) {
        throw new Error(`provider ${name} reasoning_effort must be a non-empty string`);
      }
      if (typeof provider.base_url !== 'string' || !provider.base_url) {
        throw new Error(`provider ${name} must define base_url`);
      }
      if (provider.model_capabilities !== undefined) {
        if (!isObject(provider.model_capabilities)) throw new Error('model_capabilities must be a map');
        for (const capabilities of Object.values(provider.model_capabilities)) {
          if (!isObject(capabilities) || Object.entries(capabilities).some(([key, value]) =>
            !['vision', 'tool_calling', 'streaming', 'reasoning'].includes(key) || typeof value !== 'boolean')) {
            throw new Error('Model capabilities must use supported boolean fields');
          }
        }
      }
      if (typeof provider.model !== 'string' || !provider.model) {
        throw new Error(`provider ${name} must define model`);
      }
    }

    if (provider.auth_mode==='chatgpt_plan') {
      const { PROVIDER,RESOURCE }=require('./chatgptPlan');
      if(name!==PROVIDER||type!=='openai_compatible'||provider.protocol!=='responses'||provider.base_url!==RESOURCE||
         provider.api_key!==undefined||provider.api_key_env!==undefined||provider.api_key_ciphertext!==undefined||provider.preset!==undefined)
        throw new Error('invalid_chatgpt_plan_config');
      continue;
    }
    const hasInlineKey = typeof provider.api_key === 'string' && provider.api_key.length > 0;
    const hasEnvKey = typeof provider.api_key_env === 'string' && provider.api_key_env.length > 0;
    if (!hasInlineKey && !hasEnvKey && !(typeof provider.api_key_ciphertext === 'string' && provider.api_key_ciphertext)) {
      throw new Error(`provider ${name} must define api_key or api_key_env`);
    }
  }
}

class ProviderConfigStore {
  constructor({ configPath, credentialCodec } = {}) {
    this.credentialCodec = credentialCodec || (process.send ? createChildCredentialCodec(process) : undefined);
    this.configPath = configPath
      || process.env.PROVIDER_CONFIG_PATH
      || path.join(getRuntimePaths().configDir, 'providers.yaml');
    this.ensureExists();
  }

  ensureExists() {
    if (fs.existsSync(this.configPath)) return;
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, YAML.stringify(DEFAULT_CONFIG), 'utf8');
  }

  loadRawYaml() {
    this.ensureExists();
    return fs.readFileSync(this.configPath, 'utf8');
  }

  load() {
    const raw = this.loadRawYaml();
    const parsed = YAML.parse(raw);
    validateConfig(parsed);
    return parsed;
  }

  saveRawYaml(rawYaml) {
    const parsed = YAML.parse(rawYaml);
    validateConfig(parsed);
    fs.writeFileSync(this.configPath, YAML.stringify(parsed), 'utf8');
    return parsed;
  }

  async saveSecure(config, codec = this.credentialCodec, expected = this.loadRawYaml()) {
    validateConfig(config);
    const sealed = await sealProviderKeys(config, codec);
    validateConfig(sealed);
    if (this.loadRawYaml() !== expected) throw new Error('provider_config_changed');
    const temp = this.configPath + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, YAML.stringify(sealed), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, this.configPath);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    return sealed;
  }

  save(config) {
    validateConfig(config);
    fs.writeFileSync(this.configPath, YAML.stringify(config), 'utf8');
  }
}

module.exports = { ProviderConfigStore, validateConfig };
