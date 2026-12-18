const test = require('node:test');
const assert = require('node:assert/strict');
const { LlmProviderManager } = require('../../apps/runtime/config/llmProviderManager');
const { listPresets, resolveProvider } = require('../../apps/runtime/config/providerRegistry');
const { validateConfig, ProviderConfigStore } = require('../../apps/runtime/config/providerConfigStore');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fixture = {
  openai: 'api.openai.com', anthropic: 'api.anthropic.com', gemini: 'generativelanguage.googleapis.com',
  deepseek: 'api.deepseek.com', qwen: 'dashscope-intl.aliyuncs.com', kimi: 'api.moonshot.ai',
  glm: 'api.z.ai', minimax: 'api.minimax.io', doubao: 'ark.cn-beijing.volces.com',
  openrouter: 'openrouter.ai', xai: 'api.x.ai', stepfun: 'api.stepfun.ai'
};

test('all vendor presets and regional variants resolve and discover using protocol authentication', async t => {
  assert.deepEqual(listPresets().map(p => p.preset), Object.keys(fixture));
  let current;
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url.hostname, current.hostname);
    assert.match(url.pathname, /\/models$/);
    const { headers } = request;
    if (current.protocol === 'gemini') assert.equal(headers['x-goog-api-key'], 'mock');
    else if (current.protocol === 'anthropic_messages') {
      assert.equal(headers['x-api-key'], 'mock');
      assert.equal(headers['anthropic-version'], '2023-06-01');
    } else assert.equal(headers.Authorization, 'Bearer mock');
    if (current.protocol === 'gemini') {
      return Response.json(url.searchParams.has('pageToken')
        ? { models: [{ name: 'models/next' }] }
        : { models: [{ name: 'models/first', supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'next' });
    }
    return Response.json({ data: [{ id: 'first',
      architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools']
    }] });
  });
  for (const { preset, endpoints, protocol, default_region } of listPresets()) {
    assert.equal(new URL(endpoints[default_region]).hostname, fixture[preset]);
    for (const [region, endpoint] of Object.entries(endpoints)) {
      const config = { active_provider: 'a', providers: { a: { preset, region, model: 'manual', api_key: 'mock' } } };
      validateConfig(config);
      const manager = new LlmProviderManager({ store: { load: () => config } });
      current = { hostname: new URL(endpoint).hostname, protocol };
      assert.equal(manager.getReasoner().baseUrl, endpoint);
      const result = await manager.listModels();
      assert.equal(result.source, 'remote', preset + '/' + region);
      assert.deepEqual(result.models.map(m => m.id), protocol === 'gemini' ? ['first', 'next'] : ['first']);
      if (preset === 'openrouter') assert.deepEqual(result.models[0].capabilities,
        { vision: true, tool_calling: true, reasoning: false });
    }
  }
});

test('catalog errors fall back to manual models and capabilities without exposing error body', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('secret-key', { status: 404 }));
  const provider = { preset: 'qwen', region: 'cn', model: 'private-model', api_key: 'mock',
    base_url: 'http://localhost/v1', model_capabilities: { alt: { streaming: false } } };
  const manager = new LlmProviderManager({ store: { load: () => ({ active_provider: 'a', providers: { a: provider } }) } });
  assert.deepEqual(await manager.listModels(), { source: 'manual', reason: 'http_404',
    models: [{ id: 'private-model', capabilities: {} }, { id: 'alt', capabilities: { streaming: false } }] });
  assert.throws(() => resolveProvider({ preset: 'qwen', region: 'typo' }), /region/);
});

test('disk edits switch provider, model and capabilities without restarting and retain TTS', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-registry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ProviderConfigStore({ configPath: path.join(dir, 'providers.yaml') });
  const config = { active_provider: 'a', providers: {
    a: { preset: 'openai', model: 'first', api_key: 'mock', reasoning_effort: 'medium',
      model_capabilities: { first: { reasoning: true }, second: { reasoning: false, streaming: false } } },
    b: { preset: 'openai', model: 'second', api_key: 'mock' },
    speech: { type: 'tts_dashscope', base_url: 'https://example.com', tts_model: 'speech', tts_voice: 'voice', api_key: 'mock' }
  } };
  store.save(config);
  const manager = new LlmProviderManager({ store });
  const first = manager.getReasoner();
  assert.equal(first.buildPayload({ messages: [] }).reasoning_effort, 'medium');
  config.providers.a.model = 'second';
  store.save(config);
  const second = manager.getReasoner();
  assert.notEqual(first, second);
  assert.equal(second.model, 'second');
  assert.equal(second.buildPayload({ messages: [] }).reasoning_effort, undefined);
  assert.equal(second.capabilities.streaming, false);
  config.active_provider = 'b';
  store.save(config);
  assert.notEqual(manager.getReasoner(), second);
  assert.deepEqual(store.load().providers.speech, config.providers.speech);
});

test('native chat reasoning is only replayed by the original model instance and session', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{
    message: { role: 'assistant', content: 'ok', reasoning_content: 'private' }
  }] }));
  const provider = { preset: 'deepseek', model: 'first', api_key: 'mock' };
  const manager = new LlmProviderManager({ store: { load: () => ({ active_provider: 'a', providers: { a: provider } }) } });
  const reasoner = manager.getReasoner();
  const messages = [{ role: 'user', content: 'hi' }];
  const decision = await reasoner.decide({ messages, sessionId: 's' });
  assert.doesNotMatch(JSON.stringify(decision), /private/);
  messages.push(decision.assistantMessage);
  assert.equal(reasoner.buildPayload({ messages, sessionId: 's' }).messages.at(-1).reasoning_content, 'private');
  assert.equal(reasoner.buildPayload({ messages, sessionId: 'other' }).messages.at(-1).reasoning_content, undefined);
  provider.model = 'second';
  assert.equal(manager.getReasoner().buildPayload({ messages, sessionId: 's' }).messages.at(-1).reasoning_content, undefined);
});
