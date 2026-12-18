const {app,BrowserWindow,ipcMain,screen}=require('electron');
const assert=require('node:assert/strict');
const os=require('node:os');
const fs=require('node:fs/promises');
const path=require('node:path');
const net=require('node:net');
const WebSocket=require('ws');
const {setTimeout:wait}=require('node:timers/promises');
const {startDesktopSuite}=require('../apps/desktop-live2d/main/desktopSuite');
const {runSmoke}=require('./desktop-live2d-smoke');

const home=process.env.YACHIYO_ACCEPTANCE_PROFILE;
const node=process.env.YACHIYO_TEST_NODE;
const minutes=Number(process.env.YACHIYO_ACCEPTANCE_MINUTES ?? 30);
if(!home||!node||!Number.isInteger(minutes)||minutes<0||minutes>240) throw Error('A dedicated profile, Node executable, and valid duration are required');
process.env.YACHIYO_HOME=home;
process.env.CODEX_HOME=path.join(home,'codex');
process.env.YACHIYO_CODEX_DATA_DIR=process.env.CODEX_HOME;
process.env.YACHIYO_CODEX_CLI=path.join(home,'disabled-codex.exe');
process.env.CLAUDE_CONFIG_DIR=path.join(home,'claude');
process.env.GEMINI_CLI_HOME=path.join(home,'gemini');
process.env.HOST='127.0.0.1';
app.setPath('userData',path.join(home,'electron'));
app.on('window-all-closed',()=>{});

async function port() {
  const server=net.createServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const result=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return result;
}
async function free(port) {
  const server=net.createServer();
  try {
    await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
    await new Promise(resolve=>server.close(resolve));
    return true;
  } catch(error){if(error.code==='EADDRINUSE')return false;throw error;}
}
async function productPages(web,base,request) {
  const fixtures=process.env.YACHIYO_ACCEPTANCE_VOICE_FIXTURES;
  if(!fixtures) throw Error('The existing synthetic WAV fixture directory is required');
  const check=async selector=>{
    for(let attempt=0;attempt<80;attempt++) {
      if(await web.webContents.executeJavaScript('Boolean(document.querySelector('+JSON.stringify(selector)+'))'))return;
      await wait(50);
    }
    throw Error('Page did not render '+selector);
  };
  await web.loadURL(base+'/config-v2.html');
  for(const tab of ['providers','activity','memory','asr','modelControl','behavior']) {
    await check('[data-tab-id="'+tab+'"]');
    await web.webContents.executeJavaScript('void document.querySelector('+JSON.stringify('[data-tab-id="'+tab+'"]')+').click()');
    await check('#cv2-settings:not([hidden]) label');
  }
  const status=await request('config/asr');
  const modelPath=path.join(os.homedir(),'yachiyo','models','ggml-base.bin');
  const saved=await request('config/asr','PUT',{config:{...status.config,enabled:true,backend:'whisper',modelPath,language:'auto',device:'cpu'}});
  assert.equal(saved.backend,'whisper');
  const reloaded=await request('config/asr');
  assert.equal(reloaded.config.modelPath,modelPath);
  assert.equal(reloaded.config.language,'auto');
  const asr=[];
  for(const language of ['zh','ja','en']) {
    const audio=await fs.readFile(path.join(fixtures,language+'.wav'));
    const time=performance.now();
    const response=await web.webContents.executeJavaScript(`(async()=>{
      const wav=Uint8Array.from(atob(${JSON.stringify(audio.toString('base64'))}),char=>char.charCodeAt(0));
      const result=await fetch('/api/config/asr/test',{method:'POST',headers:{'Content-Type':'application/octet-stream',
        'X-Yachiyo-ASR-Revision':${JSON.stringify(reloaded.revision)}},body:wav});
      return result.json();
    })()`);
    assert.equal(response.ok,true,response.error);
    const text=response.data.text;
    assert.match(text,language==='en'?/[a-z]{4}/i:language==='ja'?/[\u3040-\u30ff]/:/[\u4e00-\u9fff]/);
    asr.push({language,text,elapsedMs:Math.round(performance.now()-time)});
  }
  const views=[['agent.html','#agent-create input'],['ecosystem.html','#eco-servers article'],
    ['usage.html','.usage-shell'],['config-v2.html','[data-tab-id="providers"]']];
  for(const [page,selector] of views) {
    await web.loadURL(base+'/'+page);
    await check(selector);
    assert.equal(await web.webContents.executeJavaScript('typeof require'),'undefined');
  }
  await web.webContents.executeJavaScript("localStorage.setItem('yachiyo_theme_v1','light')");
  web.setSize(480,720);
  await web.reload();
  await check('[data-theme="light"]');
  assert.ok(await web.webContents.executeJavaScript('window.innerWidth<=500'));
  await web.webContents.executeJavaScript("localStorage.setItem('yachiyo_theme_v1','dark')");
  await web.reload();
  await check('[data-theme="dark"]');
  return {asr,tabs:6,pages:views.length,width:await web.webContents.executeJavaScript('window.innerWidth')};
}
async function main() {
  await fs.mkdir(home,{recursive:true});
  const log=path.join(home,'samples.jsonl');
  const record=value=>fs.appendFile(log,JSON.stringify({at:new Date().toISOString(),...value})+'\n');
  const gatewayPort=await port(),rpcPort=await port(),base='http://127.0.0.1:'+gatewayPort;
  Object.assign(process.env,{PORT:String(gatewayPort),DESKTOP_LIVE2D_RPC_PORT:String(rpcPort),DESKTOP_GATEWAY_URL:base});
  const start=performance.now();
  let suite,socket,web,observed=0;
  const request=async(route,method='GET',body={})=>{
    const result=await fetch(base+'/api/'+route,{method,signal:AbortSignal.timeout(8000),
      ...(method==='GET'?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})}).then(value=>value.json());
    assert.equal(result.ok,true,result.error);return result.data;
  };
  try {
    suite=await startDesktopSuite({app,BrowserWindow,ipcMain,screen});
    const gatewayReadyMs=Math.round(performance.now()-start);
    suite.showPetWindows();
    const ipc=await runSmoke({summaryPath:suite.config.runtimeSummaryPath});
    assert.equal(ipc.state.modelLoaded,true);
    const live2dReadyMs=Math.round(performance.now()-start);
    socket=new WebSocket(base.replace(/^http/,'ws')+'/ws?activity=1');
    socket.on('message',()=>observed++);
    await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
    const fixture=path.resolve(__dirname,'../test/fixtures/mcp-stdio.cjs');
    const mcpStart=performance.now();
    await request('ecosystem/servers/soak','PUT',{name:'Isolated lifecycle fixture',command:node,args:[fixture],cwd:path.dirname(fixture),
      enabled:true,auto_start:false,timeout:3000});
    const preview=await request('ecosystem/servers/soak/preview','POST');
    const launched=await request('ecosystem/servers/soak/start','POST',{nonce:preview.nonce});
    assert.equal(launched.status,'connected');
    const mcpReadyMs=Math.round(performance.now()-mcpStart);
    web=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
    await web.loadURL(base+'/config-v2.html');
    const firstPageMs=Math.round(performance.now()-start);
    if(process.env.YACHIYO_ACCEPTANCE_UI==='1') await record({kind:'ui',...await productPages(web,base,request)});
    await record({kind:'ready',mainPid:process.pid,gatewayPort,rpcPort,gatewayReadyMs,live2dReadyMs,mcpReadyMs,firstPageMs,appMetrics:app.getAppMetrics()});
    const deadline=Date.now()+minutes*60000;
    do {
      const state=await request('ecosystem/status');
      assert.equal(state.connected,1);
      assert.equal(socket.readyState,WebSocket.OPEN);
      assert.ok(observed>0);
      const database={};
      for(const name of ['agent','memory','usage']) database[name]=(await fs.stat(path.join(home,'data',name+'.sqlite'))).size;
      await record({kind:'sample',appMetrics:app.getAppMetrics(),connectedMcp:state.connected,socket:socket.readyState,
        wsEvents:observed,mainActiveResources:process.getActiveResourcesInfo(),database});
      if(Date.now()>=deadline)break;
      await wait(Math.min(60000,deadline-Date.now()));
    } while(true);
  } catch(error) {
    await fs.writeFile(path.join(home,'failure.txt'),error.stack||String(error));
    throw error;
  } finally {
    socket?.close();
    web?.destroy();
    await suite?.stop();
  }
  const released=await Promise.all([free(gatewayPort),free(rpcPort)]);
  await record({kind:'stopped',released});
  assert.deepEqual(released,[true,true]);
  await fs.writeFile(path.join(home,'result.json'),JSON.stringify({status:'PASS',minutes}));
}
app.whenReady().then(main).then(()=>app.exit(0),async error=>{
  await fs.writeFile(path.join(home,'failure.txt'),error.stack||String(error));
  app.exit(1);
});
