const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { setTimeout:wait } = require('node:timers/promises');
const { AgentStore, defaults } = require('../../apps/runtime/agent/store');
const { AgentRuntime } = require('../../apps/runtime/agent/runtime');
const { Scheduler } = require('../../apps/runtime/agent/scheduler');
const file = require('../../apps/runtime/agent/files');
const { RuntimeEventBus } = require('../../apps/runtime/bus/eventBus');

const step = (step_id,tool_name,args,dependencies=[])=>({ step_id,tool_name,arguments:args,dependencies,
  description:tool_name,expected_result:'verified result' });
function codec() { return { encrypt:async value=>Buffer.from(value).toString('base64'),decrypt:async value=>Buffer.from(value,'base64').toString() }; }
async function fixture(t) {
  const temporary = process.platform==='win32' ? path.join(os.homedir(),'Documents') : os.tmpdir();
  const dir = await fs.mkdtemp(path.join(temporary,'agent-fixture-'));
  const root = await fs.realpath(await fs.mkdir(path.join(dir,'repo')).then(()=>path.join(dir,'repo')));
  const filename = path.join(dir,'agent.sqlite');
  let now = 1000;
  const bus = new RuntimeEventBus();
  const events=[];
  bus.subscribe('agent.activity',item=>events.push(item));
  let reason = async ()=>({ type:'final',output:'report from approved local fixture' });
  const open = () => {
    const store = new AgentStore(filename,codec());
    return new AgentRuntime({ store,bus,getReasoner:async()=>({ baseUrl:'http://localhost:8080/v1',decide:args=>reason(args) }) });
  };
  let agent = open();
  const put = extra => agent.configure({ ...defaults,enabled:true,writes:true,roots:[root],plannerOrigins:['http://localhost:8080'],...extra });
  await put();
  t.after(async()=>{ await agent.close(); await fs.rm(dir,{ recursive:true,force:true }); });
  return { root,filename,events,agent,put,reason:fn=>{reason=fn;},
    restart:async()=>{await agent.close();return agent=open();},open,clock:()=>now,time:value=>{now=value;} };
}
async function until(agent,id,condition) {
  for(let i=0;i<100;i++){
    const task=await agent.store.get(id);
    if(condition(task))return task;
    await wait(15);
  }
  throw Error('task timeout: '+JSON.stringify(await agent.store.get(id)));
}
async function approve(agent,task) {
  return agent.approve(task.id,{ id:task.approval.id,binding:task.approval.binding });
}
const create = (f,plan,extra)=>f.agent.create({title:'fixture',description:'analyze the fixture',root:f.root,plan,...extra});

test('plan dependency validation, scoped read, report preview, approval and verification',async t=>{
  const f=await fixture(t), agent=f.agent;
  await fs.writeFile(path.join(f.root,'a.txt'),'private fixture payload');
  await assert.rejects(create(f,[step('a','shell_exec',{command:'x'})]),/invalid_tool/);
  await assert.rejects(create(f,[step('a','fs_read_file',{path:'../a.txt'})]),/path_forbidden/);
  await assert.rejects(create(f,[step('a','fs_read_file',{path:'a.txt'},['b'])]),/invalid_plan/);
  const task=await create(f,[step('scan','fs_list_directory',{path:'.'}),step('read','fs_read_file',{path:'a.txt'},['scan']),
    step('report','compose_report',{instruction:'Summarize'},['read']),step('write','fs_create_file',{path:'report.md',from_step:'report'},['report'])],
    {shareFiles:true});
  await assert.rejects(agent.approve(task.id,{id:task.approval.id,binding:'wrong'}),/approval_invalid/);
  await approve(agent,task);
  const pending=await until(agent,task.id,row=>row.approval?.kind==='step');
  assert.equal(pending.approval.preview.after,'report from approved local fixture');
  await assert.rejects(fs.stat(path.join(f.root,'report.md')), {code:'ENOENT'});
  await approve(agent,pending);
  await until(agent,task.id,row=>row.status==='completed');
  assert.equal(await fs.readFile(path.join(f.root,'report.md'),'utf8'),'report from approved local fixture');
  assert.doesNotMatch(JSON.stringify(f.events),/private fixture|report from approved/);
  await assert.rejects(approve(agent,pending),/approval_invalid/);
});

test('stale filesystem preview, foreign approval, expiry and settings disable',async t=>{
  const f=await fixture(t), a=f.agent;
  await fs.writeFile(path.join(f.root,'a.txt'),'before');
  const plan=[step('write','fs_write_file',{path:'a.txt',text:'approved version'})];
  const one=await create(f,plan), two=await create(f,plan);
  await assert.rejects(a.approve(two.id,{id:one.approval.id,binding:one.approval.binding}),/approval_invalid/);
  await approve(a,one);
  const pending=await until(a,one.id,row=>row.approval?.kind==='step');
  await fs.writeFile(path.join(f.root,'a.txt'),'changed externally');
  await approve(a,pending);
  await until(a,one.id,row=>row.status==='failed');
  assert.equal(await fs.readFile(path.join(f.root,'a.txt'),'utf8'),'changed externally');
  const expired=await a.store.get(two.id);
  expired.approval.expires_at=0;
  await a.store.save(expired,'fixture_expiry');
  await assert.rejects(approve(a,expired),/approval_invalid/);
  await f.put({ enabled:false });
  await assert.rejects(approve(a,two),/agent_disabled/);
  await assert.rejects(create(f,plan),/agent_disabled/);
});

test('safe file operations reject secrets, oversize, symlinks and junctions',async t=>{
  const f=await fixture(t), scope=await file.rootScope(f.root);
  for (const name of ['.env','auth.json','foo/../../secret','win:stream','COM1.txt'])
    assert.throws(()=>file.relative(name),/path_forbidden/);
  await fs.writeFile(path.join(f.root,'large.txt'),Buffer.alloc(file.maximum+1));
  await assert.rejects(file.read(scope,'large.txt'),/file_too_large/);
  await fs.writeFile(path.join(f.root,'opaque.txt'),'password=fixture-test');
  await assert.rejects(file.read(scope,'opaque.txt'),/sensitive_file/);
  const outside=path.dirname(f.root);
  await fs.symlink(outside,path.join(f.root,'escape'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(file.list(scope,'escape'),/path_forbidden/);
});

test('task idempotency, pause, resume and interruption recovery with uncertain side effects',async t=>{
  const f=await fixture(t), a=f.agent;
  await fs.writeFile(path.join(f.root,'a.txt'),'text');
  let pending;
  f.reason(({ signal })=>new Promise((resolve,reject)=>{
    pending=()=>resolve({type:'final',output:'report'});
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }));
  const draft={title:'one',description:'Read files',root:f.root,shareFiles:true,plan:[
    step('read','fs_read_file',{path:'a.txt'}),step('report','compose_report',{instruction:'Report'},['read'])
  ]};
  const task=await a.create(draft,'idempotent-test-1');
  assert.equal((await a.create(draft,'idempotent-test-1')).id,task.id);
  await assert.rejects(a.create({...draft,title:'different'},'idempotent-test-1'),/request_key_reused/);
  assert.throws(()=>f.open(),/agent_already_running/);
  await approve(a,task);
  await until(a,task.id,row=>row.steps.report?.status==='started' && pending);
  await a.command(task.id,'pause');
  await until(a,task.id,row=>row.status==='paused');
  await wait(30);
  f.reason(async()=>({type:'final',output:'resumed'}));
  const resumed=await a.command(task.id,'resume');
  await approve(a,resumed);
  await until(a,task.id,row=>row.status==='completed');
  const uncertain=await create(f,[step('effect','fs_delete_file',{path:'a.txt'})]);
  const row=await a.store.get(uncertain.id);
  await a.store.save({...row,status:'running',steps:{effect:{status:'started'}}},'crash_fixture');
  const b=await f.restart();
  assert.equal((await b.store.get(row.id)).status,'interrupted');
  await assert.rejects(b.command(row.id,'resume'),/effect_outcome_unknown/);
  assert.equal(await fs.readFile(path.join(f.root,'a.txt'),'utf8'),'text');
});

test('notification clock, repeat, pause and missed execution are bounded',async t=>{
  const f=await fixture(t);
  await f.put({ scheduler:true,notifications:true });
  const notices=[];
  const scheduler=new Scheduler(f.agent.store,event=>notices.push(event),f.clock);
  t.after(()=>scheduler.close());
  const one=scheduler.save({ reminder:'test',next_at:2000 });
  const repeat=scheduler.save({ reminder:'repeat',next_at:3000,interval_ms:60000 });
  assert.equal(scheduler.tick().length,0);
  f.time(3000);
  assert.equal(scheduler.tick().length,2);
  assert.equal(scheduler.tick().length,0);
  assert.equal(scheduler.get(one.id).state,'delivered');
  assert.equal(scheduler.get(repeat.id).next_at,63000);
  scheduler.save({state:'paused'},repeat.id);
  f.time(64000);
  assert.equal(scheduler.tick().length,0);
  scheduler.save({state:'enabled'},repeat.id);
  f.time(999000);
  assert.equal(scheduler.tick().length,0);
  assert.ok(scheduler.get(repeat.id).next_at>999000);
});

test('conditional branches, independent reads, timeout and execution budget',async t=>{
  const f=await fixture(t), agent=f.agent;
  await fs.writeFile(path.join(f.root,'a.txt'),'fixture');
  const allowed=await create(f,[
    step('search','fs_search_files',{path:'.',query:'absent'}),
    {...step('skip','fs_read_file',{path:'missing.txt'},['search']),when:{step:'search',has_items:true}},
    step('read','fs_read_file',{path:'a.txt'}),step('meta','fs_get_metadata',{path:'a.txt'})
  ]);
  await approve(agent,allowed);
  const done=await until(agent,allowed.id,row=>row.status==='completed');
  assert.equal(done.steps.skip.status,'skipped');
  assert.equal(done.steps.read.started_at,done.steps.meta.started_at);
  assert.equal(done.calls,3);
  await f.put({maxMs:1000,autoPlan:true});
  f.reason(({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})));
  const timed=await create(f,undefined);
  const failed=await until(agent,timed.id,row=>row.status==='failed');
  assert.equal(failed.error,'task_timeout');
  assert.ok(failed.spent_ms>=900);
});

test('delete requires its own approval and retains an encrypted restoration copy',async t=>{
  const f=await fixture(t), agent=f.agent;
  const target=path.join(f.root,'record.txt');
  await fs.writeFile(target,'keep this backup');
  const created=await create(f,[step('remove','fs_delete_file',{path:'record.txt'})]);
  await approve(agent,created);
  const pending=await until(agent,created.id,row=>row.approval?.kind==='step');
  assert.equal(pending.approval.permission_scope,'DESTRUCTIVE');
  assert.equal(await fs.readFile(target,'utf8'),'keep this backup');
  await approve(agent,pending);
  const result=await until(agent,created.id,row=>row.status==='completed');
  await assert.rejects(fs.stat(target),{code:'ENOENT'});
  assert.equal(result.steps.remove.backup,'keep this backup');
});

test('concurrent tasks cannot both commit the same approved file revision',async t=>{
  const f=await fixture(t), agent=f.agent;
  await f.put({concurrency:2});
  const target=path.join(f.root,'same.txt');
  await fs.writeFile(target,'initial');
  const taskA=await create(f,[step('change','fs_write_file',{path:'same.txt',text:'first candidate'})]);
  const taskB=await create(f,[step('change','fs_write_file',{path:'same.txt',text:'second candidate'})]);
  await Promise.all([approve(agent,taskA),approve(agent,taskB)]);
  const pending=await Promise.all([taskA,taskB].map(item=>until(agent,item.id,row=>row.approval?.kind==='step')));
  assert.ok(pending.every(item=>item.approval.preview.before==='initial'));
  await Promise.all(pending.map(item=>approve(agent,item)));
  const results=await Promise.all(pending.map(item=>until(agent,item.id,row=>['failed','completed'].includes(row.status))));
  assert.deepEqual(results.map(row=>row.status).sort(),['completed','failed']);
  assert.match(await fs.readFile(target,'utf8'),/^(?:first|second) candidate$/);
});
