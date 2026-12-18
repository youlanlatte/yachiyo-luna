const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { Database } = require('node-sqlite3-wasm');
const policy = require('./policy');

const maxRows = 2000;
const migrations = [`
  CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE private_sessions (session_id TEXT PRIMARY KEY);
  CREATE TABLE session_projects (session_id TEXT PRIMARY KEY, project TEXT NOT NULL);
  CREATE TABLE memories (
    id TEXT PRIMARY KEY, category TEXT NOT NULL, scope TEXT NOT NULL, owner TEXT NOT NULL,
    source_type TEXT NOT NULL, source_session_id TEXT, source_ref TEXT,
    confidence REAL NOT NULL, confirmed INTEGER NOT NULL, status TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER,
    last_accessed_at INTEGER, importance INTEGER NOT NULL, revision INTEGER NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE, conflict_key TEXT, payload TEXT NOT NULL
  );
  CREATE INDEX memory_visibility ON memories(status,scope,owner,updated_at);
  CREATE INDEX memory_conflict ON memories(conflict_key) WHERE conflict_key IS NOT NULL;
  CREATE TABLE memory_versions (
    memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, replaced_at INTEGER NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY(memory_id,revision)
  );
  CREATE VIRTUAL TABLE memory_fts USING fts5(tokens, tokenize='ascii');
`, `
  INSERT INTO memory_fts(memory_fts) VALUES ('rebuild');
  INSERT INTO memory_fts(memory_fts, rank) VALUES ('secure-delete', 1);
`];

class MemoryStore {
  constructor(filename, codec, clock = Date.now) {
    this.filename = filename;
    this.codec = codec;
    this.clock = clock;
    this.db = new Database(filename);
    try {
      this.db.exec('PRAGMA busy_timeout=50; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE;');
      this.transaction(() => {
        const version = this.db.get('PRAGMA user_version').user_version;
        if (version > migrations.length) throw new Error('unsupported_memory_schema');
        for (let i = version; i < migrations.length; i++) {
          this.db.exec(migrations[i]);
          this.db.exec('PRAGMA user_version=' + (i+1));
        }
      });
      if (!this.integrity()) throw new Error('memory_integrity_failed');
    } catch (error) { this.db.close(); throw error; }
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  getSettings() {
    const raw = this.db.get("SELECT value FROM metadata WHERE key='settings'");
    return raw ? policy.settings(JSON.parse(raw.value)) : { ...policy.defaults };
  }

  setSettings(input) {
    const config = policy.settings(input);
    this.db.run("INSERT INTO metadata VALUES ('settings',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [JSON.stringify(config)]);
    return config;
  }

  protectSession(sessionId) { this.db.run('INSERT OR IGNORE INTO private_sessions VALUES (?)',[sessionId]); }
  privateSessions() { return new Set(this.db.all('SELECT session_id FROM private_sessions').map(row=>row.session_id)); }
  isPrivate(sessionId) { return !!this.db.get('SELECT 1 FROM private_sessions WHERE session_id=?',[sessionId]); }

  project(sessionId) {
    return this.db.get('SELECT project FROM session_projects WHERE session_id=?', [sessionId])?.project ?? null;
  }

  assignProject(sessionId, project) {
    if (typeof sessionId !== 'string' || !policy.identifier.test(sessionId) ||
        (project !== null && (typeof project !== 'string' || !policy.identifier.test(project)))) throw new TypeError('invalid_memory_scope');
    if (project !== null) policy.content(project);
    if (project === null) this.db.run('DELETE FROM session_projects WHERE session_id=?', [sessionId]);
    else this.db.run('INSERT INTO session_projects VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET project=excluded.project', [sessionId,project]);
  }

  async key() {
    if (!this.codec) throw new Error('secure_storage_unavailable');
    if (!this.keyPromise) {
      this.keyPromise = (async () => {
        const lookup = () => this.db.get("SELECT value FROM metadata WHERE key='index_key'");
        let key = lookup();
        if (!key) {
          const encrypted = await this.codec.encrypt(randomBytes(32).toString('hex'));
          this.db.run("INSERT OR IGNORE INTO metadata VALUES ('index_key',?)", [encrypted]);
          key = lookup();
        }
        const value = await this.codec.decrypt(key.value);
        if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('secure_storage_unavailable');
        return Buffer.from(value,'hex');
      })().catch(error => { this.keyPromise = null; throw error; });
    }
    return this.keyPromise;
  }

  digest(key, parts) { return createHmac('sha256',key).update(JSON.stringify(parts)).digest('hex'); }
  terms(key, text, limit = 100) {
    return policy.tokens(text).slice(0,limit).map(word => this.digest(key,['term',word]));
  }

  async prepare(draft, meta = {}) {
    const content = policy.content(draft?.content);
    const category = draft.category ?? 'facts';
    const scope = draft.scope ?? 'global';
    const owner = scope === 'global' ? '' : draft.owner;
    if (!policy.categories.includes(category) || !policy.scopes.includes(scope) ||
        (scope !== 'global' && (typeof owner !== 'string' || !policy.identifier.test(owner)))) throw new TypeError('invalid_memory_scope');
    if (scope === 'project') policy.content(owner);
    const summary = draft.summary == null ? content : policy.content(draft.summary);
    const topic = draft.key ?? null;
    if (topic !== null && (typeof topic !== 'string' || !policy.identifier.test(topic))) throw new TypeError('invalid_memory_key');
    if (topic) policy.content(topic);
    const age = draft.expires_at ?? (category === 'temporary' ? this.clock()+86400000 : null);
    if (age !== null && (!Number.isSafeInteger(age) || age <= this.clock())) throw new TypeError('invalid_memory_expiry');
    const importance = draft.importance ?? 1;
    if (!Number.isInteger(importance) || importance < 0 || importance > 3) throw new TypeError('invalid_memory');
    const key = await this.key();
    const record = { category, scope, owner, source_type:meta.source_type ?? 'manual',
      source_session_id:meta.source_session_id ?? null, source_ref:meta.source_ref ?? null,
      confidence:meta.confidence ?? 1, confirmed:meta.user_confirmed ? 1 : 0, status:meta.status ?? 'pending',
      expires_at:age, importance, fingerprint:this.digest(key,['dedup',category,scope,owner,content.toLowerCase().replace(/\s+/g,' ')]),
      conflict_key:topic && this.digest(key,['conflict',category,scope,owner,topic]),
      payload:await this.codec.encrypt(JSON.stringify({ content, summary, key:topic })),
      tokens:this.terms(key,content+' '+summary).join(' ') };
    return record;
  }

  index(rowid, terms) {
    this.db.run('DELETE FROM memory_fts WHERE rowid=?', [rowid]);
    if (terms) this.db.run('INSERT INTO memory_fts(rowid,tokens) VALUES (?,?)', [rowid,terms]);
  }

  insert(record) {
    const existing = this.db.get('SELECT id,status FROM memories WHERE fingerprint=?', [record.fingerprint]);
    if (existing) return { ...existing, duplicate:true };
    if (this.db.get('SELECT count(*) AS n FROM memories').n >= maxRows) throw new TypeError('memory_capacity');
    const conflict = record.conflict_key && this.db.get("SELECT id FROM memories WHERE conflict_key=? AND status='active' AND (expires_at IS NULL OR expires_at>?)", [record.conflict_key,this.clock()]);
    const { tokens, ...fields } = record;
    const row = { id:randomUUID(), ...fields, status:conflict ? 'pending' : fields.status, revision:1,
      created_at:this.clock(), updated_at:this.clock() };
    const cols = Object.keys(row);
    const result = this.db.run(`INSERT INTO memories(${cols.join(',')}) VALUES (${cols.map(()=>'?').join(',')})`, Object.values(row));
    if (row.status === 'active' || row.status === 'pending') this.index(result.lastInsertRowid,tokens);
    return { id:row.id, status:row.status, conflict:conflict?.id ?? null };
  }

  async add(draft, meta, guard = () => {}) {
    const record = await this.prepare(draft,meta);
    return this.transaction(() => { guard(); return this.insert(record); });
  }

  raw(id) { return this.db.get('SELECT rowid,* FROM memories WHERE id=?', [id]); }

  async unpack(row) {
    if (!row) return null;
    const { payload, fingerprint, conflict_key, confirmed, rowid, ...meta } = row;
    const value = JSON.parse(await this.codec.decrypt(payload));
    return { ...meta, ...value, user_confirmed:!!confirmed,
      status:meta.expires_at && meta.expires_at <= this.clock() && ['active','pending'].includes(meta.status) ? 'expired' : meta.status };
  }

  async details(id, versions = false) {
    const result = await this.unpack(this.raw(id));
    if (!result || !versions) return result;
    const prior = this.db.all('SELECT revision,replaced_at,payload FROM memory_versions WHERE memory_id=? ORDER BY revision DESC LIMIT 10',[id]);
    result.versions = [];
    for (const { payload,...meta } of prior) result.versions.push({ ...meta, ...JSON.parse(await this.codec.decrypt(payload)) });
    return result;
  }

  async edit(id, revision, draft) {
    const row = this.raw(id);
    if (!row || row.revision !== revision) throw new TypeError('memory_changed');
    const previous = await this.unpack(row);
    const record = await this.prepare({ ...previous, ...draft });
    return this.transaction(() => {
      if (this.raw(id)?.revision !== revision) throw new TypeError('memory_changed');
      const existing = this.db.get('SELECT id FROM memories WHERE fingerprint=? AND id<>?', [record.fingerprint,id]);
      if (existing) throw new TypeError('memory_duplicate');
      const conflict = record.conflict_key && this.db.get("SELECT id FROM memories WHERE conflict_key=? AND status='active' AND id<>? AND (expires_at IS NULL OR expires_at>?)",[record.conflict_key,id,this.clock()]);
      if (conflict) throw new TypeError('memory_conflict');
      if (row.payload !== record.payload) this.db.run('INSERT INTO memory_versions VALUES (?,?,?,?)',[id,revision,this.clock(),row.payload]);
      this.db.run('DELETE FROM memory_versions WHERE memory_id=? AND revision<=?',[id,revision-10]);
      this.db.run(`UPDATE memories SET category=?,scope=?,owner=?,fingerprint=?,conflict_key=?,payload=?,expires_at=?,importance=?,
        confirmed=1, confidence=1, updated_at=?,revision=revision+1 WHERE id=?`,[record.category,record.scope,record.owner,
        record.fingerprint,record.conflict_key,record.payload,record.expires_at,record.importance,this.clock(),id]);
      if (['pending','active'].includes(row.status)) this.index(row.rowid,record.tokens);
      return { id, revision:revision+1 };
    });
  }

  confirm(id, revision, supersede) {
    return this.transaction(() => {
      const row = this.raw(id);
      if (!row || row.revision !== revision || row.status !== 'pending' ||
          (row.expires_at !== null && row.expires_at <= this.clock())) throw new TypeError('memory_changed');
      const old = row.conflict_key && this.db.get(`SELECT rowid,id FROM memories WHERE conflict_key=? AND status='active'
        AND id<>? AND (expires_at IS NULL OR expires_at>?)`,[row.conflict_key,id,this.clock()]);
      if (old && old.id !== supersede) return { id,status:'pending',conflict:old.id };
      if (old) {
        this.db.run("UPDATE memories SET status='superseded',updated_at=?,revision=revision+1 WHERE id=?",[this.clock(),old.id]);
        this.index(old.rowid,null);
      }
      this.db.run("UPDATE memories SET status='active',confirmed=1,updated_at=?,revision=revision+1 WHERE id=?",[this.clock(),id]);
      return { id,status:'active' };
    });
  }

  remove(ids) {
    return this.transaction(() => {
      let removed = 0;
      const rows = ids ? [...new Set(ids)].map(id => this.raw(id)).filter(Boolean) : this.db.all('SELECT rowid,id FROM memories');
      for (const row of rows) {
        this.index(row.rowid,null);
        removed += this.db.run('DELETE FROM memories WHERE id=?',[row.id]).changes;
      }
      return removed;
    });
  }

  async restore(records) {
    const prepared = [];
    for (const entry of records) prepared.push(await this.prepare(entry,{ source_type:'import', confidence:0.5 }));
    return this.transaction(() => prepared.map(record => this.insert(record)));
  }

  expire() {
    return this.transaction(() => {
      const rows = this.db.all("SELECT rowid,id FROM memories WHERE status IN ('pending','active') AND expires_at<=?",[this.clock()]);
      for (const row of rows) {
        this.index(row.rowid,null);
        this.db.run("UPDATE memories SET status='expired',revision=revision+1 WHERE id=?",[row.id]);
      }
      return rows.length;
    });
  }

  scope(sessionId) {
    return [sessionId,this.project(sessionId) ?? ''];
  }

  async list({ query, category, sort = 'desc', limit = 25, offset = 0, sessionId, signal, deadline = Infinity, allowedCategories } = {}) {
    signal?.throwIfAborted();
    const clauses = [], args = [];
    if (category) { clauses.push('m.category=?'); args.push(category); }
    if (sessionId) {
      if (!allowedCategories?.length) return [];
      clauses.push("m.status='active' AND (m.expires_at IS NULL OR m.expires_at>?) AND (m.scope='global' OR (m.scope='session' AND m.owner=?) OR (m.scope='project' AND m.owner=?))");
      args.push(this.clock(),...this.scope(sessionId));
      clauses.push('m.category IN ('+allowedCategories.map(()=>'?').join(',')+')');
      args.push(...allowedCategories);
    }
    let join = '';
    let rank = sort === 'asc' ? 'm.updated_at ASC, m.id' : 'm.updated_at DESC, m.id';
    if (query) {
      if (!policy.tokens(query).length) return [];
      const terms = this.terms(await this.key(),query,24);
      signal?.throwIfAborted();
      if (performance.now() >= deadline) return [];
      join = ' JOIN memory_fts ON memory_fts.rowid=m.rowid';
      clauses.push('memory_fts MATCH ?');
      args.push(terms.join(' OR '));
      if (sessionId) {
        rank = "bm25(memory_fts)*(1+m.confirmed*0.35+m.confidence*0.2+m.importance*0.08+CASE WHEN m.scope='global' THEN 0 ELSE 0.25 END)/(1+max(0,(?-m.updated_at)/7776000000.0)),m.updated_at DESC";
        args.push(this.clock());
      }
    }
    const rows = this.db.all(`SELECT m.* FROM memories m${join} ${clauses.length ? 'WHERE '+clauses.join(' AND ') : ''}
      ORDER BY ${rank} LIMIT ? OFFSET ?`, [...args,limit,offset]);
    const items = [];
    for (const row of rows) {
      signal?.throwIfAborted();
      if (performance.now() >= deadline) break;
      const item = await this.unpack(row);
      if (this.raw(row.id)?.revision === row.revision && (!sessionId || item.status === 'active')) items.push(item);
    }
    return items;
  }

  accessed(ids) {
    if (!ids.length) return;
    this.db.run('UPDATE memories SET last_accessed_at=? WHERE id IN ('+ids.map(()=>'?').join(',')+
      ') AND (last_accessed_at IS NULL OR last_accessed_at<?)',[this.clock(),...ids,this.clock()-600000]);
  }

  stats() {
    return { schema:this.db.get('PRAGMA user_version').user_version, bytes:fs.statSync(this.filename).size,
      counts:this.db.all('SELECT status,count(*) AS count FROM memories GROUP BY status'),
      cleanup_candidates:this.db.get("SELECT count(*) AS n FROM memories WHERE status='expired' OR expires_at<=? OR (status='pending' AND importance=0)",[this.clock()]).n
    };
  }
  integrity() { return Object.values(this.db.get('PRAGMA quick_check'))[0] === 'ok' && !this.db.all('PRAGMA foreign_key_check').length; }
  close() { this.keyPromise = null; this.db.close(); }
}
module.exports = { MemoryStore, maxRows };
