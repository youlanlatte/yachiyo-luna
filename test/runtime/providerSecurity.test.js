const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProviderConfigStore } = require('../../apps/runtime/config/providerConfigStore');
const { LlmProviderManager } = require('../../apps/runtime/config/llmProviderManager');
const { createSafeStorageCodec, redactProviderConfig, resolveCredential } = require('../../apps/runtime/config/providerCredentials');
const { authorizedBaseUrl } = require('../../apps/runtime/config/providerEndpointPolicy');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-security-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ProviderConfigStore({ configPath: path.join(dir, 'providers.yaml') });
  const config = { active_provider: 'test', providers: {
    test: { preset: 'openai', model: 'mock-model', api_key: 'secret-key', timeout_ms: 25 }
  } };
  store.save(config);
  return { config, store };
}

test('safeStorage rejects unavailable, basic_text and unknown Linux backends', () => {
  for (const backend of ['basic_text','unknown',undefined]) {
    const codec = createSafeStorageCodec({ isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => backend, encryptString: () => assert.fail() }, 'linux');
    assert.throws(() => codec.encrypt('secret'), /secure_storage_unavailable/);
  }
  assert.throws(() => createSafeStorageCodec(undefined, 'win32').encrypt('secret'), /secure_storage_unavailable/);
});

test('migration is atomic and redacts plaintext and ciphertext, and keys are bound to their provider endpoint', async t => {
  const { config, store } = fixture(t);
  const original = store.loadRawYaml();
  await assert.rejects(store.saveSecure(config), /secure_storage_unavailable/);
  assert.equal(store.loadRawYaml(), original);
  const records = new Map();
  const codec = createSafeStorageCodec({
    isEncryptionAvailable: () => true,
    encryptString(value) { const handle = Buffer.from('cipher'); records.set(handle.toString(), value); return handle; },
    decryptString: value => records.get(value.toString())
  }, 'win32');
  const sealed = await store.saveSecure(config, codec);
  assert.doesNotMatch(store.loadRawYaml(), /secret-key/);
  const redacted = redactProviderConfig(sealed, { status: true });
  assert.doesNotMatch(JSON.stringify(redacted), /ciphertext|secret-key/);
  assert.ok(Object.values(redacted.providers).some(entry => entry.credential_storage === 'encrypted' && entry.has_api_key));
  assert.doesNotMatch(JSON.stringify(redactProviderConfig(sealed)), /credential_storage/);
  const manager = new LlmProviderManager({ store, credentialCodec: codec });
  assert.equal((await manager.getReasoner()).apiKey, 'secret-key');
  const provider = { ...sealed.providers.test, base_url: 'https://api.anthropic.com/v1', type: 'openai_compatible' };
  await assert.rejects(resolveCredential('test', provider, codec), /credential_endpoint_mismatch/);
  await assert.rejects(store.saveSecure(config, codec, original), /provider_config_changed/);
  assert.deepEqual(store.load(), sealed);
});

test('custom endpoints require explicit authorization and unsafe URL forms are rejected', () => {
  for (const url of ['http://example.org/v1', 'https://user:secret@api.openai.com/v1', 'https://api.openai.com/v1?k=secret']) {
    assert.throws(() => authorizedBaseUrl(url), /invalid_base_url/);
  }
  assert.throws(() => authorizedBaseUrl('https://untrusted.example/v1'), /not_authorized/);
});

test('connection checks only query catalog and distinguish failures and missing models', async t => {
  const { store } = fixture(t);
  const manager = new LlmProviderManager({ store });
  let reply;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    assert.equal(url.pathname, '/v1/models');
    assert.equal(options.method, undefined);
    assert.equal(options.redirect, 'error');
    return reply(options);
  });
  const cases = [
    [401, {}, 'authentication_failed'], [403, {}, 'forbidden'], [429, {}, 'rate_limited'],
    [402, {}, 'insufficient_balance'], [429, { error: { code: 'insufficient_quota', message: 'secret-key' } }, 'insufficient_balance'],
    [404, {}, 'catalog_unavailable']
  ];
  for (const [status, body, expected] of cases) {
    reply = () => Response.json(body, { status });
    assert.equal((await manager.testConnection()).status, expected);
  }
  reply = () => Response.json({ data: [{ id: 'other-model' }] });
  assert.deepEqual(await manager.testConnection(), {
    catalog: 'reachable', model: 'not_listed', status: 'catalog_reachable',
    inference_verified: false, authentication_verified: null
  });
  reply = () => { throw new Error('secret-key'); };
  assert.equal((await manager.testConnection()).status, 'network_error');
  reply = ({ signal }) => new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('unexpected')), 100);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
  assert.equal((await manager.testConnection()).status, 'timeout');
  const controller = new AbortController();
  const pending = manager.testConnection(undefined, { signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  assert.equal((await pending).status, 'cancelled');
});

test('child credential messages stay on parent IPC and concurrent results stay correlated', async () => {
  const { EventEmitter } = require('node:events');
  const { createChildCredentialCodec } = require('../../apps/runtime/config/providerCredentials');
  const channel = new EventEmitter();
  channel.connected = true;
  const jobs = [];
  channel.send = (message, done) => { jobs.push(message); done(); };
  const first = createChildCredentialCodec(channel).encrypt('first');
  const second = createChildCredentialCodec(channel).decrypt('second');
  assert.notEqual(jobs[0].id, jobs[1].id);
  for (const job of jobs.reverse()) {
    channel.emit('message', { kind: 'provider-credential-result', id: job.id, result: job.value });
  }
  assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
  assert.equal(channel.listenerCount('message'), 0);
});

test('retired speech credentials are preserved without access to the encryption codec', async () => {
  const { sealProviderKeys, redactProviderConfig } = require('../../apps/runtime/config/providerCredentials');
  const legacy = { active_provider: 'text', providers: {
    text: { type: 'openai_compatible', api_key_env: 'OPENAI_API_KEY' },
    oldVoice: { type: 'tts_dashscope', api_key_ciphertext: 'existing-ciphertext' },
    olderVoice: { type: 'tts_dashscope', api_key: 'existing-legacy-key' }
  } };
  assert.deepEqual(await sealProviderKeys(legacy, null), legacy);
  assert.doesNotMatch(JSON.stringify(redactProviderConfig(legacy, { status: true })), /existing-(?:ciphertext|legacy-key)/);
});
