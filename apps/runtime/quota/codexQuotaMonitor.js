const { accountOf, accountScope, normalizeQuota } = require('./quotaSnapshot');

const UNAVAILABLE = new Set(['cli_not_found', 'cli_path_unusable', 'rpc_unsupported', 'quota_unavailable', 'auth_expired']);
const TRANSIENT = new Set(['timeout', 'rate_limited', 'upstream_error', 'rpc_error', 'app_server_exited',
  'app_server_protocol_error', 'app_server_pipe_failed', 'cli_start_failed']);

class CodexQuotaMonitor {
  constructor({ client, store, now = Date.now, pollMs = 300000, debounceMs = 1500, minRefreshMs = 15000,
    retryMs = 30000 } = {}) {
    Object.assign(this, { client, store, now, pollMs, debounceMs, minRefreshMs, retryMs });
    this.state = { status: 'unavailable', reason: 'not_checked', authMode: null, snapshot: null, historyAvailable: false };
    this.generation = 0;
    this.failures = 0;
    this.notBefore = 0;
    this.onNotification = method => {
      const accountChanged = method === 'account/updated';
      if (accountChanged) {
        this.generation++;
        this.notBefore = Math.min(this.notBefore, this.now() + this.minRefreshMs);
        this.state = { status: 'unavailable', reason: 'account_changed', authMode: null, snapshot: null, historyAvailable: false };
      }
      // A successful read can itself emit an update. Coalesce notifications
      // received while reading unless they invalidate the account identity.
      if (this.pending && !accountChanged) return;
      this.schedule(this.debounceMs);
    };
    client.on('notification', this.onNotification);
  }

  current() { return this.state; }

  history(options) {
    const scope = this.state.snapshot?.accountScopeHash;
    return this.store.quotaHistory({ ...options, accountScopeHash: scope });
  }

  schedule(delay) {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.refresh(); }, Math.max(delay, this.notBefore - this.now()));
    this.timer.unref();
  }

  refresh() {
    if (this.stopped) return Promise.resolve(this.state);
    if (this.pending) return this.pending;
    if (this.now() < this.notBefore) return Promise.resolve(this.state);
    clearTimeout(this.timer);
    const generation = this.generation;
    this.pending = this.read(generation).finally(() => {
      this.pending = null;
      if (generation !== this.generation) this.schedule(this.debounceMs);
      else this.schedule(Math.max(this.minRefreshMs, this.failures ? this.retryDelay : this.pollMs));
    });
    return this.pending;
  }

  async read(generation) {
    const previous = this.state.snapshot;
    let account;
    let verifiedScope;
    try {
      account = accountOf(await this.client.readAccount());
      if (generation !== this.generation || this.stopped) return this.state;
      const subscription = ['chatgpt', 'chatgptAuthTokens'].includes(account.authMode);
      // The official RPC can return a provider's spend for non-OpenAI config.
      const providerOnly = account.requiresOpenaiAuth === false &&
        [null, 'apiKey', 'apikey'].includes(account.authMode);
      if (!subscription && !providerOnly) {
        return this.set(account.authMode ? 'unsupported_auth' : 'unavailable',
          account.authMode ? 'authentication_mode_unsupported' : 'not_signed_in', account.authMode);
      }

      verifiedScope = subscription ? accountScope(account.accountId, account.userId) : null;
      // Drop the cached view while the active account is known to have changed.
      if (verifiedScope && previous && verifiedScope !== previous.accountScopeHash) {
        this.set('unavailable', 'account_changed', account.authMode);
      }
      const raw = await this.client.readRateLimits();
      if (generation !== this.generation || this.stopped) return this.state;
      if (account.accountId && raw?.accountId && account.accountId !== raw.accountId) {
        return this.set('unavailable', 'account_changed', account.authMode);
      }
      const snapshot = normalizeQuota(raw, account, this.now());
      if (!snapshot || (providerOnly && snapshot.buckets.some(bucket => bucket.kind !== 'provider_spend'))) {
        return this.set(providerOnly && account.authMode ? 'unsupported_auth' : 'unavailable',
          'quota_unavailable', account.authMode);
      }
      // Responses with no trustworthy account key may be shown live, but
      // must not be grouped under an anonymous shared history key.
      let historyAvailable = Boolean(this.store && snapshot.accountScopeHash);
      if (historyAvailable) {
        try { this.store.recordQuota(snapshot); }
        catch { historyAvailable = false; }
      }
      return this.set('available', null, account.authMode, snapshot, historyAvailable);
    } catch (error) {
      if (generation !== this.generation || this.stopped) return this.state;
      const reason = UNAVAILABLE.has(error.code) || TRANSIENT.has(error.code) ? error.code : 'rpc_error';
      const transient = TRANSIENT.has(reason);
      const last = transient && verifiedScope && verifiedScope === previous?.accountScopeHash ? previous : null;
      this.set(last ? 'stale' : UNAVAILABLE.has(reason) ? 'unavailable' : 'error', reason, account?.authMode, last);
      if (transient) {
        this.failures++;
        this.retryDelay = Math.min(1800000, this.retryMs * 2 ** Math.min(this.failures - 1, 10));
        this.notBefore = this.now() + this.retryDelay;
      }
      return this.state;
    }
  }

  set(status, reason, authMode = null, snapshot = null, historyAvailable = Boolean(snapshot?.accountScopeHash)) {
    this.state = { status, reason, authMode, snapshot, historyAvailable };
    this.notBefore = this.now() + this.minRefreshMs;
    if (status !== 'error' && status !== 'stale') this.failures = 0;
    return this.state;
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.client.off('notification', this.onNotification);
    await this.client.stop();
    await this.pending;
  }
}

module.exports = { CodexQuotaMonitor };
