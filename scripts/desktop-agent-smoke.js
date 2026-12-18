const { app,BrowserWindow,ipcMain,screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const WebSocket = require('ws');
const { startDesktopSuite } = require('../apps/desktop-live2d/main/desktopSuite');
const { runSmoke } = require('./desktop-live2d-smoke');
const { defaults } = require('../apps/runtime/agent/store');

const temp = process.platform==='win32' ? path.join(os.homedir(),'Documents') : os.tmpdir();
const home = process.env.YACHIYO_AGENT_SMOKE_HOME ?? fs.mkdtempSync(path.join(temp,'yachiyo-agent-smoke-'));
process.env.YACHIYO_HOME=home;
process.env.CODEX_HOME=path.join(home,'codex');
process.env.CLAUDE_CONFIG_DIR=path.join(home,'claude');
process.env.GEMINI_CLI_HOME=path.join(home,'gemini');
app.setPath('userData',path.join(home,'electron'));
const wait = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const step = (step_id,tool_name,args,dependencies=[])=>({step_id,tool_name,arguments:args,dependencies,
  description:tool_name,expected_result:'verified fixture result' });

async function listen(server) {
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return server.address().port;
}
async function port() {
  const server=net.createServer(), value=await listen(server);
  await new Promise(resolve=>server.close(resolve));
  return value;
}

async function main(){
  process.env.PORT=String(await port());
  process.env.DESKTOP_LIVE2D_RPC_PORT=String(await port());
  const base='http://127.0.0.1:'+process.env.PORT;
  process.env.DESKTOP_GATEWAY_URL=base;
  const project=path.join(home,'authorized-project');
  await fsp.mkdir(project,{recursive:true});
  await fsp.writeFile(path.join(project,'source.txt'),'Deterministic testing only. Count: 7.');
  const plan=[step('read','fs_read_file',{path:'source.txt'}),step('report','compose_report',{instruction:'Summarize the count'},['read']),
    step('save','fs_create_file',{path:'report.md',from_step:'report'},['report'])];
  const report='Fixture report. Count equals 7.';
  let modelRequests=0;
  const mock=http.createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    const planning=String(body.messages?.[0]?.content).includes('JSON array');
    modelRequests++;
    if (!planning) assert.match(JSON.stringify(body.messages),/Count: 7/);
    await wait(planning ? 1800:1250);
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content:planning?JSON.stringify(plan):report},finish_reason:'stop'}]}));
  });
  const origin='http://127.0.0.1:'+await listen(mock);
  process.env.YACHIYO_PROVIDER_ALLOWED_ORIGINS=origin;
  process.env.YACHIYO_AGENT_TEST_KEY='fixture-key';
  await fsp.mkdir(path.join(home,'config'),{recursive:true});
  await fsp.writeFile(path.join(home,'config','providers.yaml'),JSON.stringify({ active_provider:'mock',providers:{
    mock:{type:'openai_compatible',base_url:origin,model:'fixture-planner',api_key_env:'YACHIYO_AGENT_TEST_KEY'}
  }}));
  let suite, web, events;
  const notices=[];
  const call=async(route,method='GET',body,expectOk=true)=>{
    const response=await fetch(base+'/api/agent'+route,{method,
      ...(body===undefined ? {} : {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    const data=await response.json();
    if(expectOk)assert.equal(data.ok,true,data.error);
    return expectOk?data.data:data;
  };
  const until=async(fn,label)=>{
    for(let i=0;i<100;i++){const value=await fn();if(value)return value;await wait(80);}
    throw Error('not observed: '+label);
  };
  const inspect=id=>call('/tasks/'+id);
  const state=(id,status)=>until(async()=>{const row=await inspect(id);return row.status===status?row:null;},status);
  const approve=task=>call('/tasks/'+task.id+'/approve','POST',{id:task.approval.id,binding:task.approval.binding});
  try{
    suite=await startDesktopSuite({app,BrowserWindow,ipcMain,screen});
    suite.showPetWindows();
    assert.equal((await runSmoke({summaryPath:suite.config.runtimeSummaryPath})).state.modelLoaded,true);
    events=new WebSocket(base.replace(/^http/,'ws')+'/ws?activity=1');
    events.on('message',raw=>{const message=JSON.parse(String(raw));if(message.params?.name==='agent.activity')notices.push(message.params.data);});
    await new Promise((resolve,reject)=>{events.once('open',resolve);events.once('error',reject);});
    if(process.env.YACHIYO_AGENT_SMOKE_PHASE==='resume'){
      const id=(await fsp.readFile(path.join(home,'resume.txt'),'utf8')).trim();
      assert.equal((await inspect(id)).status,'interrupted');
      const resumed=await call('/tasks/'+id+'/resume','POST',{});
      await approve(resumed);
      await state(id,'completed');
      assert.equal(modelRequests,0);
      console.log('AGENT_RESTART_PASS',JSON.stringify({id}));
      return;
    }
    await call('/settings','PUT',{config:{...defaults,enabled:true,autoPlan:true,writes:true,scheduler:true,notifications:true,
      roots:[project],plannerOrigins:[origin]}});
    const behavior=base+'/api/config/desktop-live2d/behavior';
    const current=(await(await fetch(behavior)).json()).data;
    const { invokeLive2dRpc } = require('../apps/runtime/tooling/adapters/live2d').__internal;
    const model=(await invokeLive2dRpc({method:'behavior.status'})).catalog;
    const expression=model.expressions.at(-1);
    assert.ok(expression);
    assert.equal((await fetch(behavior,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      revision:current.revision,config:{...current.config,enabled:true,emotion:true,expressions:true,
        models:{[model.model]:{thinking:[{expression}]}}}
    })})).status,200);
    await wait(1300);
    web=new BrowserWindow({show:false});
    await web.loadURL(base+'/agent.html');
    await until(()=>web.webContents.executeJavaScript("Boolean(document.querySelector('#agent-create input'))"),'dashboard');
    const started=performance.now();
    const task=await call('/tasks','POST',{title:'Fixture analysis',description:'Read source.txt, summarize it and create a report.',
      root:project,shareFiles:true,session_id:suite.summary.currentSessionId});
    await until(async()=>{
      const live=await invokeLive2dRpc({method:'behavior.status'});
      return live.state?.mood==='thinking' && live.catalog.state.expression===expression;
    },'real Live2D planning expression');
    const planned=await state(task.id,'awaiting_approval');
    const planMs=Math.round(performance.now()-started);
    assert.equal(planned.plan.length,3);
    await approve(planned);
    const pending=await until(async()=>{const item=await inspect(task.id);return item.approval?.kind==='step'?item:null;},'write preview');
    assert.equal(pending.approval.preview.after,report);
    await assert.rejects(fsp.stat(path.join(project,'report.md')),{code:'ENOENT'});
    assert.equal((await call('/tasks/'+task.id+'/approve','POST',{id:pending.approval.id,binding:'wrong'},false)).error,'approval_invalid');
    await web.loadURL(base+'/agent.html?review=1#'+task.id);
    await until(()=>web.webContents.executeJavaScript(`
      (()=>{const root=document.getElementById('agent-detail');const button=[...root.querySelectorAll('button')].find(x=>x.textContent==='授权');
        if(!button || !root.textContent.includes('Fixture report'))return false;button.click();return true;})()
    `),'dashboard approved preview');
    const completed=await state(task.id,'completed');
    assert.equal(await fsp.readFile(path.join(project,'report.md'),'utf8'),report);
    assert.ok(completed.history.some(event=>event.kind==='task_completed'));
    assert.doesNotMatch(JSON.stringify(notices),/Count: 7|Fixture report/);
    const denied=await call('/tasks','POST',{title:'Outside',description:'outside',root:project,
      plan:[step('read','fs_read_file',{path:'../outside.txt'})]},false);
    assert.equal(denied.error,'path_forbidden');
    const schedule=await call('/schedules','POST',{reminder:'Agent fixture reminder',next_at:Date.now()+800});
    await until(()=>notices.some(event=>event.kind==='reminder_due' && event.id===schedule.id),'scheduled notification');
    const paused=await call('/tasks','POST',{title:'Pause while running',description:'Test pause and resume',
      root:project,shareFiles:true,plan:plan.slice(0,2)});
    await approve(paused);
    await until(async()=>{
      const row=await inspect(paused.id);
      return row.status==='running' && row.steps.report?.status==='started';
    },'in-progress agent operation');
    await call('/tasks/'+paused.id+'/pause','POST',{});
    const pausedState=await state(paused.id,'paused');
    assert.equal(pausedState.steps.read.status,'done');
    await wait(180);
    const resumed=await call('/tasks/'+paused.id+'/resume','POST',{});
    assert.equal(resumed.status,'awaiting_approval');
    await approve(resumed);
    const resumedComplete=await state(paused.id,'completed');
    assert.equal(resumedComplete.history.filter(row=>row.kind==='step_completed' && row.step==='read').length,1);
    const cancelled=await call('/tasks','POST',{title:'Cancel',description:'Cancel before execution',root:project,plan:[plan[0]]});
    await call('/tasks/'+cancelled.id+'/cancel','POST',{});
    await state(cancelled.id,'cancelled');
    await call('/settings','PUT',{config:defaults});
    assert.equal((await call('/tasks','POST',{title:'Disabled',description:'disabled',root:project},false)).error,'agent_disabled');
    await call('/settings','PUT',{config:{...defaults,enabled:true,roots:[project]}});
    const waiting=await call('/tasks','POST',{title:'Restart',description:'resume after restart',root:project,plan:[plan[0]]});
    await fsp.writeFile(path.join(home,'resume.txt'),waiting.id);
    const db=path.join(home,'data','agent.sqlite');
    assert.equal(fs.readFileSync(db).includes(Buffer.from(report)),false);
    console.log('AGENT_ELECTRON_PASS',JSON.stringify({ planMs,steps:completed.plan.length,modelRequests,dbBytes:fs.statSync(db).size }));
  } finally {
    events?.close();web?.destroy();
    if(suite)await suite.stop();
    await new Promise(resolve=>mock.close(resolve));
  }
}
app.whenReady().then(main).then(()=>app.exit(0),error=>{console.error('AGENT_ELECTRON_FAIL',error.stack || error);app.exit(1);});
