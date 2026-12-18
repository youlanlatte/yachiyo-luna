const { randomUUID } = require('node:crypto');
const { resolveProvider } = require('./providerRegistry');
const { authorizedBaseUrl } = require('./providerEndpointPolicy');

function binding(name, entry) {
  const provider = resolveProvider(entry);
  return JSON.stringify([name, authorizedBaseUrl(provider.base_url),
    provider.type, provider.protocol || 'chat_completions']);
}

function createSafeStorageCodec(safeStorage, platform = process.platform) {
  function ensureAvailable() {
    if (!safeStorage?.isEncryptionAvailable() ||
        (platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend?.()))) {
      throw new Error('secure_storage_unavailable');
    }
  }
  return {
    encrypt(value) {
      ensureAvailable();
      try { return safeStorage.encryptString(value).toString('base64'); }
      catch { throw new Error('secure_storage_encrypt_failed'); }
    },
    decrypt(value) {
      ensureAvailable();
      try { return safeStorage.decryptString(Buffer.from(value, 'base64')); }
      catch { throw new Error('secure_storage_decrypt_failed'); }
    }
  };
}

function createChildCredentialCodec(channel) {
  return Object.fromEntries(['encrypt', 'decrypt'].map(operation => [operation, value => new Promise((resolve, reject) => {
    if (!channel.connected || typeof channel.send !== 'function') return reject(new Error('secure_storage_unavailable'));
    const id = randomUUID();
    function finish(error, result) {
      clearTimeout(timer);
      channel.off('message', onMessage);
      if (error) reject(new Error(error));
      else resolve(result);
    }
    function onMessage(message) {
      if (message?.kind === 'provider-credential-result' && message.id === id) finish(message.error, message.result);
    }
    const timer = setTimeout(() => finish('secure_storage_unavailable'), 3000);
    channel.on('message', onMessage);
    try {
      channel.send({ kind: 'provider-credential', id, operation, value }, error => {
        if (error) finish('secure_storage_unavailable');
      });
    } catch { finish('secure_storage_unavailable'); }
  })]));
}

async function sealProviderKeys(config, codec) {
  const next = structuredClone(config);
  for (const [name, provider] of Object.entries(next.providers)) {
    if (provider.type === 'tts_dashscope' || !provider.api_key) continue;
    if (!codec) throw new Error('secure_storage_unavailable');
    const target = binding(name, provider);
    const clear = JSON.stringify({ target, key: provider.api_key });
    const ciphertext = await codec.encrypt(clear);
    if (await codec.decrypt(ciphertext) !== clear) throw new Error('secure_storage_verification_failed');
    provider.api_key_ciphertext = ciphertext;
    delete provider.api_key;
  }
  return next;
}

async function resolveCredential(name, provider, codec) {
  if (provider.api_key || provider.api_key_ciphertext || process.env[provider.api_key_env]) {
    authorizedBaseUrl(provider.base_url);
  }
  if (provider.api_key) return provider.api_key;
  if (provider.api_key_ciphertext) {
    let decoded;
    try { decoded = JSON.parse(await codec.decrypt(provider.api_key_ciphertext)); }
    catch { throw new Error('secure_storage_key_unavailable'); }
    if (decoded.target !== binding(name, provider) || typeof decoded.key !== 'string' || !decoded.key) {
      throw new Error('credential_endpoint_mismatch');
    }
    return decoded.key;
  }
  return process.env[provider.api_key_env];
}

function redactProviderConfig(config, { status = false } = {}) {
  return { ...config, providers: Object.fromEntries(Object.entries(config.providers).map(([name, entry]) => {
    const { api_key, api_key_ciphertext, ...provider } = entry;
    if (status) {
      const environment = Boolean(process.env[resolveProvider(provider).api_key_env]);
      provider.has_api_key = Boolean(api_key || api_key_ciphertext || environment);
      provider.credential_storage = api_key_ciphertext ? 'encrypted' : api_key ? 'legacy' : environment ? 'environment' : 'missing';
    }
    return [name, provider];
  })) };
}

module.exports = { binding, createSafeStorageCodec, createChildCredentialCodec, sealProviderKeys, resolveCredential, redactProviderConfig };
