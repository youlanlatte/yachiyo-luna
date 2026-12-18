const { createHash } = require('node:crypto');
const { migration: priceMigration, advancedMigration } = require('./priceBook');
const { Database } = require('node-sqlite3-wasm');
const { USAGE_TOPIC } = require('./trackUsage');
const { TOKEN_FIELDS, count } = require('./usageTokens');

const TEXT_FIELDS = ['event_id', 'request_id', 'source', 'protocol', 'provider', 'model',
  'session_id', 'turn_id', 'request_kind', 'status', 'billing_endpoint', 'billing_region',
  'billing_routing', 'billing_tier', 'billing_cache_policy'];
const NUMBER_FIELDS = ['attempt', 'timestamp', 'latency_ms', 'http_status', ...TOKEN_FIELDS];
const columns = [...TEXT_FIELDS, ...NUMBER_FIELDS, 'streaming'];
const metricColumns = TOKEN_FIELDS.map(field => `SUM(${field}) AS ${field}, COUNT(${field}) AS ${field}_samples`);
const periods = { hour: 3600000, day: 86400000 };
const snapshotFields = [...TOKEN_FIELDS, 'timestamp', 'model', 'session_id', 'billing_cache_policy', 'status'];

const migrations = [`
  CREATE TABLE usage_events (
    event_id TEXT PRIMARY KEY NOT NULL,
    request_id TEXT NOT NULL,
    source TEXT NOT NULL,
    protocol TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    session_id TEXT,
    turn_id TEXT,
    request_kind TEXT NOT NULL,
    status TEXT NOT NULL,
    attempt INTEGER NOT NULL CHECK (attempt >= 0),
    timestamp INTEGER NOT NULL,
    latency_ms INTEGER NOT NULL,
    http_status INTEGER,
    ${TOKEN_FIELDS.map(field => field + ' INTEGER').join(',\n    ')},
    streaming INTEGER NOT NULL,
    UNIQUE (source, request_id, attempt)
  );
  CREATE INDEX usage_events_time_idx ON usage_events(timestamp);
  CREATE INDEX usage_events_model_time_idx ON usage_events(model, timestamp);
`, `
  CREATE TABLE source_cursors (
    source TEXT NOT NULL,
    file_key TEXT NOT NULL,
    position INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    state TEXT NOT NULL,
    PRIMARY KEY (source, file_key)
  );
  CREATE TABLE source_session_state (
    source TEXT NOT NULL,
    session_id TEXT NOT NULL,
    counters TEXT NOT NULL,
    PRIMARY KEY (source, session_id)
  );
  CREATE TABLE imported_event_ids (
    source TEXT NOT NULL,
    event_id TEXT NOT NULL,
    PRIMARY KEY (source, event_id)
  );
  CREATE INDEX usage_events_source_session_time_idx ON usage_events(source, session_id, timestamp);
`, `
  CREATE TABLE quota_snapshots (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    captured_at INTEGER NOT NULL,
    account_scope_hash TEXT NOT NULL,
    bucket_key TEXT NOT NULL,
    limit_id TEXT,
    fingerprint TEXT NOT NULL,
    snapshot TEXT NOT NULL
  );
  CREATE INDEX quota_history_scope_time_idx ON quota_snapshots(source, account_scope_hash, captured_at);
  CREATE INDEX quota_history_bucket_idx ON quota_snapshots(source, account_scope_hash, bucket_key, id);
`, priceMigration, advancedMigration];

class UsageStore {
  constructor(filename) {
    this.db = new Database(filename);
    try {
      this.db.exec('PRAGMA busy_timeout = 100');
      this.db.exec('BEGIN IMMEDIATE');
      const { user_version: version } = this.db.get('PRAGMA user_version');
      if (version > migrations.length) throw new Error('Unsupported usage database version');
      for (let index = version; index < migrations.length; index++) {
        this.db.exec(migrations[index]);
        this.db.exec('PRAGMA user_version = ' + (index + 1));
      }
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.inTransaction) this.db.exec('ROLLBACK');
      this.db.close();
      throw error;
    }
  }

  record(event) {
    const values = [
      ...TEXT_FIELDS.map(key => key === 'model' && ['codex', 'claude_code', 'gemini_cli'].includes(event.source) ? event.model ?? '' :
        typeof event[key] === 'string' ? event[key] : null),
      ...NUMBER_FIELDS.map(key => {
        if (key === 'latency_ms' && ['codex', 'claude_code', 'gemini_cli'].includes(event.source) && event[key] == null) return -1;
        return TOKEN_FIELDS.includes(key) && event.attempt === 0 ? null : count(event[key]);
      }),
      event.streaming === true ? 1 : 0
    ];
    return this.db.run(`INSERT INTO usage_events (${columns.join(', ')})
      VALUES (${columns.map(() => '?').join(', ')})
      ON CONFLICT DO NOTHING`, values).changes === 1;
  }

  readCursor(source, fileKey) {
    const row = this.db.get('SELECT position, revision, state FROM source_cursors WHERE source = ? AND file_key = ?', [source, fileKey]);
    return row && { ...JSON.parse(row.state), position: row.position, revision: row.revision };
  }

  commitImport(source, fileKey, expectedRevision, { position, ...state }, records, apply, mergeSnapshots, persistSnapshotState) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const cursor = this.readCursor(source, fileKey);
      if ((cursor?.revision ?? 0) !== expectedRevision) throw new Error('Import cursor changed');
      let imported = 0;
      const sessions = new Map();
      for (const record of records) {
        if (mergeSnapshots) {
          const previous = this.db.get('SELECT * FROM usage_events WHERE event_id = ? AND source = ?', [record.id, source]);
          let updated;
          if (persistSnapshotState) {
            const state = JSON.parse(this.db.get('SELECT counters FROM source_session_state WHERE source=? AND session_id=?',
              [source, record.id])?.counters ?? '{}');
            updated = mergeSnapshots(previous, record.event, record, state);
            this.db.run(`INSERT INTO source_session_state VALUES (?, ?, ?)
              ON CONFLICT(source, session_id) DO UPDATE SET counters=excluded.counters`, [source, record.id, JSON.stringify(state)]);
          } else {
            updated = previous ? mergeSnapshots(previous, record.event, record) : record.event;
          }
          if (updated && !previous) {
            if (this.record(updated)) imported++;
          } else if (updated && snapshotFields.some(key => Object.hasOwn(updated, key) && updated[key] !== previous[key])) {
            this.db.run(`UPDATE usage_events SET ${snapshotFields.map(key => key + ' = ?').join(', ')} WHERE event_id = ?`,
              [...snapshotFields.map(key => Object.hasOwn(updated, key) ? updated[key] : previous[key]), record.id]);
          }
          continue;
        }
        const seen = this.db.run('INSERT INTO imported_event_ids VALUES (?, ?) ON CONFLICT DO NOTHING',
          [source, record.id]).changes === 0;
        if (seen) continue;
        if (!sessions.has(record.sessionId)) {
          const row = this.db.get('SELECT counters FROM source_session_state WHERE source = ? AND session_id = ?',
            [source, record.sessionId]);
          sessions.set(record.sessionId, row ? JSON.parse(row.counters) : {});
        }
        const repeatedIncrement = record.incrementKey && this.db.run(
          'INSERT INTO imported_event_ids VALUES (?, ?) ON CONFLICT DO NOTHING',
          [source, 'increment:' + record.incrementKey]).changes === 0;
        const event = apply({ ...record, repeatedIncrement }, sessions.get(record.sessionId));
        if (event && this.record(event)) imported++;
      }
      for (const [sessionId, entry] of sessions) {
        this.db.run(`INSERT INTO source_session_state VALUES (?, ?, ?)
          ON CONFLICT(source, session_id) DO UPDATE SET counters = excluded.counters`,
          [source, sessionId, JSON.stringify(entry)]);
      }
      this.db.run(`INSERT INTO source_cursors VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(source, file_key) DO UPDATE SET position = excluded.position,
          revision = excluded.revision, state = excluded.state`,
        [source, fileKey, position, expectedRevision + 1, JSON.stringify(state)]);
      this.db.exec('COMMIT');
      return imported;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  aggregate({ from, to, groupBy = 'day', model, provider, source, sessionId } = {}) {
    if (count(from) === null || count(to) === null || from >= to ||
        !['hour', 'day', 'model', 'session'].includes(groupBy) ||
        [model, provider, source, sessionId].some(value => value !== undefined && typeof value !== 'string')) {
      throw new TypeError('Invalid usage query');
    }
    const conditions = ['timestamp >= ?', 'timestamp < ?'];
    const params = [from, to];
    for (const [column, value] of Object.entries({ model, provider, source, session_id: sessionId })) {
      if (value !== undefined) {
        conditions.push(column + ' = ?');
        params.push(value);
      }
    }
    const dimension = groupBy === 'model' ? "source, provider, NULLIF(model, '') AS model"
      : groupBy === 'session' ? 'source, session_id'
      : `timestamp / ${periods[groupBy]} * ${periods[groupBy]} AS bucket_start`;
    const group = groupBy === 'model' ? 'source, provider, usage_events.model'
      : groupBy === 'session' ? 'source, session_id' : 'bucket_start';
    return this.db.all(`SELECT ${dimension},
      COUNT(CASE WHEN attempt = 0 THEN 1 END) AS logical_requests,
      COUNT(CASE WHEN attempt > 0 AND source NOT IN ('codex', 'claude_code', 'gemini_cli') THEN 1 END) AS api_attempts,
      COUNT(CASE WHEN attempt > 1 AND source NOT IN ('codex', 'claude_code', 'gemini_cli') THEN 1 END) AS retries,
      COUNT(CASE WHEN attempt > 0 AND source = 'codex' THEN 1 END) AS codex_usage_records,
      COUNT(CASE WHEN attempt > 0 AND source = 'claude_code' THEN 1 END) AS claude_code_usage_records,
      COUNT(CASE WHEN attempt > 0 AND source = 'gemini_cli' THEN 1 END) AS gemini_cli_usage_records,
      COUNT(CASE WHEN attempt > 0 AND (status = 'incomplete' OR input_tokens IS NULL
        OR output_tokens IS NULL OR total_tokens IS NULL) THEN 1 END) AS incomplete_usage_records,
      COUNT(CASE WHEN attempt = 0 AND request_kind IN ('tool_followup', 'tool') THEN 1 END) AS tool_requests,
      COUNT(CASE WHEN attempt = 0 AND status = 'success' THEN 1 END) AS successful_requests,
      COUNT(CASE WHEN attempt = 0 AND status = 'cancelled' THEN 1 END) AS cancelled_requests,
      COUNT(CASE WHEN attempt = 0 AND status = 'timeout' THEN 1 END) AS timed_out_requests,
      COUNT(CASE WHEN attempt = 0 AND status = 'error' THEN 1 END) AS failed_requests,
      AVG(CASE WHEN attempt > 0 AND latency_ms >= 0 THEN latency_ms END) AS avg_attempt_latency_ms,
      ${metricColumns.join(', ')}
      FROM usage_events WHERE ${conditions.join(' AND ')} GROUP BY ${group} ORDER BY ${group}`, params);
  }

  recordQuota({ source, capturedAt, accountScopeHash, ordinaryUsageAllowed, rateLimitResetCredits, buckets }) {
    if (!accountScopeHash) return 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let inserted = 0;
      for (const bucket of buckets) {
        if (bucket.kind === 'provider_spend') continue;
        const key = bucket.bucketKey ?? '';
        const snapshot = JSON.stringify({ ordinaryUsageAllowed, rateLimitResetCredits, bucket });
        const fingerprint = createHash('sha256').update(snapshot).digest('hex');
        const previous = this.db.get(`SELECT fingerprint FROM quota_snapshots
          WHERE source = ? AND account_scope_hash = ? AND bucket_key = ? ORDER BY id DESC LIMIT 1`,
          [source, accountScopeHash, key]);
        if (previous?.fingerprint === fingerprint) continue;
        inserted += this.db.run(`INSERT INTO quota_snapshots
          (source, captured_at, account_scope_hash, bucket_key, limit_id, fingerprint, snapshot)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [source, Date.parse(capturedAt), accountScopeHash, key, bucket.limitId, fingerprint, snapshot]).changes;
      }
      this.db.exec('COMMIT');
      return inserted;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  quotaHistory({ accountScopeHash, from = 0, to = 8640000000000000, limitId, limit = 100 } = {}) {
    if (count(from) === null || count(to) === null || from >= to ||
        count(limit) === null || limit < 1 || limit > 500 ||
        (limitId !== undefined && (typeof limitId !== 'string' || limitId.length > 160))) {
      throw new TypeError('Invalid quota history query');
    }
    if (!accountScopeHash) return [];
    const params = ['codex_app_server', accountScopeHash, from, to];
    if (limitId !== undefined) params.push(limitId);
    params.push(limit);
    return this.db.all(`SELECT source, captured_at, snapshot FROM quota_snapshots
      WHERE source = ? AND account_scope_hash = ? AND captured_at >= ? AND captured_at < ?
      ${limitId !== undefined ? 'AND limit_id = ?' : ''} ORDER BY captured_at DESC, id DESC LIMIT ?`, params)
      .map(row => ({
        source: row.source, capturedAt: new Date(row.captured_at).toISOString(),
        accountScopeHash, ...JSON.parse(row.snapshot)
      }));
  }

  close() { this.db.close(); }
}

function collectUsage(bus, store, onError = () => {}) {
  return bus.subscribe(USAGE_TOPIC, event => {
    try { store.record(event); }
    catch { onError(); }
  });
}

module.exports = { UsageStore, collectUsage };
