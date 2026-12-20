// Run with Electron and a local, authorized test avatar and speech pack.
const {app,BrowserWindow,ipcMain,screen}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {setTimeout:delay}=require('node:timers/promises');
const home=process.env.YACHIYO_VRM_TEST_HOME;
if(!home||!process.env.YACHIYO_VRM_PATH||!process.env.YACHIYO_POCKET_TEST_DIR)throw Error('Missing isolated test paths');
fs.mkdirSync(path.join(home,'config'));
fs.mkdirSync(path.join(home,'models'));
fs.symlinkSync(process.env.YACHIYO_POCKET_TEST_DIR,path.join(home,'models','pocket-ja'),'junction');
const log=(...values)=>fs.appendFileSync(path.join(home,'test.log'),values.join(' ')+'\n');
Object.assign(process.env,{YACHIYO_HOME:home,CODEX_HOME:path.join(home,'codex'),YACHIYO_CODEX_DATA_DIR:path.join(home,'codex'),
  YACHIYO_CODEX_CLI:path.join(home,'disabled-codex.exe'),CLAUDE_CONFIG_DIR:path.join(home,'claude'),
  GEMINI_CLI_HOME:path.join(home,'gemini'),HOST:'127.0.0.1',LUNA_TEST_KEY:'test'});
app.setPath('userData',path.join(home,'electron'));
app.on('window-all-closed',()=>{});
app.on('web-contents-created',(_,w)=>w.on('console-message',(_,level,msg,line,url)=>{
  if(level>=3 && url.startsWith('file:'))log('renderer',path.basename(url),line,msg.slice(0,140));
}));
async function port(server=http.createServer()){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const p=server.address().port;
  if(!server.listenerCount('request'))server.close();
  return p;
}
async function wait(probe,label){
  for(let i=0;i<150;i++){
    if(await probe())return;
    await delay(100);
  }
  throw Error('Timeout '+label);
}
async function test(){
  let suite,requests=0,receivedHint=false;
  const fixture=http.createServer(async(req,res)=>{
    let raw='';req.setEncoding('utf8');
    for await(const data of req)raw+=data;
    const body=JSON.parse(raw);requests++;
    receivedHint=body.messages.some(row=>row.role==='system' && row.content.includes('【JP】'));
    const content='【JP】こんにちは、月見ヤチヨです。今日もよろしくね！\n你好，今天也请多关照！';
    if(body.stream){
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end('data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
    }else res.end(JSON.stringify({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}));
  });
  const api='http://127.0.0.1:'+await port(fixture);
  const p=await port();
  Object.assign(process.env,{PORT:String(p),DESKTOP_LIVE2D_RPC_PORT:String(await port()),
    DESKTOP_GATEWAY_URL:'http://127.0.0.1:'+p,YACHIYO_PROVIDER_ALLOWED_ORIGINS:api});
  fs.writeFileSync(path.join(home,'config/providers.yaml'),JSON.stringify({active_provider:'fixture',providers:{
    fixture:{type:'openai_compatible',base_url:api+'/v1',model:'fixture',api_key_env:'LUNA_TEST_KEY'}}}));
  try{
    suite=await require('../apps/desktop-live2d/main/desktopSuite').startDesktopSuite({app,BrowserWindow,ipcMain,screen});
    const view=js=>suite.avatarWindow.webContents.executeJavaScript(js);
    const chat=js=>suite.chatWindow.webContents.executeJavaScript(js);
    log('stage',await view('document.querySelector("#vrm-missing").textContent'));
    assert.ok(await view('!!window.avatar'));
    log('loaded',await view('avatar.meta.metaVersion'),await view('Object.keys(avatar.expressionManager.expressionMap).length'));
    suite.avatarWindow.showInactive();
    suite.chatWindow.showInactive();
    await delay(1200);
    log('bounds',await view('JSON.stringify(document.querySelector("#stage canvas:last-child").getBoundingClientRect())'));
    fs.writeFileSync(path.join(home,'private.png'),(await suite.avatarWindow.capturePage()).toPNG());
    const status=()=>chat('desktopLive2dBridge.pocket("status")');
    const mouth=()=>view('avatar.expressionManager.getValue("aa")');
    assert.ok((await status()).ready);
    await chat('desktopLive2dBridge.sendChatInput({text:"你好"})');
    await wait(async()=>requests>0,'chat');
    assert.ok(receivedHint);
    log('LLM local fixture',requests);
    await wait(async()=>await mouth()>.05,'mouth');
    await wait(()=>suite.avatarWindow.webContents.isCurrentlyAudible(),'Electron audio output');
    log('lip open',await mouth(),'audio',suite.avatarWindow.webContents.isCurrentlyAudible());
    await wait(async()=>(await status()).phase==='idle','playback');
    await delay(300);
    assert.equal(await mouth(),0);
    assert.equal(requests,1);
    log('playback end + reset');
    await chat('desktopLive2dBridge.pocket("preview")');
    await wait(async()=>await mouth()>.05,'preview');
    await chat('desktopLive2dBridge.pocket("stop")');
    await delay(300);
    assert.equal(await mouth(),0);
    log('PASS stop');
    await chat('desktopLive2dBridge.pocket("preview")');
    await wait(async()=>await mouth()>.05,'interruptible playback');
    await chat('desktopLive2dBridge.sendChatInput({text:"再见"})');
    await wait(async()=>requests===2,'new request');
    await wait(async()=>(await status()).phase==='synthesizing','second synthesis');
    assert.equal(await mouth(),0);
    await chat('desktopLive2dBridge.pocket("stop")');
    await delay(600);
    assert.equal((await status()).phase,'idle');
    assert.equal(await mouth(),0);
    log('PASS interrupt + cancel');
  }finally{
    if(suite)await suite.stop();
    fixture.close();
  }
}
app.whenReady().then(test).then(()=>app.exit(0),e=>{log(e.stack);app.exit(1)});
