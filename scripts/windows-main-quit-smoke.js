const {app,BrowserWindow}=require('electron');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout: wait}=require('node:timers/promises');
const fs=require('node:fs/promises');
const path=require('node:path');
const net=require('node:net');
const assert=require('node:assert/strict');
const {runSmoke}=require('./desktop-live2d-smoke');

const home=process.env.YACHIYO_ACCEPTANCE_PROFILE;
if (!home) throw Error('Provide an isolated Windows acceptance profile directory');
const homeEnv={YACHIYO_HOME:home,CODEX_HOME:path.join(home,'codex'),YACHIYO_CODEX_CLI:path.join(home,'no-codex.exe'),
  YACHIYO_CODEX_DATA_DIR:path.join(home,'codex'),CLAUDE_CONFIG_DIR:path.join(home,'claude'),GEMINI_CLI_HOME:path.join(home,'gemini'),HOST:'127.0.0.1',
  DESKTOP_LIVE2D_RUNTIME_SUMMARY_PATH:path.join(home,'runtime-summary.json')};
const browserProfile=path.join(home,'electron');
app.setPath('userData',browserProfile);
const packaged=process.env.YACHIYO_ACCEPTANCE_PACKAGED_APP ?? process.env.YACHIYO_ACCEPTANCE_UNPACKED_APP;
async function bind(port) {
  const server=net.createServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
  const actual=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return actual;
}
async function released(port) {
  for(let retry=0;retry<60;retry++){
    try {await bind(port);return true;}
    catch(error){if(error.code!=='EADDRINUSE')throw error;}
    await wait(100);
  }
  return false;
}
async function run() {
  await fs.mkdir(home,{recursive:true});
  const port=await bind(0),rpcPort=await bind(0);
  const base='http://127.0.0.1:'+port;
  Object.assign(process.env,homeEnv,{PORT:String(port),DESKTOP_LIVE2D_RPC_PORT:String(rpcPort),DESKTOP_GATEWAY_URL:base});
  if(!packaged) require('../apps/desktop-live2d/main/electronMain');
  await app.whenReady();
  const waitForRuntime=async file=>{
    for(let it=0;it<120;it++){
      try {await fs.access(file);if((await fetch(base+'/health',{signal:AbortSignal.timeout(500)})).ok)return;}
      catch { /* Not listening yet. */ }
      await wait(125);
    }
    throw Error('Desktop runtime did not start');
  };
  const driver=async(host,method='GET',body)=>{
    const reply=await fetch(base+host,{method,signal:AbortSignal.timeout(5000),...(body?{
      headers:{'content-type':'application/json'},body:JSON.stringify(body)
    }:{})}).then(r=>r.json());
    assert.equal(reply.ok,true,reply.error);return reply;
  };
  const baseline=process.env.DESKTOP_LIVE2D_RUNTIME_SUMMARY_PATH;
  const timings=[];
  const probe=async file=>{
    await waitForRuntime(file);
    assert.equal((await runSmoke({summaryPath:file})).state.modelLoaded,true);
  };
  if(!packaged) {
    await probe(baseline);
    await driver('/api/onboarding/skip','POST',{});
    assert.ok(BrowserWindow.getAllWindows().length>=2);
    app.on('will-quit',event=>{
      event.preventDefault();
      void (async()=>{
        const ports=await Promise.all([released(port),released(rpcPort)]);
        assert.deepEqual(ports,[true,true]);
        await fs.writeFile(path.join(home,'result.json'),JSON.stringify({status:'PASS',normalQuit:true,ports}));
        app.exit(0);
      })().catch(fail);
    });
    app.quit();
    return;
  }
  const exe=await fs.realpath(packaged);
  const parent=path.dirname(home);
  assert.ok([path.join(parent,'offline-installer','win-unpacked','Yachiyo Luna.exe'),
    path.join(parent,'installed-final','Yachiyo Luna.exe')].includes(exe));
  for(let run=1;run<=2;run++) {
    const filename=path.join(home,'runtime-summary-'+run+'.json');
    const child=spawn(exe,['--user-data-dir='+browserProfile],{stdio:'ignore',cwd:path.dirname(exe),shell:false,windowsHide:true,
      env:{...process.env,DESKTOP_LIVE2D_RUNTIME_SUMMARY_PATH:filename}});
    const exited=once(child,'exit');
    const started=performance.now();
    try {
      await probe(filename);timings.push(Math.round(performance.now()-started));
      if(run===1) {
        await driver('/api/onboarding/skip','POST',{});
        const fixtureKey='isolated-acceptance-provider-key';
        await driver('/api/config/providers/config','PUT',{config:{active_provider:'acceptance',
          providers:{acceptance:{type:'openai_compatible',base_url:'https://api.openai.com/v1',model:'gpt-4o-mini',api_key:fixtureKey}}}});
        const exportConfig=await driver('/api/config/providers/raw');
        assert.doesNotMatch(exportConfig.yaml,/isolated-acceptance-provider-key|api_key_ciphertext/);
        assert.match(await fs.readFile(path.join(home,'config','providers.yaml'),'utf8'),/api_key_ciphertext/);
      } else {
        const config=await driver('/api/config/providers/config');
        assert.equal(config.data.active_provider,'acceptance');
        assert.equal(config.data.providers.acceptance.has_api_key,true);
      }
    } finally {
      // Simulate a forced close of the child created by this fixture only.
      if(child.exitCode===null&&child.signalCode===null) child.kill();
      await exited;
    }
    const ports=await Promise.all([released(port),released(rpcPort)]);
    assert.deepEqual(ports,[true,true]);
  }
  await fs.writeFile(path.join(home,'result.json'),JSON.stringify({status:'PASS',packaged:true,forcedExit:true,timings}));
  app.exit(0);
}
async function fail(error) {
  await fs.writeFile(path.join(home,'failure.txt'),error.stack||String(error));
  app.exit(1);
}
run().catch(fail);
