const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const Ajv = require('ajv');

const { ToolConfigStore } = require('../../apps/runtime/tooling/toolConfigStore');
const { ToolRegistry } = require('../../apps/runtime/tooling/toolRegistry');
const { ToolExecutor } = require('../../apps/runtime/executor/toolExecutor');
const { __resetShellApprovalStoreForTests } = require('../../apps/runtime/tooling/shellApprovalStore');

function buildExecutor() {
  const store = new ToolConfigStore({ configPath: path.resolve(process.cwd(), 'config/tools.yaml') });
  const config = store.load();
  const registry = new ToolRegistry({ config });
  return new ToolExecutor(registry, { policy: config.policy, exec: config.exec });
}

test('ToolConfigStore loads yaml and validates structure', () => {
  const store = new ToolConfigStore({ configPath: path.resolve(process.cwd(), 'config/tools.yaml') });
  const cfg = store.load();
  assert.equal(Array.isArray(cfg.tools), true);
  assert.ok(cfg.tools.some((t) => t.name === 'workspace.write_file'));
  assert.ok(cfg.tools.some((t) => t.name === 'shell.approve'));
  assert.ok(cfg.tools.some((t) => t.name === 'live2d_play_motion'));
  assert.ok(cfg.tools.some((t) => t.name === 'live2d_reset_expression'));
  assert.ok(cfg.tools.some((t) => t.name === 'desktop.capture.screen'));
  assert.ok(cfg.tools.some((t) => t.name === 'desktop.capture.desktop'));
  assert.ok(cfg.tools.some((t) => t.name === 'desktop.capture.get'));
  assert.ok(cfg.tools.some((t) => t.name === 'desktop.displays.list'));
  assert.ok(cfg.tools.some((t) => t.name === 'desktop.windows.list'));
  assert.ok(cfg.tools.some((t) => t.name === 'desktop.perception.capabilities'));
  assert.ok(cfg.tools.some((t) => t.name === 'desktop.capture.window'));
  assert.equal(cfg.tools.some((t) => t.name.startsWith('desktop.locate.')), false);
  assert.equal(cfg.tools.some((t) => t.name.startsWith('desktop.inspect.')), false);
});

test('ToolRegistry keeps scheduling metadata from config', () => {
  const store = new ToolConfigStore({ configPath: path.resolve(process.cwd(), 'config/tools.yaml') });
  const config = store.load();
  const registry = new ToolRegistry({ config });
  const tools = registry.list();

  const getTime = tools.find((tool) => tool.name === 'get_time');
  const live2dGesture = tools.find((tool) => tool.name === 'live2d_play_motion');
  const desktopVirtualCapture = tools.find((tool) => tool.name === 'desktop.capture.desktop');
  const desktopCaptureGet = tools.find((tool) => tool.name === 'desktop.capture.get');
  const desktopCapture = tools.find((tool) => tool.name === 'desktop.capture.screen');
  const desktopWindowCapture = tools.find((tool) => tool.name === 'desktop.capture.window');
  const desktopCapabilities = tools.find((tool) => tool.name === 'desktop.perception.capabilities');

  assert.equal(getTime?.side_effect_level, 'none');
  assert.equal(Boolean(live2dGesture?.requires_lock), true);
  assert.equal(desktopVirtualCapture?.side_effect_level, 'read');
  assert.equal(Boolean(desktopVirtualCapture?.requires_lock), true);
  assert.equal(desktopCaptureGet?.side_effect_level, 'read');
  assert.equal(desktopCapture?.side_effect_level, 'read');
  assert.equal(Boolean(desktopCapture?.requires_lock), true);
  assert.equal(desktopWindowCapture?.side_effect_level, 'read');
  assert.equal(desktopCapabilities?.side_effect_level, 'read');
  assert.equal(tools.some((tool) => tool.name.startsWith('desktop.locate.')), false);
  assert.equal(tools.some((tool) => tool.name.startsWith('desktop.inspect.')), false);
});

test('retired adapters in legacy tool config remain unavailable', () => {
  const config = new ToolConfigStore().load();
  for (const adapter of ['voice.tts_aliyun_vc', 'voice.stats', 'live2d.motion.play']) {
    config.tools.push({ name: 'legacy_' + adapter, adapter });
  }
  const registry = new ToolRegistry({ config });
  assert.equal(registry.list().some(tool => tool.name.startsWith('legacy_')), false);
  assert.ok(registry.get('voice.asr_aliyun'));
});

test('ToolExecutor rejects invalid args by schema', async () => {
  const executor = buildExecutor();
  const result = await executor.execute({ name: 'add', args: { a: 'x', b: 1 } });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'VALIDATION_ERROR');
});

test('ToolExecutor desktop perception tools return JSON string payloads', async () => {
  const store = new ToolConfigStore({ configPath: path.resolve(process.cwd(), 'config/tools.yaml') });
  const config = store.load();
  const registry = new ToolRegistry({ config });
  const originalGet = registry.get.bind(registry);
  registry.get = (name) => {
    const tool = originalGet(name);
    if (!tool) return null;
    if (name === 'desktop.displays.list') {
      return {
        ...tool,
        run: async () => JSON.stringify({ displays: [{ id: 'display:1', primary: true }] })
      };
    }
    if (name === 'desktop.windows.list') {
      return {
        ...tool,
        run: async () => JSON.stringify({ windows: [{ source_id: 'window:42:0', title: 'Browser' }] })
      };
    }
    if (name === 'desktop.perception.capabilities') {
      return {
        ...tool,
        run: async () => JSON.stringify({ screen_capture: true, desktop_inspect: false })
      };
    }
    if (name === 'desktop.capture.desktop') {
      return {
        ...tool,
        run: async () => JSON.stringify({ capture_id: 'cap-desktop-1', display_ids: ['display:1', 'display:2'] })
      };
    }
    if (name === 'desktop.capture.get') {
      return {
        ...tool,
        run: async (args) => JSON.stringify({ capture_id: args.capture_id || args.captureId, path: '/tmp/cap-1.png', mime_type: 'image/png' })
      };
    }
    if (name === 'desktop.capture.delete') {
      return {
        ...tool,
        run: async (args) => JSON.stringify({ ok: true, deleted: true, capture_id: args.capture_id || args.captureId })
      };
    }
    return tool;
  };

  const executor = new ToolExecutor(registry, { policy: config.policy, exec: config.exec });
  const displays = await executor.execute({ name: 'desktop.displays.list', args: {} });
  const windows = await executor.execute({ name: 'desktop.windows.list', args: {} });
  const capabilities = await executor.execute({ name: 'desktop.perception.capabilities', args: {} });
  const desktopCapture = await executor.execute({ name: 'desktop.capture.desktop', args: {} });
  const desktopCaptureGet = await executor.execute({ name: 'desktop.capture.get', args: { capture_id: 'cap-1' } });
  const deleted = await executor.execute({ name: 'desktop.capture.delete', args: { capture_id: 'cap-1' } });

  assert.equal(displays.ok, true);
  assert.deepEqual(JSON.parse(displays.result), { displays: [{ id: 'display:1', primary: true }] });
  assert.equal(windows.ok, true);
  assert.deepEqual(JSON.parse(windows.result), { windows: [{ source_id: 'window:42:0', title: 'Browser' }] });
  assert.equal(capabilities.ok, true);
  assert.deepEqual(JSON.parse(capabilities.result), { screen_capture: true, desktop_inspect: false });
  assert.equal(desktopCapture.ok, true);
  assert.deepEqual(JSON.parse(desktopCapture.result), { capture_id: 'cap-desktop-1', display_ids: ['display:1', 'display:2'] });
  assert.equal(desktopCaptureGet.ok, true);
  assert.deepEqual(JSON.parse(desktopCaptureGet.result), { capture_id: 'cap-1', path: '/tmp/cap-1.png', mime_type: 'image/png' });
  assert.equal(deleted.ok, true);
  assert.deepEqual(JSON.parse(deleted.result), { ok: true, deleted: true, capture_id: 'cap-1' });
});

test('model action schemas reject paths, unknown arguments and missing names', async () => {
  const executor = buildExecutor();
  for (const [name, args] of [['live2d_play_motion', { motion: '../greet' }], ['live2d_set_expression', {}],
    ['live2d_reset_expression', { js: 'invalid' }], ['live2d_list_actions', { path: 'invalid' }]]) {
    const result = await executor.execute({ name, args });
    assert.equal(result.code, 'VALIDATION_ERROR');
  }
});

test('workspace.write_file writes under workspace', async () => {
  const executor = buildExecutor();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tooling-ws-'));

  const result = await executor.execute(
    {
      name: 'workspace.write_file',
      args: { path: 'notes/a.txt', content: 'hello', mode: 'overwrite' }
    },
    { workspaceRoot: tmp }
  );

  assert.equal(result.ok, true);
  const out = await fs.readFile(path.join(tmp, 'notes/a.txt'), 'utf8');
  assert.equal(out, 'hello');
});

test('workspace.write_file denies path escaping workspace', async () => {
  const executor = buildExecutor();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tooling-ws-'));

  const result = await executor.execute(
    {
      name: 'workspace.write_file',
      args: { path: '../evil.txt', content: 'x' }
    },
    { workspaceRoot: tmp }
  );

  assert.equal(result.ok, false);
  assert.equal(result.code, 'PERMISSION_DENIED');
});

test('shell.exec allowlist works', async () => {
  const executor = buildExecutor();
  const ok = await executor.execute({ name: 'shell.exec', args: { command: 'echo hello' } });
  assert.equal(ok.ok, true);
  assert.match(ok.result, /hello/);

  const denied = await executor.execute({ name: 'shell.exec', args: { command: 'whoami' } });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'PERMISSION_DENIED');
});

test('memory tools are permission-gated by session permission level', async () => {
  const executor = buildExecutor();

  const lowSearch = await executor.execute(
    { name: 'memory_search', args: { query: 'any', limit: 3 } },
    { permission_level: 'low' }
  );
  assert.equal(lowSearch.ok, false);
  assert.equal(lowSearch.code, 'PERMISSION_DENIED');

  const mediumWrite = await executor.execute(
    { name: 'memory_write', args: { content: 'should be denied', keywords: ['deny'] } },
    { permission_level: 'medium' }
  );
  assert.equal(mediumWrite.ok, false);
  assert.equal(mediumWrite.code, 'TOOL_NOT_FOUND');

  const mediumSearch = await executor.execute(
    { name: 'memory_search', args: { query: 'any', limit: 3 } },
    { permission_level:'medium', meta:{ memoryTurn:{ permits:()=>true, run:async()=>({ items:[] }) } } }
  );
  assert.equal(mediumSearch.ok, true);
});

test('shell.exec applies low/medium/high permission profiles', async () => {
  const executor = buildExecutor();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tooling-shell-perm-'));

  const lowDenied = await executor.execute(
    { name: 'shell.exec', args: { command: 'echo medium-shell-test' } },
    { permission_level: 'low', workspaceRoot: tmp }
  );
  assert.equal(lowDenied.ok, false);
  assert.equal(lowDenied.code, 'PERMISSION_DENIED');

  const mediumAllowed = await executor.execute(
    { name: 'shell.exec', args: { command: 'echo medium-shell-test' } },
    { permission_level: 'medium', workspaceRoot: tmp }
  );
  assert.equal(mediumAllowed.ok, true);
  assert.match(mediumAllowed.result, /medium-shell-test/i);

  const highAllowed = await executor.execute(
    { name: 'shell.exec', args: { command: 'whoami' } },
    { permission_level: 'high', workspaceRoot: tmp }
  );
  assert.equal(highAllowed.ok, true);

  const highWriteOutsideDenied = await executor.execute(
    { name: 'shell.exec', args: { command: 'touch ../yachiyo-should-not-write' } },
    { permission_level: 'high', workspaceRoot: tmp }
  );
  assert.equal(highWriteOutsideDenied.ok, false);
  assert.equal(highWriteOutsideDenied.code, 'PERMISSION_DENIED');

  const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tooling-shell-ext-'));
  const externalSrc = path.join(externalDir, 'external.txt');
  await fs.writeFile(externalSrc, 'external-content', 'utf8');

  const mediumReadOutsideWorkspaceDenied = await executor.execute(
    { name: 'shell.exec', args: { command: `cat ${externalSrc}` } },
    { permission_level: 'medium', workspaceRoot: tmp }
  );
  assert.equal(mediumReadOutsideWorkspaceDenied.ok, false);
  assert.equal(mediumReadOutsideWorkspaceDenied.code, 'PERMISSION_DENIED');
});

test('shell.exec supports approval flow for operator commands', async () => {
  __resetShellApprovalStoreForTests();
  const executor = buildExecutor();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tooling-shell-approval-'));
  const context = {
    permission_level: 'high',
    session_id: 'session-shell-approval',
    workspaceRoot: tmp
  };
  const command = 'echo approved || true';

  const firstAttempt = await executor.execute(
    { name: 'shell.exec', args: { command } },
    context
  );
  assert.equal(firstAttempt.ok, false);
  assert.equal(firstAttempt.code, 'APPROVAL_REQUIRED');
  assert.equal(typeof firstAttempt.details?.approval_id, 'string');

  const onceApproval = await executor.execute(
    {
      name: 'shell.approve',
      args: {
        approval_id: firstAttempt.details.approval_id,
        scope: 'once'
      }
    },
    context
  );
  assert.equal(onceApproval.ok, true);

  const onceRun = await executor.execute(
    { name: 'shell.exec', args: { command } },
    context
  );
  assert.equal(onceRun.ok, true);
  assert.match(onceRun.result, /approved/);

  const needsApprovalAgain = await executor.execute(
    { name: 'shell.exec', args: { command } },
    context
  );
  assert.equal(needsApprovalAgain.ok, false);
  assert.equal(needsApprovalAgain.code, 'APPROVAL_REQUIRED');

  const alwaysApproval = await executor.execute(
    {
      name: 'shell.approve',
      args: {
        approval_id: needsApprovalAgain.details.approval_id,
        scope: 'always'
      }
    },
    context
  );
  assert.equal(alwaysApproval.ok, true);

  const alwaysRun1 = await executor.execute(
    { name: 'shell.exec', args: { command } },
    context
  );
  const alwaysRun2 = await executor.execute(
    { name: 'shell.exec', args: { command } },
    context
  );
  assert.equal(alwaysRun1.ok, true);
  assert.equal(alwaysRun2.ok, true);
});

test('persona.update_profile is callable at low permission and updates via curl', async () => {
  const reqBodies = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'PUT' && req.url === '/api/persona/profile') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        reqBodies.push(JSON.parse(raw || '{}'));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { addressing: { custom_name: '小主人' } } }));
      });
      return;
    }
    res.writeHead(404).end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const previousBase = process.env.PERSONA_API_BASE_URL;
  process.env.PERSONA_API_BASE_URL = `http://127.0.0.1:${port}`;

  try {
    const executor = buildExecutor();
    const result = await executor.execute(
      { name: 'persona.update_profile', args: { custom_name: '小主人' } },
      { permission_level: 'low' }
    );

    assert.equal(result.ok, true);
    assert.equal(reqBodies.length, 1);
    assert.equal(reqBodies[0].profile.addressing.custom_name, '小主人');
  } finally {
    if (previousBase) process.env.PERSONA_API_BASE_URL = previousBase;
    else delete process.env.PERSONA_API_BASE_URL;
    server.close();
  }
});
