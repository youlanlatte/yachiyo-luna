const { app, BrowserWindow, ipcMain, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { startDesktopSuite } = require('../apps/desktop-live2d/main/desktopSuite');
const { GatewayRuntimeClient } = require('../apps/desktop-live2d/main/gatewayRuntimeClient');
const { defaults } = require('../apps/runtime/memory/policy');

const home = process.env.YACHIYO_MEMORY_SMOKE_HOME || fs.mkdtempSync(path.join(os.tmpdir(),'yachiyo-memory-smoke-'));
process.env.YACHIYO_HOME = home;
process.env.CODEX_HOME = path.join(home,'codex');
process.env.CLAUDE_CONFIG_DIR = path.join(home,'claude');
process.env.GEMINI_CLI_HOME = path.join(home,'gemini');
app.setPath('userData',path.join(home,'electron'));
const file = path.join(home,'data','memory.sqlite');
const pause = ms => new Promise(resolve => setTimeout(resolve,ms));

async function listen(server) {
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return server.address().port;
}
async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  process.env.PORT = String(await freePort());
  process.env.DESKTOP_LIVE2D_RPC_PORT = String(await freePort());
  const base = 'http://127.0.0.1:' + process.env.PORT;
  process.env.DESKTOP_GATEWAY_URL = base;
  const observed = [];
  const mock = http.createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks));
    const recall = request.messages.filter(row => typeof row.content === 'string' && row.content.startsWith('Historical memory data'));
    observed.push({ recall, tools:request.tools });
    const row = recall.length ? JSON.parse(recall[0].content.split('\n')[1])[0] : null;
    const content = row?.content ?? 'No recalled preference';
    if (request.stream) {
      res.writeHead(200,{ 'Content-Type':'text/event-stream' });
      res.end('data: '+JSON.stringify({ choices:[{ index:0,delta:{content},finish_reason:null }] })+
        '\n\ndata: '+JSON.stringify({ choices:[{ index:0,delta:{},finish_reason:'stop' }] })+'\n\ndata: [DONE]\n\n');
    } else {
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({ choices:[{ index:0,message:{role:'assistant',content},finish_reason:'stop' }] }));
    }
  });
  const origin = 'http://127.0.0.1:' + await listen(mock);
  process.env.YACHIYO_PROVIDER_ALLOWED_ORIGINS = origin;
  process.env.YACHIYO_MEMORY_TEST_KEY = 'loopback-test-key';
  fs.mkdirSync(path.join(home,'config'),{ recursive:true });
  fs.writeFileSync(path.join(home,'config','providers.yaml'),JSON.stringify({ active_provider:'mock', providers:{
    mock:{ type:'openai_compatible',base_url:origin,model:'deterministic-test',api_key_env:'YACHIYO_MEMORY_TEST_KEY' }
  }}));
  const start = () => startDesktopSuite({ app,BrowserWindow,ipcMain,screen });
  let suite;
  const api = async (route,method = 'GET',body) => {
    const response = await fetch(base+'/api/memory'+route,{ method,
      ...(body ? { headers:{ 'Content-Type':'application/json' },body:JSON.stringify(body) } : {}) });
    const value = await response.json();
    assert.equal(value.ok,true,value.error);
    return value.data;
  };
  const run = async (sessionId,input) => {
    const client = new GatewayRuntimeClient({ gatewayUrl:base,sessionId });
    return await client.runInput({ input,permissionLevel:'high' });
  };
  const config = { ...defaults,enabled:true,injection:true,allowedOrigins:[origin] };
  try {
    suite = await start();
    assert.equal((await api('/status')).encrypted,true);
    if (process.env.YACHIYO_MEMORY_SMOKE_PHASE === 'verify') {
      const result = await run('after-electron-restart','Which moonstone theme?');
      assert.equal(result.output,'No recalled preference');
      assert.deepEqual((await api('/list')).items.map(row=>row.content),['Persistent windflower project']);
      console.log('MEMORY_RESTART_PASS',JSON.stringify({ bytes:(await api('/status')).bytes }));
      return;
    }

    const web = new BrowserWindow({ show:false });
    try {
      await web.loadURL(base+'/config-v2.html');
      assert.equal(await web.webContents.executeJavaScript(`
        (async () => {
          document.querySelector('[data-tab-id="memory"]').click();
          for(let i=0;i<50;i++) {
            if (document.querySelector('#cv2-settings select option[value="confirm"]')) return true;
            await new Promise(resolve=>setTimeout(resolve,40));
          }
          return false;
        })()
      `),true);
      await api('/settings','PUT',{ config });
      await run('source-session','Remember: I prefer a moonstone theme');
      let candidate;
      for(let i=0;i<40;i++) {
        candidate = (await api('/list')).items.find(row=>row.status==='pending');
        if (candidate) break;
        await pause(75);
      }
      assert.ok(candidate);
      await web.webContents.executeJavaScript("document.querySelector('[data-tab-id=memory]').click()");
      assert.equal(await web.webContents.executeJavaScript(`
        (async()=>{
          for(let i=0;i<60;i++) {
            const button=[...document.querySelectorAll('#cv2-settings button')].find(node=>node.textContent==='确认保存');
            if(button) { button.click(); return true; }
            await new Promise(resolve=>setTimeout(resolve,40));
          }
          return false;
        })()
      `),true);
      for(let i=0;i<25 && (await api('/'+candidate.id)).status!=='active';i++) await pause(70);
      assert.equal((await api('/'+candidate.id)).status,'active');

      await api('','POST',{ content:'Project note windflower fixtures',scope:'session',owner:'source-session' });
      await api('','POST',{ content:'I prefer bamboo shelves',category:'preferences' });
      assert.equal((await run('second-session','Which moonstone theme and windflower fixtures?')).output,'I prefer a moonstone theme');
      assert.equal(observed.at(-1).recall.length,1);
      assert.doesNotMatch(JSON.stringify(observed.at(-1).recall),/windflower|bamboo/);
      const timings = (await api('/status')).metrics;
      const row = await api('/'+candidate.id);
      await api('/'+row.id,'PATCH',{ revision:row.revision,draft:{ content:'I prefer a moonstone theme with blue accents',
        summary:'I prefer a moonstone theme with blue accents' } });
      assert.equal((await run('third-session','Which moonstone theme?')).output,'I prefer a moonstone theme with blue accents');
      assert.equal((await api('/'+row.id)).versions.length,1);
      await api('/'+row.id,'DELETE');
      assert.equal((await api('/search?q=moonstone')).items.length,0);
      assert.equal((await run('fourth-session','Which moonstone theme?')).output,'No recalled preference');
      await run('sensitive-fixture','Remember: my password is a synthetic-example');
      await pause(120);
      assert.equal((await api('/list')).items.length,2);
      await api('/settings','PUT',{ config:{ ...config,enabled:false } });
      await run('disabled-session','Remember: I prefer lilac paint');
      assert.equal(observed.at(-1).recall.length,0);
      assert.equal((await api('/list')).items.length,2);
      await api('/all','DELETE',{ confirm:'DELETE ALL MEMORIES' });
      await api('','POST',{ content:'Persistent windflower project',category:'projects' });
      assert.equal(fs.readFileSync(file).includes(Buffer.from('Persistent windflower project')),false);
      const forbidden = await fetch(base+'/api/memory/list',{ headers:{ Origin:'http://untrusted.test' } });
      assert.equal(forbidden.status,403);
      const privateSession = await fetch(base+'/api/sessions/second-session',{ headers:{ Origin:'http://untrusted.test' } });
      assert.equal(privateSession.status,403);
      const sessionListing = await fetch(base+'/api/sessions',{ headers:{ Origin:'http://untrusted.test' } });
      assert.ok(!(await sessionListing.json()).data.items.some(row=>row.session_id==='second-session'));
      console.log('MEMORY_ELECTRON_PASS',JSON.stringify({ timings, bytes:(await api('/status')).bytes,home }));
    } finally { web.destroy(); }
  } finally {
    if (suite) await suite.stop();
    await new Promise(resolve=>mock.close(resolve));
  }
}

app.whenReady().then(main).then(()=>app.exit(0),error=>{
  console.error('MEMORY_ELECTRON_FAIL',error.stack || error);
  app.exit(1);
});
