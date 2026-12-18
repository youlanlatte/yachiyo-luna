const presets = {
  openai: { key: 'OPENAI_API_KEY', endpoints: { intl: 'https://api.openai.com/v1' } },
  anthropic: { key: 'ANTHROPIC_API_KEY', protocol: 'anthropic_messages',
    endpoints: { intl: 'https://api.anthropic.com/v1' } },
  gemini: { key: 'GEMINI_API_KEY', protocol: 'gemini',
    endpoints: { intl: 'https://generativelanguage.googleapis.com/v1beta' } },
  deepseek: { key: 'DEEPSEEK_API_KEY', endpoints: { intl: 'https://api.deepseek.com' } },
  qwen: { key: 'DASHSCOPE_API_KEY', endpoints: {
    intl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', cn: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  } },
  kimi: { key: 'MOONSHOT_API_KEY', endpoints: { intl: 'https://api.moonshot.ai/v1', cn: 'https://api.moonshot.cn/v1' } },
  glm: { key: 'ZAI_API_KEY', endpoints: { intl: 'https://api.z.ai/api/paas/v4', cn: 'https://open.bigmodel.cn/api/paas/v4' } },
  minimax: { key: 'MINIMAX_API_KEY', endpoints: { intl: 'https://api.minimax.io/v1', cn: 'https://api.minimax.cn/v1' } },
  doubao: { key: 'ARK_API_KEY', endpoints: { cn: 'https://ark.cn-beijing.volces.com/api/v3', intl: 'https://ark.ap-southeast.bytepluses.com/api/v3' } },
  openrouter: { key: 'OPENROUTER_API_KEY', endpoints: { intl: 'https://openrouter.ai/api/v1' } },
  xai: { key: 'XAI_API_KEY', endpoints: { intl: 'https://api.x.ai/v1', us: 'https://us.api.x.ai/v1' } },
  stepfun: { key: 'STEPFUN_API_KEY', endpoints: { intl: 'https://api.stepfun.ai/v1', cn: 'https://api.stepfun.com/v1' } }
};

function authHeaders(protocol, key) {
  if (protocol === 'anthropic_messages') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (protocol === 'gemini') return { 'x-goog-api-key': key };
  return key ? { Authorization: 'Bearer ' + key } : {};
}

function resolveProvider(provider) {
  if (provider.preset === undefined) {
    if (provider.region !== undefined) throw new Error('Provider region requires a preset');
    return provider;
  }
  if (provider.type !== undefined && provider.type !== 'openai_compatible') throw new Error('Preset requires a text provider');
  if (!Object.hasOwn(presets, provider.preset)) throw new Error('Unknown provider preset');
  const preset = presets[provider.preset];
  const region = provider.region ?? Object.keys(preset.endpoints)[0];
  if (!Object.hasOwn(preset.endpoints, region)) throw new Error('Unsupported provider region');
  return {
    type: 'openai_compatible', protocol: preset.protocol || 'chat_completions',
    base_url: preset.endpoints[region], api_key_env: preset.key, ...provider
  };
}

function listPresets() {
  return Object.keys(presets).map(preset => {
    const provider = resolveProvider({ preset });
    return {
      preset, protocol: provider.protocol, api_key_env: provider.api_key_env,
      auth_header: Object.keys(authHeaders(provider.protocol, 'key'))[0],
      default_region: Object.keys(presets[preset].endpoints)[0],
      endpoints: { ...presets[preset].endpoints }
    };
  });
}

module.exports = { resolveProvider, listPresets, authHeaders };
