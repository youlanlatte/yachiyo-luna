const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { StringDecoder } = require('node:string_decoder');
const manifest = require('../../../package.json');

function quotaError(code) {
  return Object.assign(new Error(code), { code });
}

function findCodex({ env = process.env, platform = process.platform, executable = env.YACHIYO_CODEX_CLI } = {}) {
  const windows = platform === 'win32';
  const search = (env.PATH || env.Path || '').split(path.delimiter).filter(directory => path.isAbsolute(directory));
  const candidates = executable ? [path.resolve(executable)] : search.flatMap(directory =>
    windows ? [path.join(directory, 'codex.exe'), path.join(directory, 'codex.cmd')] : [path.join(directory, 'codex')]);
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      if (windows && /\.(?:cmd|bat|ps1)$/i.test(candidate)) {
        // Resolve the official npm shim's native executable, without invoking a shell.
        const arch = process.arch;
        const vendor = [arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'];
        const packages = path.join(path.dirname(candidate), 'node_modules', '@openai');
        const cli = path.join(packages, 'codex');
        for (const root of [path.join(packages, 'codex-win32-' + arch), path.join(cli, 'node_modules', '@openai', 'codex-win32-' + arch), cli]) {
          const binary = path.join(root, 'vendor', ...vendor);
          if (fs.existsSync(binary)) return binary;
        }
        continue;
      }
      if (windows && !/\.exe$/i.test(candidate)) continue;
      fs.accessSync(candidate, windows ? fs.constants.F_OK : fs.constants.X_OK);
      return candidate;
    } catch { /* Check the next PATH entry. */ }
  }
  throw quotaError(executable ? 'cli_path_unusable' : 'cli_not_found');
}

function rpcError(error) {
  const reason = error?.data?.reason;
  const status = Number(error?.data?.status ?? error?.data?.statusCode ?? error?.code);
  // Codex versions may wrap a backend HTTP status in an internal JSON-RPC error.
  // Classify fixed signals here and discard all upstream error text.
  const message = typeof error?.message === 'string' ? error.message : '';
  if (status === -32601 || /(?:unknown method|method not found)/i.test(message)) return quotaError('rpc_unsupported');
  if (status === -32602) return quotaError('invalid_params');
  if (reason === 'usageUnavailable' || /authentication required to read rate limits/i.test(message)) return quotaError('quota_unavailable');
  if (status === 401 || status === 403 || /\b(?:401 Unauthorized|403 Forbidden|token refresh failed)\b/i.test(message)) return quotaError('auth_expired');
  if (status === 429 || /\b429\b/.test(message)) return quotaError('rate_limited');
  if ((status >= 500 && status < 600) || /\b5\d\d\s+(?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b/i.test(message)) return quotaError('upstream_error');
  return quotaError('rpc_error');
}

class CodexQuotaClient extends EventEmitter {
  #connection;
  #starting;
  #requestId = 0;
  #stopped = false;

  constructor({ spawnProcess = spawn, resolveCli = findCodex, timeoutMs = 12000, env = process.env } = {}) {
    super();
    this.spawnProcess = spawnProcess;
    this.resolveCli = resolveCli;
    this.timeoutMs = timeoutMs;
    this.env = env;
  }

  async readAccount() {
    return this.#read('account/read', { refreshToken: false });
  }

  async readRateLimits() {
    try { return await this.#read('account/rateLimits/read', { excludeResetCreditDetails: true }); }
    catch (error) {
      if (error.code !== 'invalid_params') throw error;
      return this.#read('account/rateLimits/read');
    }
  }

  async #read(method, params) {
    await this.#connect();
    return this.#rpc(this.#connection, method, params);
  }

  async #connect() {
    if (this.#stopped) throw quotaError('client_stopped');
    if (this.#starting) return this.#starting;
    if (this.#connection?.closing) await this.#connection.closed;
    if (this.#stopped) throw quotaError('client_stopped');
    if (this.#starting) return this.#starting;
    if (this.#connection) return;
    this.#starting = this.#start();
    try { await this.#starting; }
    finally { this.#starting = undefined; }
  }

  async #start() {
    const cli = this.resolveCli({ env: this.env });
    const env = { ...this.env };
    delete env.ELECTRON_RUN_AS_NODE;
    let child;
    let unsupportedCli = false;
    let startupDiagnostics = '';
    try {
      child = this.spawnProcess(cli, ['app-server', '--listen', 'stdio://'], {
        env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false
      });
    } catch { throw quotaError('cli_start_failed'); }
    const connection = { child, pending: new Map(), closing: false };
    this.#connection = connection;
    connection.closed = new Promise(resolve => {
      child.once('close', () => {
        if (this.#connection === connection) this.#connection = undefined;
        this.#fail(connection, quotaError(unsupportedCli ? 'rpc_unsupported' : 'app_server_exited'));
        resolve();
      });
    });
    child.on('error', error => {
      this.#fail(connection, quotaError(error.code === 'ENOENT' ? 'cli_not_found' : 'cli_start_failed'));
    });
    child.stdin.on('error', () => this.#fail(connection, quotaError('app_server_pipe_failed')));
    child.stdout.on('error', () => this.#fail(connection, quotaError('app_server_pipe_failed')));
    child.stderr.on('data', chunk => {
      if (connection.initialized) return;
      startupDiagnostics = (startupDiagnostics + chunk.toString('utf8')).slice(-2048);
      unsupportedCli ||= /(?:unrecognized|unknown|unexpected) (?:subcommand|argument)[^\n]*(?:app-server|--listen)/i.test(startupDiagnostics);
    });

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    child.stdout.on('data', chunk => {
      buffer += decoder.write(chunk);
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line.length <= 2 * 1024 * 1024) this.#receive(connection, line);
      }
      if (buffer.length > 2 * 1024 * 1024) this.#fail(connection, quotaError('app_server_protocol_error'));
    });

    try {
      await this.#rpc(connection, 'initialize', {
        clientInfo: { name: manifest.name, title: manifest.build.productName, version: manifest.version }
      });
      startupDiagnostics = '';
      connection.initialized = true;
      this.#write(connection, { method: 'initialized', params: {} });
    } catch (error) {
      this.#fail(connection, error);
      throw error;
    }
  }

  #receive(connection, line) {
    if (connection.closing) return;
    let reply;
    try { reply = JSON.parse(line); } catch { return; }
    if (!reply || typeof reply !== 'object') return;
    if (typeof reply.method === 'string') {
      if (typeof reply.id === 'number' || typeof reply.id === 'string') {
        // Decline all server-initiated requests, including external token refresh.
        try { this.#write(connection, { id: reply.id, error: { code: -32601, message: 'Unsupported client method' } }); }
        catch (error) { this.#fail(connection, error); }
      } else if (reply.method === 'account/rateLimits/updated' || reply.method === 'account/updated') {
        this.emit('notification', reply.method);
      }
      return;
    }
    const pending = connection.pending.get(reply.id);
    if (!pending) return;
    if (reply.error) pending.complete(rpcError(reply.error));
    else if (Object.hasOwn(reply, 'result')) pending.complete(null, reply.result);
  }

  #write(connection, message) {
    if (connection.closing || !connection.child.stdin.writable) throw quotaError('app_server_pipe_failed');
    connection.child.stdin.write(JSON.stringify(message) + '\n');
  }

  #rpc(connection, method, params) {
    if (!connection || connection.closing) return Promise.reject(quotaError('app_server_exited'));
    const id = ++this.#requestId;
    return new Promise((resolve, reject) => {
      const complete = (error, value) => {
        clearTimeout(timeout);
        connection.pending.delete(id);
        if (error) reject(error);
        else resolve(value);
      };
      const timeout = setTimeout(() => this.#fail(connection, quotaError('timeout')), this.timeoutMs);
      connection.pending.set(id, { complete });
      try { this.#write(connection, { method, id, params }); }
      catch (error) { this.#fail(connection, error); }
    });
  }

  #fail(connection, error) {
    if (connection.closing) return;
    connection.closing = true;
    for (const pending of connection.pending.values()) pending.complete(error);
    connection.child.stdin.end();
    if (connection.child.exitCode === null && connection.child.signalCode === null) {
      const kill = setTimeout(() => connection.child.kill('SIGKILL'), 1000);
      connection.child.once('close', () => clearTimeout(kill));
    }
  }

  async stop() {
    this.#stopped = true;
    const connection = this.#connection;
    if (!connection) return;
    this.#fail(connection, quotaError('client_stopped'));
    await connection.closed;
  }
}

module.exports = { CodexQuotaClient, findCodex };
