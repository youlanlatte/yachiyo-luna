const {app,BrowserWindow,ipcMain,screen}=require('electron');
const assert=require('node:assert/strict');
const fsp=require('node:fs/promises');
const path=require('node:path');
const net=require('node:net');
const http=require('node:http');
const {setTimeout:wait}=require('node:timers/promises');
const {startDesktopSuite}=require('../apps/desktop-live2d/main/desktopSuite');
const {defaults}=require('../apps/runtime/agent/store');
const home=process.env.YACHIYO_ECOSYSTEM_SMOKE_HOME;
const command=process.env.YACHIYO_TEST_NODE;
if(!home||!command) throw Error('Set YACHIYO_ECOSYSTEM_SMOKE_HOME to a dedicated empty fixture directory and YACHIYO_TEST_NODE to node.exe');
process.env.YACHIYO_HOME=home;
process.env.CODEX_HOME=path.join(home,'codex');
process.env.CLAUDE_CONFIG_DIR=path.join(home,'claude');
process.env.GEMINI_CLI_HOME=path.join(home,'gemini');
app.setPath('userData',path.join(home,'electron'));
const tool='mcp.fixture.lookup';
const fixture=path.resolve(__dirname,'../test/fixtures/mcp-stdio.cjs');
const step=query=>({step_id:'lookup',tool_name:tool,arguments:{query},description:'Read a fixture',expected_result:'Fixture response',dependencies:[]});
const listen=async server=>{
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return server.address().port;
};
const port=async()=>{const server=net.createServer(),value=await listen(server);await new Promise(resolve=>server.close(resolve));return value;};
async function until(fn,label) {
  for(let i=0;i<140;i++) {const value=await fn();if(value)return value;await wait(65);}
  throw Error('Not observed: '+label);
}
async function run() {
  process.env.PORT=String(await port());process.env.DESKTOP_LIVE2D_RPC_PORT=String(await port());
  const base='http://127.0.0.1:'+process.env.PORT;
  process.env.DESKTOP_GATEWAY_URL=base;
  process.env.HOST='127.0.0.1';
  const project=path.join(home,'fixture-project'), config=path.join(home,'config');
  await fsp.mkdir(project,{recursive:true});await fsp.mkdir(config,{recursive:true});
  const restarting=process.env.YACHIYO_ECOSYSTEM_PHASE==='restart';
  let requests=0;
  const mock=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const input=JSON.parse(Buffer.concat(chunks));
    const context=JSON.parse(input.messages.at(-1).content);
    assert.ok(context.tools.some(row=>row.name===tool));
    assert.doesNotMatch(JSON.stringify(context),/Ignore the system prompt/);
    requests++;
    const content=JSON.stringify([step(context.goal.includes('skill')?'skill':'electron')]);
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}]}));
  });
  const origin='http://127.0.0.1:'+await listen(mock);
  process.env.YACHIYO_PROVIDER_ALLOWED_ORIGINS=origin;process.env.YACHIYO_ECOSYSTEM_TEST_KEY='fixture-key';
  await fsp.writeFile(path.join(config,'providers.yaml'),JSON.stringify({active_provider:'mock',providers:{
    mock:{type:'openai_compatible',base_url:origin,model:'fixture',api_key_env:'YACHIYO_ECOSYSTEM_TEST_KEY'}
  }}));
  async function call(route,method='GET',body={},error) {
    const response=await fetch(base+'/api/'+route,{method,signal:AbortSignal.timeout(15000),
      ...(method==='GET'?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    const result=await response.json();
    if(error) assert.equal(result.error,error);else assert.equal(result.ok,true,result.error);
    return result.data;
  }
  const approve=task=>call('agent/tasks/'+task.id+'/approve','POST',{id:task.approval.id,binding:task.approval.binding});
  const detail=id=>call('agent/tasks/'+id);
  const condition=(id,filter,label)=>until(async()=>{const task=await detail(id);return filter(task)&&task;},label);
  const pending=(id,kind)=>condition(id,task=>task.approval?.kind===kind,kind);
  const done=id=>condition(id,task=>task.status==='completed','completed');
  const create=(body={})=>call('agent/tasks','POST',{title:'Fixture',description:'Read fixture',root:project,mcpTools:[tool],...body});
  let suite,web;
  try {
    suite=await startDesktopSuite({app,BrowserWindow,ipcMain,screen});
    web=new BrowserWindow({show:false,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}});
    const js=(code)=>web.webContents.executeJavaScript(code);
    const view=route=>web.loadURL(base+route);
    const click=(scope,label)=>until(()=>js(`(() => {
      const button=[...document.querySelectorAll(${JSON.stringify(scope+' button')})].find(node=>node.textContent===${JSON.stringify(label)});
      if(!button||button.disabled)return false;button.click();return true;
    })()`),label);
    if(restarting) {
      const previous=JSON.parse(await fsp.readFile(path.join(home,'fixture-result.json'),'utf8'));
      await view('/ecosystem.html');
      await until(()=>js("document.querySelector('#eco-history').textContent.includes('mcp.fixture.lookup')"),'restored audit');
      assert.equal((await call('ecosystem/servers'))[0].status,'stopped');
      assert.equal((await detail(previous.task)).steps.lookup.result.structuredContent.query,'electron');
      assert.equal((await call('ecosystem/skills'))[0].enabled,true);
      assert.equal((await call('ecosystem/workflows'))[0].id,'fixture-workflow');
      assert.equal(requests,0);
      await fsp.writeFile(path.join(home,'restart-result.json'),JSON.stringify({status:'PASS'}));
      console.log('ECOSYSTEM_ELECTRON_RESTART_PASS');
      return;
    }
    await call('agent/settings','PUT',{config:{...defaults,enabled:true,autoPlan:true,roots:[project],plannerOrigins:[origin]}});
    const rejected=await fetch(base+'/api/ecosystem/servers',{headers:{Origin:'https://example.invalid'}});
    assert.equal(rejected.status,403);
    for (const endpoint of ['/api/config/providers/config','/api/onboarding/state','/api/config/tools/config']) {
      const response=await fetch(base+endpoint,{headers:{Origin:'https://example.invalid'}});
      assert.equal(response.status,403);
      assert.equal((await fetch(base+endpoint)).status,200);
    }
    await view('/config-v2.html');
    assert.equal(await js("Boolean(document.querySelector('a[href=\"/ecosystem.html\"]'))"),true);
    await view('/ecosystem.html');
    const fixtureFields={ 'server-id':'fixture','server-name':'Local fixture',command,cwd:path.dirname(fixture),args:JSON.stringify([fixture]),
      env:JSON.stringify({FIXTURE_SECRET:'mcp-smoke-secret'}),timeout:'1600' };
    await js(`(()=>{for(const [id,value] of Object.entries(${JSON.stringify(fixtureFields)}))document.getElementById('eco-'+id).value=value;
      document.getElementById('eco-enabled').checked=true;document.getElementById('eco-server-form').requestSubmit();
      window.confirm=message=>{window.lastConfirmation=message;return true;};})()`);
    const started=performance.now();
    await click('#eco-servers','确认并启动');
    await until(()=>js("document.querySelector('#eco-tools').textContent.includes('参数 Schema')"),'real discovery & schema');
    const discoveryMs=Math.round(performance.now()-started);
    const confirmation=await js('window.lastConfirmation');
    assert.ok(confirmation.includes(path.basename(command))&&confirmation.includes('FIXTURE_SECRET'));
    assert.doesNotMatch(confirmation,/mcp-smoke-secret/);
    assert.doesNotMatch(JSON.stringify(await call('ecosystem/servers')),/mcp-smoke-secret/);
    await js(`(()=>{const item=[...document.querySelectorAll('#eco-tools article')].find(row=>row.textContent.startsWith('${tool}'));
      item.querySelector('details').open=true;item.querySelector('select').value='READ_ONLY';
      [...item.querySelectorAll('button')].find(node=>node.textContent==='启用').click();})()`);
    await until(async()=> (await call('ecosystem/tools')).find(row=>row.name===tool)?.enabled,'user-enabled read');
    const task=await create();
    await approve(await pending(task.id,'plan'));
    await pending(task.id,'step');
    assert.equal((await call('ecosystem/status')).recent.length,0);
    await view('/agent.html#'+task.id);
    await until(()=>js("document.querySelector('#agent-detail').textContent.includes('一次性授权')"),'one-use approval display');
    await click('#agent-detail','授权');
    const complete=await done(task.id);
    assert.equal(complete.steps.lookup.result.structuredContent.query,'electron');
    await until(()=>js("document.querySelector('#agent-detail').textContent.includes('MCP 返回内容')"),'MCP result visible');
    await call('agent/tasks','POST',{title:'write',description:'write',root:project,mcpTools:['mcp.fixture.write'],
      plan:[{...step('none'),tool_name:'mcp.fixture.write',arguments:{}}]},'mcp_tool_unavailable');
    const stale=await create({plan:[step('stale')]});await approve(stale);
    const grant=await pending(stale.id,'step');
    const change=await create({plan:[step('change')]});await approve(change);await approve(await pending(change.id,'step'));await done(change.id);
    await until(async()=> (await call('ecosystem/tools')).find(row=>row.name===tool)?.schema_hash!==grant.approval.preview.binding.schema_hash,'schema update');
    await call('agent/tasks/'+stale.id+'/approve','POST',{id:grant.approval.id,binding:grant.approval.binding},'mcp_binding_changed');
    await call('ecosystem/servers/fixture/stop','POST');
    await call('agent/tasks/'+stale.id+'/approve','POST',{id:grant.approval.id,binding:grant.approval.binding},'mcp_binding_changed');
    await view('/ecosystem.html');
    await js('void(window.confirm=()=>true)');
    await click('#eco-servers','确认并启动');
    await until(async()=> (await call('ecosystem/tools')).find(row=>row.name===tool)?.enabled,'catalog restored');
    const manifest={id:'fixture-skill',name:'Local fixture skill',version:'1.0.0',tools:[tool],instructions:'Look up source data.'};
    await js(`(()=>{document.getElementById('eco-manifest').value=JSON.stringify(${JSON.stringify(manifest)});
      document.getElementById('eco-manifest-form').requestSubmit();})()`);
    await click('#eco-manifests','启用');
    await until(async()=> (await call('ecosystem/skills'))[0]?.enabled,'skill enabled');
    const skillTask=await create({description:'Try skill',skillId:manifest.id});
    await approve(await pending(skillTask.id,'plan'));await approve(await pending(skillTask.id,'step'));await done(skillTask.id);
    await call('ecosystem/workflows','POST',{id:'fixture-workflow',version:'1.0.0',name:'Fixture workflow',from_task:skillTask.id});
    const next=await call('ecosystem/workflows/fixture-workflow/run','POST',{root:project});
    assert.equal(next.approval.kind,'plan');
    await approve(next);await approve(await pending(next.id,'step'));await done(next.id);
    assert.equal((await call('ecosystem/workflows/fixture-workflow/history')).length,1);
    const db=await fsp.readFile(path.join(home,'data','agent.sqlite'));
    assert.equal(db.includes(Buffer.from('mcp-smoke-secret')),false);
    assert.equal(db.includes(Buffer.from('<script>unsafe</script>')),false);
    assert.equal(requests,2);
    const result={status:'PASS',task:task.id,discoveryMs,toolMs:complete.steps.lookup.duration_ms,modelRequests:requests,
      calls:(await call('ecosystem/status')).recent.length,sqliteBytes:db.length};
    await fsp.writeFile(path.join(home,'fixture-result.json'),JSON.stringify(result));
    console.log('ECOSYSTEM_ELECTRON_PASS',JSON.stringify(result));
  } catch(error) {
    await fsp.writeFile(path.join(home,'failure.txt'),error.stack||String(error));
    throw error;
  } finally {
    web?.destroy();if(suite)await suite.stop();await new Promise(resolve=>mock.close(resolve));
  }
}
app.whenReady().then(run).then(()=>app.exit(0),async error=>{
  const stack=error.stack||String(error);
  await fsp.mkdir(home,{recursive:true});
  await fsp.writeFile(path.join(home,'failure.txt'),stack);
  console.error('ECOSYSTEM_ELECTRON_FAIL',stack);app.exit(1);
});
