const { randomUUID } = require('node:crypto');
const { fail } = require('./files');

class Scheduler {
  constructor(store, notify, clock=Date.now) {
    Object.assign(this,{ store,notify,clock });
    this.timer = setInterval(()=>{ try { this.tick(); } catch { /* Reminders never crash the Gateway. */ } },5000);
    this.timer.unref();
  }
  list() { return this.store.db.all('SELECT * FROM agent_schedules ORDER BY next_at LIMIT 100'); }
  history(id) { return this.store.db.all('SELECT outcome,at FROM agent_schedule_events WHERE schedule_id=? ORDER BY seq DESC LIMIT 30',[id]); }
  get(id) { return this.store.db.get('SELECT * FROM agent_schedules WHERE id=?',[id]); }
  save(input,id) {
    const old = id && this.get(id);
    if (id && !old) throw fail('schedule_missing');
    const config = this.store.config();
    if (!config.enabled || !config.scheduler) throw fail('scheduler_disabled');
    this.store.assertOwner();
    const next = { ...old,...input };
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof next.reminder!=='string' || !next.reminder.trim() || next.reminder.length>140 || /[\p{Cc}\p{Cf}]/u.test(next.reminder) ||
        !Number.isSafeInteger(next.next_at) || (Object.hasOwn(input,'next_at') && next.next_at<this.clock()) ||
        (next.interval_ms!=null && (!Number.isSafeInteger(next.interval_ms) || next.interval_ms<60000 || next.interval_ms>2592000000)) ||
        (input.state && !['enabled','paused'].includes(input.state))) throw fail('invalid_schedule');
    if (!old && this.list().length>=100) throw fail('schedule_capacity');
    id ??= randomUUID();
    const state = input.state || (Object.hasOwn(input,'next_at') ? 'enabled' : old?.state ?? 'enabled');
    this.store.db.run(`INSERT INTO agent_schedules(id,next_at,state,interval_ms,zone,reminder)
      VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET next_at=excluded.next_at,state=excluded.state,
      interval_ms=excluded.interval_ms,zone=excluded.zone,reminder=excluded.reminder`,
      [id,next.next_at,state,next.interval_ms ?? null,zone,next.reminder]);
    return this.get(id);
  }
  remove(id) { this.store.assertOwner(); return this.store.db.run('DELETE FROM agent_schedules WHERE id=?',[id]).changes; }
  tick() {
    const policy = this.store.config();
    if (!policy.enabled || !policy.scheduler) return [];
    const now = this.clock();
    const sent = this.store.transaction(()=>{
      this.store.assertOwner();
      const due = this.store.db.all("SELECT * FROM agent_schedules WHERE state='enabled' AND next_at<=? ORDER BY next_at LIMIT 5",[now]);
      const notices = [];
      for (const row of due) {
        const timely = policy.notifications && now-row.next_at<=120000 &&
          (!row.last_at || now-row.last_at>=30000);
        const next = row.interval_ms ? row.next_at+Math.max(1,Math.floor((now-row.next_at)/row.interval_ms)+1)*row.interval_ms : row.next_at;
        const state = row.interval_ms ? 'enabled' : timely ? 'delivered' : 'missed';
        this.store.db.run('UPDATE agent_schedules SET next_at=?,state=?,last_at=?,count=count+? WHERE id=?',
          [next,state,timely ? now : row.last_at,timely ? 1:0,row.id]);
        this.store.db.run('INSERT INTO agent_schedule_events(schedule_id,outcome,at) VALUES(?,?,?)',
          [row.id,timely?'delivered':'missed',now]);
        this.store.db.run('DELETE FROM agent_schedule_events WHERE schedule_id=? AND seq NOT IN (SELECT seq FROM agent_schedule_events WHERE schedule_id=? ORDER BY seq DESC LIMIT 30)',
          [row.id,row.id]);
        if (timely) notices.push({ kind:'reminder_due', id:row.id,text:row.reminder,at:now });
      }
      return notices;
    });
    for (const entry of sent) this.notify(entry);
    return sent;
  }
  close() { clearInterval(this.timer); }
}
module.exports = { Scheduler };
