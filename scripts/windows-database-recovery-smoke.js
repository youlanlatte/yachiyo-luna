const {app,safeStorage}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createSafeStorageCodec}=require('../apps/runtime/config/providerCredentials');
const {AgentStore}=require('../apps/runtime/agent/store');
const {MemoryStore}=require('../apps/runtime/memory/store');
const {UsageStore}=require('../apps/runtime/usage/usageStore');

const root=process.env.YACHIYO_ACCEPTANCE_PROFILE;
if(!root) throw Error('A dedicated Windows acceptance profile is required');
app.setPath('userData',path.join(root,'electron'));
async function main() {
  const backup=path.join(root,'backup'),restored=path.join(root,'restored');
  for(const directory of [root,backup,restored])await fs.mkdir(directory,{recursive:true});
  const marker='isolated bluebell acceptance phrase';
  const codec=createSafeStorageCodec(safeStorage);
  assert.equal(codec.decrypt(codec.encrypt(marker)),marker);
  assert.throws(()=>codec.decrypt('fixture-invalid-ciphertext'),/secure_storage_decrypt_failed/);
  const open=directory=>({
    agent:new AgentStore(path.join(directory,'agent.sqlite'),codec),
    memory:new MemoryStore(path.join(directory,'memory.sqlite'),codec),
    usage:new UsageStore(path.join(directory,'usage.sqlite'))
  });
  const all=open(root);
  const event={event_id:'fixture:1',request_id:'fixture',source:'open_yachiyo',protocol:'chat_completions',provider:'fixture',
    model:'fixture',request_kind:'conversation',status:'completed',timestamp:Date.now(),attempt:1,latency_ms:20,input_tokens:8,output_tokens:3,total_tokens:11};
  let entry;
  try {
    await all.agent.save({id:'fixture-task',priority:0,status:'draft',created_at:Date.now(),description:marker},'task_created');
    entry=await all.memory.add({content:marker,category:'facts'},{status:'active',user_confirmed:true});
    assert.equal(all.usage.record(event),true);
    assert.equal(all.usage.record(event),false);
    assert.throws(()=>all.agent.transaction(()=>{
      all.agent.db.run("INSERT INTO settings VALUES('fixtureRollback','invalid')");
      throw Error('fixture transaction rollback');
    }),/fixture transaction rollback/);
  } finally { for(const store of Object.values(all))store.close(); }
  for(const name of Object.keys(all)){
    const file=name+'.sqlite';
    await fs.copyFile(path.join(root,file),path.join(backup,file));
    assert.equal((await fs.readFile(path.join(backup,file))).includes(Buffer.from(marker)),false);
    await fs.copyFile(path.join(backup,file),path.join(restored,file));
  }
  const disk=open(restored);
  const report={};
  try {
    for(const [name,store] of Object.entries(disk)) {
      const db=store.db;
      const integrity=db.get('PRAGMA integrity_check').integrity_check;
      assert.equal(integrity,'ok');
      assert.equal(db.all('PRAGMA foreign_key_check').length,0);
      const tables={agent:'agent_tasks',memory:'memories',usage:'usage_events'};
      const count=db.get('SELECT COUNT(*) AS n FROM '+tables[name]).n;
      assert.equal(count,1);
      report[name]={schema:db.get('PRAGMA user_version').user_version,journal:db.get('PRAGMA journal_mode').journal_mode,
        foreignKeys:db.get('PRAGMA foreign_keys').foreign_keys,indices:db.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index'").n,count,integrity};
    }
    assert.equal((await disk.agent.get('fixture-task')).description,marker);
    assert.equal((await disk.memory.details(entry.id)).content,marker);
    assert.equal(Boolean(disk.agent.db.get("SELECT 1 FROM settings WHERE key='fixtureRollback'")),false);
    assert.equal(disk.usage.db.get('SELECT SUM(total_tokens) AS n FROM usage_events').n,11);
  } finally { for(const store of Object.values(disk))store.close(); }
  await fs.writeFile(path.join(root,'result.json'),JSON.stringify({status:'PASS',report},null,2));
}
app.whenReady().then(main).then(()=>app.exit(0),async error=>{
  await fs.writeFile(path.join(root,'failure.txt'),error.stack||String(error));app.exit(1);
});
