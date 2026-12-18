const { Database } = require('node-sqlite3-wasm');
const { randomUUID } = require('node:crypto');
const { fail } = require('./files');
const defaults = Object.freeze({ enabled:false, autoPlan:false, writes:false, desktop:false, scheduler:false,
  notifications:false, roots:[], plannerOrigins:[], maxSteps:8, maxCalls:10, maxMs:120000, concurrency:1 });
const transitions = {
  draft:['planning','awaiting_approval','cancelled'], planning:['awaiting_approval','failed','paused','cancelled','interrupted'],
  awaiting_approval:['queued','paused','cancelled','failed','interrupted'], queued:['running','paused','cancelled','interrupted'],
  running:['awaiting_approval','completed','failed','paused','cancelled','interrupted'], paused:['awaiting_approval','cancelled','failed'],
  interrupted:['awaiting_approval','cancelled','failed'], failed:['awaiting_approval','cancelled'],
  completed:[], cancelled:[]
};
const active = ['planning','queued','running'];
function change(task, status) {
  if (!transitions[task.status]?.includes(status)) throw fail('invalid_transition');
  return { ...task,status };
}

class AgentStore {
  constructor(file,codec) {
    this.db = new Database(file);
    this.codec = codec;
    this.owner = randomUUID();
    try {
      this.db.exec('PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=100;');
      this.transaction(() => {
        const version = this.db.get('PRAGMA user_version').user_version;
        if (version > 3) throw fail('unsupported_agent_schema');
        if (!version) this.db.exec(`
          CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT NOT NULL);
          CREATE TABLE agent_tasks (
            id TEXT PRIMARY KEY,status TEXT NOT NULL,priority INTEGER NOT NULL,updated_at INTEGER NOT NULL,
            version INTEGER NOT NULL,body TEXT NOT NULL,request_key TEXT UNIQUE
          );
          CREATE INDEX agent_tasks_status ON agent_tasks(status,priority DESC,updated_at);
          CREATE TABLE agent_execution_events (
            seq INTEGER PRIMARY KEY,task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,step TEXT,code TEXT,at INTEGER NOT NULL
          );
          CREATE INDEX agent_events_task ON agent_execution_events(task_id,seq);
          CREATE TABLE agent_schedules (
            id TEXT PRIMARY KEY,next_at INTEGER,state TEXT NOT NULL,interval_ms INTEGER,zone TEXT NOT NULL,
            reminder TEXT NOT NULL,last_at INTEGER,count INTEGER NOT NULL DEFAULT 0
          );
          CREATE INDEX agent_schedules_due ON agent_schedules(state,next_at);
          CREATE TABLE agent_owner (slot INTEGER PRIMARY KEY CHECK(slot=1), token TEXT NOT NULL,pid INTEGER NOT NULL,until_ms INTEGER NOT NULL);
          PRAGMA user_version=1;
        `);
        if (version<2) this.db.exec(`
          CREATE TABLE agent_schedule_events (
            seq INTEGER PRIMARY KEY,schedule_id TEXT NOT NULL REFERENCES agent_schedules(id) ON DELETE CASCADE,
            outcome TEXT NOT NULL, at INTEGER NOT NULL
          );
          CREATE INDEX agent_schedule_history ON agent_schedule_events(schedule_id,seq);
          PRAGMA user_version=2;
        `);
        if (version<3) this.db.exec(`
          ALTER TABLE agent_tasks ADD COLUMN workflow_id TEXT;
          ALTER TABLE agent_tasks ADD COLUMN created_at INTEGER;
          CREATE INDEX agent_tasks_workflow ON agent_tasks(workflow_id,created_at DESC);
          CREATE TABLE ecosystem_entries (kind TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,updated_at INTEGER NOT NULL,
            PRIMARY KEY(kind,id));
          CREATE TABLE mcp_execution_events (seq INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,tool TEXT NOT NULL,
            status TEXT NOT NULL,duration_ms INTEGER NOT NULL,at INTEGER NOT NULL,permission TEXT NOT NULL,argument_count INTEGER NOT NULL);
          CREATE INDEX mcp_events_task ON mcp_execution_events(task_id,seq);
          PRAGMA user_version=3;
        `);
        const present = this.db.get('SELECT * FROM agent_owner WHERE slot=1');
        if (present && present.until_ms > Date.now()) {
          let alive = true;
          try { process.kill(present.pid,0); } catch(error) { alive = error.code !== 'ESRCH'; }
          if (alive) throw fail('agent_already_running');
        }
        this.db.run('INSERT OR REPLACE INTO agent_owner VALUES(1,?,?,?)',[this.owner,process.pid,Date.now()+30000]);
      });
    } catch (error) { this.db.close(); throw error; }
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  assertOwner() {
    if (this.db.get('SELECT token FROM agent_owner WHERE slot=1 AND until_ms>?',[Date.now()])?.token !== this.owner)
      throw fail('agent_lease_lost');
  }
  renew() {
    const result = this.db.run('UPDATE agent_owner SET until_ms=? WHERE token=?',[Date.now()+30000,this.owner]);
    if (!result.changes) throw fail('agent_lease_lost');
  }
  config(value) {
    if (value === undefined) {
      const row = this.db.get("SELECT value FROM settings WHERE key='config'");
      return row ? JSON.parse(row.value) : structuredClone(defaults);
    }
    this.assertOwner();
    this.db.run("INSERT OR REPLACE INTO settings VALUES('config',?)",[JSON.stringify(value)]);
    return value;
  }
  async seal(value) {
    if (!this.codec) throw fail('secure_storage_unavailable');
    return this.codec.encrypt(JSON.stringify(value));
  }
  async open(value) { return JSON.parse(await this.codec.decrypt(value)); }
  byRequestKey(key) { return this.db.get('SELECT id FROM agent_tasks WHERE request_key=?',[key])?.id; }
  raw(id) { return this.db.get('SELECT * FROM agent_tasks WHERE id=?',[id]); }
  async get(id) {
    const row = this.raw(id);
    if (!row) throw fail('task_missing');
    const body = await this.open(row.body);
    if (row.status==='interrupted' && body.active_since) {
      body.spent_ms = (body.spent_ms ?? 0)+Math.max(0,row.updated_at-body.active_since);
      body.active_since = null;
    }
    return { ...body, id:row.id,status:row.status,priority:row.priority,
      updated_at:row.updated_at,version:row.version };
  }
  list() {
    return this.db.all('SELECT id,status,priority,updated_at,version FROM agent_tasks ORDER BY updated_at DESC LIMIT 100');
  }
  history(id) {
    return this.db.all('SELECT kind,step,code,at FROM agent_execution_events WHERE task_id=? ORDER BY seq LIMIT 300',[id]);
  }
  counts() {
    return this.db.all('SELECT status,count(*) AS count FROM agent_tasks GROUP BY status');
  }
  async save(task,kind,step=null,code=null) {
    const { id,status,priority,version,updated_at,...body } = task;
    const encrypted = await this.seal(body);
    const at = Date.now();
    return this.transaction(() => {
      this.assertOwner();
      if (!version) {
        if (this.db.get('SELECT count(*) AS n FROM agent_tasks').n>=500) throw fail('task_capacity');
        this.db.run('INSERT INTO agent_tasks(id,status,priority,updated_at,version,body,request_key,workflow_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
          [id,status,priority,at,1,encrypted,task.request_key ?? null,task.workflow?.id ?? null,task.created_at ?? at]);
      } else if (!this.db.run('UPDATE agent_tasks SET status=?,updated_at=?,version=version+1,body=? WHERE id=? AND version=?',
        [status,at,encrypted,id,version]).changes) throw fail('task_changed');
      this.db.run('INSERT INTO agent_execution_events(task_id,kind,step,code,at) VALUES(?,?,?,?,?)',[id,kind,step,code,at]);
      this.db.run('DELETE FROM agent_execution_events WHERE task_id=? AND seq NOT IN (SELECT seq FROM agent_execution_events WHERE task_id=? ORDER BY seq DESC LIMIT 300)',[id,id]);
      return { ...task,updated_at:at,version:(version || 0)+1 };
    });
  }
  remove(id) {
    this.assertOwner();
    const row = this.raw(id);
    if (!row || !['completed','cancelled','failed'].includes(row.status)) throw fail('task_not_terminal');
    return this.db.run('DELETE FROM agent_tasks WHERE id=? AND version=?',[id,row.version]).changes;
  }
  recover() {
    const list = this.db.all("SELECT id FROM agent_tasks WHERE status IN ('planning','queued','running','awaiting_approval')");
    this.transaction(() => {
      this.assertOwner();
      for (const { id } of list) {
        this.db.run("UPDATE agent_tasks SET status='interrupted',version=version+1,updated_at=? WHERE id=?",[Date.now(),id]);
        this.db.run("INSERT INTO agent_execution_events(task_id,kind,at) VALUES(?,'task_interrupted',?)",[id,Date.now()]);
      }
    });
  }
  close() {
    this.db.run('DELETE FROM agent_owner WHERE token=?',[this.owner]);
    this.db.close();
  }
}
module.exports = { AgentStore, defaults, transitions, change, active };
