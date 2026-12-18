const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { normalizeWav, asrError } = require('./wav');

const { asrBase, OPENAI_BASE, openAiTranscribe } = require('./cloudAsr');
const { sealProviderKeys, resolveCredential } = require('../config/providerCredentials');

const defaults = { enabled: false, backend: 'whisper', modelPath: '', language: 'auto', device: 'cpu', baseUrl: OPENAI_BASE, model: 'gpt-4o-mini-transcribe',
  deviceId: '', shortcut: 'Alt+KeyV', autoSend: false, cloudTimeoutMs: 45000 };
const engines = {
  whisper: { command: 'whisper-cli', env: 'YACHIYO_WHISPER_CLI' },
  funasr: { command: 'sherpa-onnx-offline', env: 'YACHIYO_SHERPA_ONNX_CLI' }
};
function normalizeConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw asrError('invalid_asr_config');
  const config = Object.fromEntries(Object.keys(defaults).map(key => [key, value[key] ?? defaults[key]]));
  if (typeof config.enabled !== 'boolean' || !Object.hasOwn(engines, config.backend) && !['openai', 'aliyun'].includes(config.backend) ||
      !['auto','zh','ja','en'].includes(config.language) || !['cpu','gpu'].includes(config.device) ||
      typeof config.modelPath !== 'string' || config.modelPath.length > 2048 || /[\x00-\x1f]/.test(config.modelPath) ||
      (config.modelPath && (!path.isAbsolute(config.modelPath) || /^[/\\]{2}/.test(config.modelPath)))) {
    throw asrError('invalid_asr_config');
  }
  if (typeof config.autoSend !== 'boolean' || typeof config.deviceId !== 'string' || !/^[\w-]{0,256}$/.test(config.deviceId) ||
      typeof config.shortcut !== 'string' || !/^(?:Alt|Control|Shift)\+Key[A-Z]$|^$/.test(config.shortcut) ||
      typeof config.model !== 'string' || !/^[\w./-]{1,160}$/.test(config.model) ||
      typeof config.baseUrl !== 'string' || config.baseUrl.length > 2048) throw asrError('invalid_asr_config');
  if (!Number.isInteger(config.cloudTimeoutMs) || config.cloudTimeoutMs < 1000 || config.cloudTimeoutMs > 45000) throw asrError('invalid_asr_config');
  if (config.backend === 'openai') config.baseUrl = asrBase(config.baseUrl);
  return config;
}

async function modelFile(file) {
  try {
    const resolved = await fs.realpath(file);
    if (/^[/\\]{2}/.test(resolved) || !(await fs.stat(resolved)).isFile()) return null;
    return resolved;
  } catch { return null; }
}

function runLocal(executable, args, { signal, cwd, env }) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, windowsHide:true, stdio:['ignore','pipe','ignore'] });
    const chunks = [];
    let size = 0;
    let failed = false;
    const stop = () => { try { child.kill('SIGKILL'); } catch { /* close handles the result */ } };
    signal.addEventListener('abort', stop, { once:true });
    if (signal.aborted) stop();
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 512 * 1024) { failed = true; stop(); }
      else chunks.push(chunk);
    });
    child.on('error', () => { failed = true; });
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (failed || code !== 0 || signal.aborted) reject(asrError('backend_failed'));
      else resolve({ stdout:Buffer.concat(chunks).toString('utf8') });
    });
  });
}

class LocalAsr {
  constructor({ configPath, run = runLocal, env = process.env, timeoutMs = 45000, codec, fetcher = fetch } = {}) {
    this.configPath = configPath;
    this.run = run;
    this.env = env;
    this.codec = codec;
    this.fetcher = fetcher;
    this.timeoutMs = timeoutMs;
    this.shutdown = new AbortController();
  }

  async config() {
    try {
      const raw = JSON.parse(await fs.readFile(this.configPath, 'utf8'));
      return { ...normalizeConfig(raw), ...(raw.secret ? { secret:raw.secret } : {}) };
    }
    catch (error) { if (error.code === 'ENOENT') return { ...defaults }; throw asrError('invalid_asr_config'); }
  }

  async save(input) {
    const config = normalizeConfig(input);
    const previous = await this.config();
    if (input.apiKey !== undefined && (config.backend !== 'openai' || typeof input.apiKey !== 'string' ||
        !/^[\x21-\x7e]{1,512}$/.test(input.apiKey))) throw asrError('invalid_asr_config');
    if (input.apiKey) {
      const sealed = await sealProviderKeys({ providers:{ asr:{ ...this.credential(config), api_key:input.apiKey } } }, this.codec);
      config.secret = { baseUrl:config.baseUrl, ciphertext:sealed.providers.asr.api_key_ciphertext };
    } else if (previous.secret) config.secret = previous.secret;
    const pending = this.configPath + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(pending, JSON.stringify(config, null, 2) + '\n', { flag:'wx', mode:0o600 });
      await fs.rename(pending, this.configPath);
    } finally { await fs.rm(pending, { force:true }); }
    this.job?.abort();
    return this.publicConfig(config);
  }

  credential(config) {
    return { type:'openai_compatible', base_url:config.baseUrl, api_key_ciphertext:config.secret?.baseUrl === config.baseUrl ? config.secret.ciphertext : undefined };
  }

  publicConfig({ secret, ...config }) { return config; }
  revision(config) { return createHash('sha256').update(JSON.stringify(config)).digest('hex'); }

  async initialize(config) {
    const engine = engines[config.backend] || { command:'asr-cli', env:'ASR_CLI' };
    const command = this.env[engine.env] || engine.command;
    if (!path.isAbsolute(command) && path.basename(command) !== command) {
      return { executable:null, model:null, tokens:null, modelAvailable:false };
    }
    const exe = process.platform === 'win32' ? (command.toLowerCase().endsWith('.exe') ? command : command + '.exe') : command;
    // Resolve executable from operator configuration or PATH, never from HTTP.
    const candidates = path.isAbsolute(exe) ? [exe] : (this.env.PATH || this.env.Path || '').split(path.delimiter)
      .filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, exe));
    let executable = null;
    for (const candidate of candidates) {
      const found = await modelFile(candidate);
      if (!found) continue;
      try { await fs.access(found, require('node:fs').constants.X_OK); executable = found; break; } catch { /* Try next PATH entry. */ }
    }
    const model = config.modelPath ? await modelFile(config.modelPath) : null;
    const tokens = config.backend === 'funasr' && model ? await modelFile(path.join(path.dirname(model), 'tokens.txt')) : null;
    return { executable, model, tokens, modelAvailable: Boolean(model && (config.backend === 'whisper' || tokens)) };
  }

  async status(proposed) {
    const config = proposed ? normalizeConfig(proposed) : await this.config();
    const openai = config.backend === 'openai';
    const { executable, modelAvailable } = openai ? {} : await this.initialize(config);
    const credentialStorage = openai && this.credential(config).api_key_ciphertext ? 'encrypted'
      : openai && config.baseUrl === OPENAI_BASE && this.env.YACHIYO_ASR_API_KEY ? 'environment' : 'missing';
    return { config:this.publicConfig(config), revision:this.revision(config), credentialStorage,
      installed:openai || Boolean(executable), modelAvailable:openai ? null : config.backend === 'aliyun' ? null : modelAvailable };
  }

  async transcribe(audio, { signal, revision } = {}) {
    if (this.job) throw asrError('asr_busy');
    const job = new AbortController();
    this.job = job;
    let finish;
    this.pending = new Promise(resolve => { finish = resolve; });
    const jobTimeout = AbortSignal.timeout(this.timeoutMs);
    let timeout = jobTimeout;
    let abort = AbortSignal.any([job.signal, timeout, this.shutdown.signal, ...(signal ? [signal] : [])]);
    let folder;
    try {
      abort.throwIfAborted();
      const config = await this.config();
      if (!config.enabled) throw asrError('asr_disabled');
      const cloud = ['openai','aliyun'].includes(config.backend);
      if ((cloud || revision != null) && revision !== this.revision(config)) throw asrError('asr_config_changed');
      if (cloud) {
        timeout = AbortSignal.timeout(Math.min(this.timeoutMs, config.cloudTimeoutMs));
        abort = AbortSignal.any([abort, timeout]);
      }
      const wav = normalizeWav(audio);
      if (config.backend === 'openai') {
        const key = await resolveCredential('asr', this.credential(config), this.codec) ||
          (config.baseUrl === OPENAI_BASE ? this.env.YACHIYO_ASR_API_KEY : null);
        return await openAiTranscribe(wav, config, key, abort, this.fetcher);
      }
      const { executable, model, tokens, modelAvailable } = await this.initialize(config);
      if (!executable) throw asrError('backend_unavailable');
      if (config.backend !== 'aliyun' && !modelAvailable) throw asrError('model_missing');
      abort.throwIfAborted();
      folder = await fs.mkdtemp(path.join(os.tmpdir(), 'yachiyo-asr-'));
      const input = path.join(folder, 'input.wav');
      const output = path.join(folder, 'result');
      await fs.writeFile(input, wav, { flag:'wx', mode:0o600 });
      const args = config.backend === 'aliyun' ? ['--audio-ref', require('node:url').pathToFileURL(input).href, '--format', 'wav', '--lang', config.language]
        : config.backend === 'whisper'
        ? ['-m', model, '-l', config.language, '-f', input, '-otxt', '-of', output, ...(config.device === 'cpu' ? ['-ng'] : [])]
        : ['--tokens=' + tokens, '--sense-voice-model=' + model, '--sense-voice-language=' + config.language,
          '--provider=' + (config.device === 'gpu' ? 'cuda' : 'cpu'), input];
      const allowed = new Set(['path', 'systemroot', 'windir', 'temp', 'tmp', 'tmpdir', 'ld_library_path', 'dyld_library_path', 'cuda_visible_devices']);
      const env = config.backend === 'aliyun' ? this.env : Object.fromEntries(Object.entries(this.env).filter(([key]) => allowed.has(key.toLowerCase())));
      const { stdout } = await this.run(executable, args, { signal: abort, cwd:folder, env });
      abort.throwIfAborted();
      let text;
      if (config.backend === 'whisper') {
        const file = output + '.txt';
        if ((await fs.stat(file)).size > 256 * 1024) throw asrError('backend_failed');
        text = (await fs.readFile(file, 'utf8')).trim();
      } else if (config.backend === 'aliyun') {
        text = require('../tooling/adapters/asr').__internal.parseAsrResult(stdout).text.trim();
      } else {
        for (const row of String(stdout).split(/\r?\n/)) {
          try {
            const result = JSON.parse(row);
            if (typeof result?.text === 'string') text = result.text.trim();
          } catch { /* Ignore non-result lines. */ }
        }
      }
      if (text === undefined) throw asrError('backend_failed');
      return { text, confidence:null };
    } catch (error) {
      if (abort.aborted) throw asrError((timeout.aborted || jobTimeout.aborted) ? 'asr_timeout' : 'asr_cancelled');
      if (error && typeof error.code === 'string' && error.code === error.message) throw error;
      throw asrError('backend_failed');
    } finally {
      try { if (folder) await fs.rm(folder, { recursive:true, force:true, maxRetries:3, retryDelay:50 }); }
      catch { throw asrError('audio_cleanup_failed'); }
      finally { this.job = null; this.pending = null; finish(); }
    }
  }

  close() { this.shutdown.abort(); }
  whenIdle() { return this.pending; }
}
module.exports = { LocalAsr, defaults, normalizeConfig };
