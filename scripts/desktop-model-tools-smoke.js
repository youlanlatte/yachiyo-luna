// Run with Electron. Use a temporary profile and a deterministic, in-process reasoner.
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const { GatewayRuntimeClient } = require('../apps/desktop-live2d/main/gatewayRuntimeClient');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yachiyo-model-tools-'));
process.env.YACHIYO_HOME = home;
process.env.CODEX_HOME = path.join(home, 'codex');
process.env.CLAUDE_CONFIG_DIR = path.join(home, 'claude');
process.env.GEMINI_CLI_HOME = path.join(home, 'gemini');
app.setPath('userData', path.join(home, 'electron'));
const { startDesktopSuite } = require('../apps/desktop-live2d/main/desktopSuite');
const { runSmoke } = require('./desktop-live2d-smoke');
const { ToolLoopRunner } = require('../apps/runtime/loop/toolLoopRunner');
const { RuntimeEventBus } = require('../apps/runtime/bus/eventBus');
const { ToolCallDispatcher } = require('../apps/runtime/orchestrator/toolCallDispatcher');
const { ToolExecutor } = require('../apps/runtime/executor/toolExecutor');
const { ToolConfigStore } = require('../apps/runtime/tooling/toolConfigStore');
const { ToolRegistry } = require('../apps/runtime/tooling/toolRegistry');
const control = require('../apps/desktop-live2d/shared/modelControl');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  process.env.PORT = String(await freePort());
  process.env.DESKTOP_LIVE2D_RPC_PORT = String(await freePort());
  process.env.DESKTOP_GATEWAY_URL = 'http://127.0.0.1:' + process.env.PORT;
  process.env.DESKTOP_LIVE2D_CONFIG_PATH = path.join(home, 'config', 'desktop-live2d.json');
  let mock;
  if (process.env.YACHIYO_SMOKE_BEHAVIOR === '1') {
    mock = http.createServer(async (req,res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = JSON.parse(Buffer.concat(chunks));
      await new Promise(resolve => setTimeout(resolve,2000));
      if (request.stream) {
        res.writeHead(200,{ 'Content-Type':'text/event-stream' });
        res.end('data: ' + JSON.stringify({ choices:[{ index:0, delta:{content:'local test'}, finish_reason:null }] }) +
          '\n\ndata: ' + JSON.stringify({ choices:[{ index:0, delta:{}, finish_reason:'stop' }] }) + '\n\ndata: [DONE]\n\n');
      } else res.end(JSON.stringify({ choices:[{ index:0, message:{ role:'assistant',content:'local test' }, finish_reason:'stop' }] }));
    });
    await new Promise(resolve => mock.listen(0,'127.0.0.1',resolve));
    const origin = 'http://127.0.0.1:' + mock.address().port;
    process.env.YACHIYO_PROVIDER_ALLOWED_ORIGINS = origin;
    process.env.YACHIYO_SMOKE_TEST_KEY = 'local-test-key';
    fs.mkdirSync(path.join(home,'config'),{ recursive:true });
    fs.writeFileSync(path.join(home,'config','providers.yaml'), JSON.stringify({ active_provider:'mock',providers:{
      mock:{ type:'openai_compatible', base_url:origin, model:'deterministic-test',api_key_env:'YACHIYO_SMOKE_TEST_KEY' }
    } }));
  }
  const suite = await startDesktopSuite({ app, BrowserWindow, ipcMain, screen });
  const bus = new RuntimeEventBus();
  const config = new ToolConfigStore().load();
  const executor = new ToolExecutor(new ToolRegistry({ config }), config);
  const dispatcher = new ToolCallDispatcher({ bus, executor });
  dispatcher.start();
  try {
    assert.equal((await runSmoke({ summaryPath: suite.config.runtimeSummaryPath })).state.modelLoaded, true);
    const base = process.env.DESKTOP_GATEWAY_URL;
    for (const route of ['/api/config/tts', '/api/onboarding/voice/clone', '/api/config/tts/preview']) {
      assert.equal((await fetch(base + route, { method: route.endsWith('/tts') ? 'GET' : 'POST' })).status, 404);
    }
    const url = base + '/api/config/desktop-live2d/model-control';
    const edit = async patch => {
      const { data } = await (await fetch(url)).json();
      const config = { ...data.config, ...patch };
      assert.equal((await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: data.revision, config }) })).status, 200);
      assert.deepEqual((await (await fetch(url)).json()).data.config, config);
    };
    const web = new BrowserWindow({ show: false });
    try {
      await web.loadURL(base + '/config-v2.html');
      assert.equal(await web.webContents.executeJavaScript(`
        (async () => {
          const tabs = [...document.querySelectorAll('.cv2-tab')].map(tab => tab.dataset.tabId);
          document.querySelector('[data-tab-id="modelControl"]').click();
          for (let i = 0; i < 50 && !document.querySelector('#cv2-settings input[type="checkbox"]'); i++) {
            await new Promise(resolve => setTimeout(resolve, 40));
          }
          const fields = [...document.querySelectorAll('#cv2-settings input')];
          if (fields.length !== 5 || fields[0].checked || !tabs.includes('asr') || tabs.includes('tts')) return false;
          fields[0].click();
          document.getElementById('saveBtn').click();
          for (let i = 0; i < 50; i++) {
            const { data } = await (await fetch('/api/config/desktop-live2d/model-control')).json();
            if (data.config.enabled) return true;
            await new Promise(resolve => setTimeout(resolve, 40));
          }
          return false;
        })()
      `), true);
      if (mock) assert.equal(await web.webContents.executeJavaScript(`
        (async () => {
          document.querySelector('[data-tab-id="behavior"]').click();
          for (let i = 0; i < 50; i++) {
            const settings = document.getElementById('cv2-settings');
            if (settings.querySelector('textarea')) {
              return settings.querySelectorAll('input[type="checkbox"]').length === 6 &&
                !settings.querySelector('input[type="checkbox"]').checked &&
                settings.querySelectorAll('input[type="number"]').length === 4 &&
                settings.querySelectorAll('button').length === 3;
            }
            await new Promise(resolve => setTimeout(resolve,40));
          }
          return false;
        })()
      `),true);
    } finally { web.destroy(); }
    await edit({ cooldownMs: 0 });
    let catalog;
    const seen = [];
    async function run(sessionId, steps, input = '/live2d 给我打个招呼') {
      let i = 0;
      const runner = new ToolLoopRunner({ bus, listTools: () => executor.listTools(), maxStep: 8,
        getReasoner: () => ({ decide: async ({ tools, messages }) => {
          if (i) {
            const message = messages.filter(row => row.role === 'tool').at(-1);
            const result = JSON.parse(message.content);
            assert.equal(result.ok, true, message.content);
            seen.push(result);
            if (result.motions) catalog = result;
          }
          if (!steps.length) assert.equal(tools.some(tool => Object.hasOwn(control.kinds, tool.name)), false);
          if (i === steps.length) return { type: 'final', output: 'validated' };
          const [name, args] = steps[i++](catalog);
          assert.ok(tools.some(tool => tool.name === name));
          return { type: 'tool', tool: { call_id: sessionId + i, name, args } };
        } }) });
      const result = await runner.run({ sessionId, input });
      assert.equal(result.output, 'validated');
    }
    const list = () => ['live2d_list_actions', {}];
    await run('motion-expression', [list,
      c => { const target = c.motions.find(row => row.group !== 'Idle'); return ['live2d_play_motion', { motion: target.name, group: target.group }]; },
      c => ['live2d_set_expression', { expression: c.expressions.at(-1) }]]);
    assert.ok(seen[1].state.motionGroup);
    assert.equal(seen[2].state.expression, catalog.expressions.at(-1));
    await run('reset-expression', [list, () => ['live2d_reset_expression', {}]]);
    assert.equal(seen.at(-1).state.expression, null);
    await edit({ enabled: false });
    await run('disabled', []);
    await edit({ enabled: true });
    await run('explicit-only', [], '今天好累。');
    await edit({ autonomous: true });
    await run('autonomous', [list], '今天好累。');
    if (process.env.YACHIYO_SMOKE_BEHAVIOR === '1') {
      const behaviorUrl = base + '/api/config/desktop-live2d/behavior';
      const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
      const read = async () => (await (await fetch(behaviorUrl + '/status')).json()).data;
      const post = async route => {
        assert.equal((await fetch(behaviorUrl + '/' + route,{ method:'POST' })).status,200);
      };
      const editBehavior = async patch => {
        const { data } = await (await fetch(behaviorUrl)).json();
        const response = await fetch(behaviorUrl, { method:'PUT',headers:{ 'Content-Type':'application/json' },
          body:JSON.stringify({ revision:data.revision, config:{ ...data.config,...patch } }) });
        assert.equal(response.status,200);
        await wait(1250);
      };
      const observe = async predicate => {
        for (let i=0;i<20;i++) {
          const status = await read();
          if (status && predicate(status)) return status;
          await wait(180);
        }
        throw new Error('Behavior not observed: ' + JSON.stringify(await read()));
      };
      suite.showPetWindows();
      await suite.avatarWindow.webContents.executeJavaScript("window.dispatchEvent(new PointerEvent('pointerdown'))");
      await wait(2200);
      const { catalog: model } = await read();
      const wave = model.motions.find(row => row.group !== 'Idle');
      const face = model.expressions.at(-1);
      const mapping = [{ motion:wave.name, group:wave.group,expression:face }];
      await editBehavior({ enabled:true, emotion:true, llmMood:true, motions:true, expressions:true,
        idleIntervalMs:1000,idleCooldownMs:1000,motionCooldownMs:1000,expressionCooldownMs:1000,
        models:{ [model.model]:{ happy:mapping, thinking:[{expression:model.expressions[1]}], idle:mapping } } });
      await edit({ enabled:false });
      await observe(result => result.catalog.state.priority <= 1);
      try {
        await run(suite.summary.currentSessionId,[() => ['live2d_set_mood',{ mood:'happy',duration_ms:1500 }]],'今天好累。');
      } catch (error) {
        console.log('BEHAVIOR_DIAGNOSTIC', JSON.stringify(await read()), suite.avatarWindow.isVisible());
        throw error;
      }
      const happy = await observe(result => result.catalog.state.motion === wave.name && result.catalog.state.expression === face);
      assert.equal(happy.state.source,'llm');
      await observe(result => !result.state);
      const runtime = new GatewayRuntimeClient({ gatewayUrl:base,sessionId:suite.summary.currentSessionId });
      const pendingRun = runtime.runInput({ input:'deterministic runtime behavior check' });
      pendingRun.catch(() => {});

      await observe(result => result.state?.source === 'runtime' && result.catalog.state.expression === model.expressions[1]);
      await pendingRun;
      await observe(result => result.state?.mood === 'happy' && result.state.source === 'runtime');
      await post('reset');
      await editBehavior({ idle:true });
      await observe(result => result.state?.source === 'idle' && result.catalog.state.motion === wave.name);
      await suite.avatarWindow.webContents.executeJavaScript("window.dispatchEvent(new PointerEvent('pointerdown'))");
      await observe(result => !result.state && result.catalog.state.motion !== wave.name);
      await editBehavior({ idle:false });
      const previousRevision = (await read()).catalog.revision;
      suite.avatarWindow.webContents.reload();
      await observe(result => result.catalog?.ok && result.catalog.revision !== previousRevision);
      const { invokeLive2dRpc } = require('../apps/runtime/tooling/adapters/live2d').__internal;
      const stale = await invokeLive2dRpc({ method:'live2d_set_mood', params:{ mood:'happy',explicit:false,
        revision:previousRevision,session:suite.summary.currentSessionId,expires:Date.now()+3000 } });
      assert.equal(stale.reason,'model_changed');
      await editBehavior({ enabled:false });
      await run(suite.summary.currentSessionId,[],'普通问题');
      await post('clear-history');
      assert.deepEqual((await read()).history,[]);
      const renderer = app.getAppMetrics().find(row => row.pid === suite.avatarWindow.webContents.getOSProcessId());
      console.log('BEHAVIOR_PASS',JSON.stringify({ model:model.model, motion:wave.name, expression:face,
        rendererCpuPercent:renderer?.cpu?.percentCPUUsage, rendererWorkingSetKiB:renderer?.memory?.workingSetSize }));
    }
    const asrModel = process.env.YACHIYO_SMOKE_WHISPER_MODEL;
    const asrDir = process.env.YACHIYO_SMOKE_ASR_FIXTURES;
    if (asrModel && asrDir) {
      const saved = await (await fetch(base + '/api/config/asr', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: { enabled: true, backend: 'whisper', modelPath: asrModel, language: 'auto', device: 'cpu' } }) })).json();
      assert.equal(saved.ok, true);
      const status = await (await fetch(base + '/api/config/asr')).json();
      assert.equal(status.data.modelAvailable, true);
      for (const language of ['zh', 'ja', 'en']) {
        const started = performance.now();
        const response = await fetch(base + '/api/config/asr/test', { method: 'POST', headers: {
          'Content-Type': 'application/octet-stream', 'X-Yachiyo-ASR-Revision': status.data.revision
        }, body: fs.readFileSync(path.join(asrDir, language + '.wav')) });
        const result = await response.json();
        assert.equal(result.ok, true, JSON.stringify(result));
        const script = { zh: /\p{Script=Han}/u, ja: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, en: /[a-z]{3,}/i };
        assert.match(result.data.text, script[language]);
        console.log('WHISPER_PASS', language, Math.round(performance.now() - started), 'ms');
      }
    }
    console.log('MODEL_TOOLS_PASS', JSON.stringify({ model: catalog.model, motions: catalog.motions, expressions: catalog.expressions, results: seen.map(row => row.state) }));
  } finally {
    dispatcher.stop();
    await suite.stop();
    if (mock) await new Promise(resolve => mock.close(resolve));
  }
}

app.whenReady().then(main).then(() => app.exit(0), error => {
  console.error('MODEL_TOOLS_FAIL', error.stack || error);
  app.exit(1);
});
