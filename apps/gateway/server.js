const { redactProviderConfig, binding: credentialBinding } = require('../runtime/config/providerCredentials');
const { resolveProvider } = require('../runtime/config/providerRegistry');
const { authorizedBaseUrl } = require('../runtime/config/providerEndpointPolicy');
require('dotenv').config({ path: require('node:path').resolve(__dirname, '../../.env') });
const express = require('express');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { WebSocketServer } = require('ws');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { DebugEventStream } = require('./debugEventStream');

const { ToolExecutor } = require('../runtime/executor/toolExecutor');
const { ToolLoopRunner } = require('../runtime/loop/toolLoopRunner');
const { RuntimeEventBus } = require('../runtime/bus/eventBus');
const { ToolCallDispatcher } = require('../runtime/orchestrator/toolCallDispatcher');
const { RpcInputQueue } = require('../runtime/queue/rpcInputQueue');
const { RuntimeRpcWorker } = require('../runtime/rpc/runtimeRpcWorker');
const { RpcErrorCode, createRpcError } = require('../runtime/rpc/jsonRpc');
const { ProviderConfigStore } = require('../runtime/config/providerConfigStore');
const { LlmProviderManager } = require('../runtime/config/llmProviderManager');
const { ToolConfigManager } = require('../runtime/config/toolConfigManager');
const { FileSessionStore } = require('../runtime/session/fileSessionStore');
const { buildRecentContextMessages } = require('../runtime/session/contextBuilder');
const { MemoryStore } = require('../runtime/memory/store');
const { MemoryEngine, recallEvent } = require('../runtime/memory/engine');
const { installMemoryApi } = require('./memoryApi');
const { AgentStore } = require('../runtime/agent/store');
const { AgentRuntime, topic:AGENT_TOPIC } = require('../runtime/agent/runtime');
const { Scheduler } = require('../runtime/agent/scheduler');
const { desktopClient } = require('../runtime/agent/desktopClient');
const { registerAgentApi } = require('./agentApi');
const { Ecosystem } = require('../runtime/ecosystem/manager');
const { Extensions } = require('../runtime/ecosystem/extensions');
const { registerEcosystemApi } = require('./ecosystemApi');
const { getDefaultSessionWorkspaceManager } = require('../runtime/session/workspaceManager');
const {
  isSessionPermissionLevel,
  normalizeSessionPermissionLevel,
  normalizeWorkspaceSettings,
  normalizeVoiceAutoReplyMode
} = require('../runtime/session/sessionPermissions');
const { SkillRuntimeManager } = require('../runtime/skills/skillRuntimeManager');
const { getRuntimePaths } = require('../runtime/skills/runtimePaths');
const {
  parseJsonWithComments,
  serializeDesktopLive2dUiConfig
} = require('../desktop-live2d/main/config');
const { PersonaContextBuilder } = require('../runtime/persona/personaContextBuilder');
const { PersonaProfileStore } = require('../runtime/persona/personaProfileStore');
const { PersonaConfigStore } = require('../runtime/persona/personaConfigStore');
const { SkillConfigStore } = require('../runtime/skills/skillConfigStore');
const { ToolConfigStore } = require('../runtime/tooling/toolConfigStore');
const { publishChainEvent } = require('../runtime/bus/chainDebug');
const {
  OnboardingError,
  readOnboardingState,
  markOnboardingStep,
  markOnboardingCompleted,
  saveLlmProvider,
  saveOnboardingPreferences,
  DEFAULT_LLM_BASE_URL,
} = require('./onboardingService');

const app = express();
app.use(['/api/config', '/api/onboarding', '/api/persona'], localConfigOnly);
app.use(express.json({ limit: '1mb' }));
app.use('/assets', express.static(path.join(__dirname, '..', '..', 'assets')));
app.use(express.static(path.join(__dirname, 'public')));

const bus = new RuntimeEventBus();
const { SessionMonitor, recentActivityAdapter, TOPIC: ACTIVITY_TOPIC } = require('../runtime/activity/sessionMonitor');
let debugMode = String(process.env.DEBUG_MODE || '').trim().toLowerCase() === 'true';
bus.isDebugMode = () => debugMode;

const debugEventStream = new DebugEventStream({
  bus,
  authToken: process.env.DEBUG_STREAM_BEARER_TOKEN || '',
  allowedTopics: process.env.DEBUG_STREAM_ALLOWED_TOPICS || '*',
  heartbeatMs: Number(process.env.DEBUG_STREAM_HEARTBEAT_MS) || 15000,
  bufferSize: Number(process.env.DEBUG_STREAM_BUFFER_SIZE) || 2000,
  globalMaxConnections: Number(process.env.DEBUG_STREAM_MAX_CONNECTIONS) || 200,
  perUserMaxConnections: Number(process.env.DEBUG_STREAM_PER_USER_MAX_CONNECTIONS) || 3
});
const queue = new RpcInputQueue({ maxSize: 2000, bus });
const toolConfigManager = new ToolConfigManager();
const toolRuntime = toolConfigManager.buildRegistry();
const executor = new ToolExecutor(toolRuntime.registry, { policy: toolRuntime.policy, exec: toolRuntime.exec });
const providerStore = new ProviderConfigStore();
const {ChatGptPlan}=require('../runtime/config/chatgptPlan');
const {registerChatGptPlanApi}=require('./chatgptPlanApi');
const {createChatGptFetch}=require('../runtime/config/chatgptNetwork');
const chatgptPlan=new ChatGptPlan({dir:getRuntimePaths().configDir,codec:providerStore.credentialCodec,
  fetcher:process.send && process.versions.electron ? createChatGptFetch(process) : fetch});
registerChatGptPlanApi(app,chatgptPlan,providerStore);
const llmManager = new LlmProviderManager({ store: providerStore, bus, chatgptPlan });
const sessionStore = new FileSessionStore();
const workspaceManager = getDefaultSessionWorkspaceManager();
const skillRuntimeManager = new SkillRuntimeManager({ workspaceDir: process.cwd() });
const runtimePaths = getRuntimePaths();
let memory;
try {
  memory = new MemoryEngine(new MemoryStore(path.join(runtimePaths.dataDir,'memory.sqlite'),providerStore.credentialCodec));
} catch { console.warn('[memory] database unavailable'); }
installMemoryApi(app,localConfigOnly,memory);
let agent, agentScheduler, ecosystem;
try {
  const store=new AgentStore(path.join(runtimePaths.dataDir,'agent.sqlite'),providerStore.credentialCodec);
  ecosystem=new Ecosystem(store,bus);
  agent = new AgentRuntime({ store,ecosystem,
    bus,memory, getReasoner:()=>llmManager.getReasoner(),desktop:desktopClient(process) });
  agentScheduler = new Scheduler(agent.store,event=>bus.publish(AGENT_TOPIC,event));
} catch { console.warn('[agent] unavailable'); }
registerAgentApi(app,localConfigOnly,agent,agentScheduler);
registerEcosystemApi(app,localConfigOnly,agent ? ecosystem : null,agent ? new Extensions(ecosystem,agent) : null);

let usageStore;
let stopUsageCollection;
let codexUsageAdapter;
let codexImportTimer;
let initialCodexImport;
let codexImportStatus;
let claudeUsageAdapter;
let claudeImportStatus;
let initialClaudeImport;
let claudeImportTimer;
let geminiUsageAdapter;
let geminiImportStatus;
let geminiImportTimer;
let initialGeminiImport;
try {
  const { UsageStore, collectUsage } = require('../runtime/usage/usageStore');
  usageStore = new UsageStore(path.join(runtimePaths.dataDir, 'usage.sqlite'));
  let writeWarningShown = false;
  stopUsageCollection = collectUsage(bus, usageStore, () => {
    if (!writeWarningShown) console.warn('[usage] failed to persist request metrics');
    writeWarningShown = true;
  });
} catch {
  console.warn('[usage] usage database unavailable');
}

if (usageStore) {
  const { CodexUsageAdapter } = require('../runtime/usage/codexUsageAdapter');
  codexUsageAdapter = new CodexUsageAdapter({ store: usageStore });
  async function refreshCodexUsage() {
    codexImportStatus = await codexUsageAdapter.import();
    return codexImportStatus;
  }
  codexImportTimer = setInterval(() => {
    refreshCodexUsage().catch(() => { codexImportStatus = undefined; });
  }, 5 * 60 * 1000);
  codexImportTimer.unref();
  initialCodexImport = setTimeout(() => {
    refreshCodexUsage().catch(() => { codexImportStatus = undefined; });
  }, 5000);
  initialCodexImport.unref();

  app.post('/api/usage/codex/import', async (_, res) => {
    try { res.json({ ok: true, data: await refreshCodexUsage() }); }
    catch { res.status(503).json({ ok: false, error: 'usage_import_unavailable' }); }
  });
}

if (usageStore) {
  const { ClaudeCodeUsageAdapter } = require('../runtime/usage/claudeCodeUsageAdapter');
  claudeUsageAdapter = new ClaudeCodeUsageAdapter({ store: usageStore });
  async function refreshClaudeUsage() {
    claudeImportStatus = await claudeUsageAdapter.import();
    return claudeImportStatus;
  }
  const refresh = () => refreshClaudeUsage().catch(() => { claudeImportStatus = undefined; });
  initialClaudeImport = setTimeout(refresh, 5500);
  claudeImportTimer = setInterval(refresh, 5 * 60 * 1000);
  initialClaudeImport.unref();
  claudeImportTimer.unref();
  app.post('/api/usage/claude-code/import', async (_, res) => {
    try { res.json({ ok: true, data: await refreshClaudeUsage() }); }
    catch { res.status(503).json({ ok: false, error: 'usage_import_unavailable' }); }
  });
}

if (usageStore) {
  const { GeminiCliUsageAdapter } = require('../runtime/usage/geminiCliUsageAdapter');
  geminiUsageAdapter = new GeminiCliUsageAdapter({ store: usageStore });
  async function refreshGeminiUsage() {
    geminiImportStatus = await geminiUsageAdapter.import();
    return geminiImportStatus;
  }
  const refresh = () => refreshGeminiUsage().catch(() => { geminiImportStatus = undefined; });
  initialGeminiImport = setTimeout(refresh, 6000);
  geminiImportTimer = setInterval(refresh, 5 * 60 * 1000);
  initialGeminiImport.unref();
  geminiImportTimer.unref();
  app.post('/api/usage/gemini-cli/import', async (_, res) => {
    try { res.json({ ok: true, data: await refreshGeminiUsage() }); }
    catch { res.status(503).json({ ok: false, error: 'usage_import_unavailable' }); }
  });
}

// Local external sources are opt-in. Read only their already-imported metadata.
const activitySources = ['codex', 'claude_code', 'gemini_cli'].filter(source =>
  (process.env.YACHIYO_ACTIVITY_SOURCES || '').split(',').some(value => value.trim() === source));
const activityMonitor = new SessionMonitor({ bus, enabledSources: ['open_yachiyo', ...activitySources],
  adapters: activitySources.map(source => recentActivityAdapter(source, (name, since) => {
    if (!usageStore) throw new Error('Activity index unavailable');
    return usageStore.db.all(`SELECT session_id, model, timestamp FROM usage_events
      WHERE source=? AND timestamp>=? AND session_id IS NOT NULL AND attempt>0
      GROUP BY session_id HAVING timestamp=MAX(timestamp) ORDER BY timestamp DESC LIMIT 200`, [name, since]);
  })) });
activityMonitor.start();

const { CodexQuotaClient } = require('../runtime/quota/codexQuotaClient');
const { CodexQuotaMonitor } = require('../runtime/quota/codexQuotaMonitor');
const codexQuota = new CodexQuotaMonitor({
  client: new CodexQuotaClient(),
  store: usageStore
});

const deepseekBalance = require('../runtime/quota/deepseekBalance');
app.get('/api/quota/deepseek/connections', localConfigOnly, (_,res) => {
  res.set('Cache-Control','no-store');
  try { res.json({ok:true,data:deepseekBalance.connections(llmManager).map(([id])=>id)}); }
  catch { res.status(503).json({ok:false,error:'provider_unavailable'}); }
});
app.post('/api/quota/deepseek/balance', localConfigOnly, async (req,res) => {
  res.set('Cache-Control','no-store');
  const controller = new AbortController();
  res.once('close',()=>controller.abort());
  try {
    const data = await deepseekBalance.readBalance(llmManager,req.query.provider,controller.signal);
    if (!controller.signal.aborted) res.json({ok:true,data});
  } catch { res.status(503).json({ok:false,error:'balance_unavailable'}); }
});

app.get('/api/quota/codex/current', (_, res) => {
  res.json({ ok: true, data: codexQuota.current() });
});

app.post('/api/quota/codex/refresh', async (_, res) => {
  res.json({ ok: true, data: await codexQuota.refresh() });
});

app.get('/api/quota/codex/history', (req, res) => {
  if (!usageStore) return res.status(503).json({ ok: false, error: 'quota_history_unavailable' });
  const { from, to, limitId, limit } = req.query;
  const decimal = value => value === undefined ? undefined
    : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  try {
    const data = codexQuota.history({ from: decimal(from), to: decimal(to), limitId, limit: decimal(limit) });
    return res.json({ ok: true, data });
  } catch (error) {
    const invalid = error instanceof TypeError;
    return res.status(invalid ? 400 : 503).json({
      ok: false, error: invalid ? 'invalid_quota_query' : 'quota_history_unavailable'
    });
  }
});

const { priceBook, savePrice, costs } = require('../runtime/usage/priceBook');
const { catalogStatus, refreshCatalog } = require('../runtime/usage/openRouterPrices');

async function openRouterPriceCatalog(req, res) {
  if (!usageStore) return res.status(503).json({ ok: false, error: 'price_book_unavailable' });
  const { provider, model } = (req.method === 'POST' ? req.body : req.query) || {};
  try {
    const data = req.method === 'POST' ? await refreshCatalog(usageStore.db, provider, model)
      : catalogStatus(usageStore.db, provider, model);
    res.json({ ok: true, data });
  } catch (error) {
    const invalid = error instanceof TypeError && error.message === 'invalid_catalog_scope';
    res.status(invalid ? 400 : 503).json({ ok: false, error: invalid ? 'invalid_catalog_scope' : 'price_book_unavailable' });
  }
}
app.get('/api/usage/prices/openrouter', openRouterPriceCatalog);
app.post('/api/usage/prices/openrouter', openRouterPriceCatalog);
app.get('/api/usage/prices', (_, res) => {
  try { res.json({ ok: true, data: priceBook(usageStore.db) }); }
  catch { res.status(503).json({ ok: false, error: 'price_book_unavailable' }); }
});
app.post('/api/usage/prices', (req, res) => {
  try {
    savePrice(usageStore.db, req.body);
    res.json({ ok: true });
  } catch (error) {
    const invalid = usageStore && error instanceof TypeError;
    res.status(invalid ? 400 : 503).json({ ok: false, error: invalid ? error.message : 'price_book_unavailable' });
  }
});
app.get('/api/usage/costs', (req, res) => {
  if (!usageStore) return res.status(503).json({ ok: false, error: 'usage_unavailable' });
  const decimal = value => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  const { from, to, today, month, provider, model, source, sessionId, usdCny } = req.query;
  try { res.json({ ok: true, data: costs(usageStore.db, {
    from: decimal(from), to: decimal(to), today: decimal(today), month: decimal(month), provider, model, source, sessionId, usdCny: usdCny === undefined ? undefined : typeof usdCny === 'string' ? Number(usdCny) : NaN
  }) }); } catch (error) {
    const invalid = error instanceof TypeError;
    res.status(invalid ? 400 : 503).json({ ok: false, error: invalid ? 'invalid_cost_query' : 'usage_unavailable' });
  }
});

app.get('/api/usage/aggregate', (req, res) => {
  if (!usageStore) return res.status(503).json({ ok: false, error: 'usage_unavailable' });
  const { from, to, groupBy, provider, model, source, sessionId } = req.query;
  try {
    const decimal = value => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
    const rows = usageStore.aggregate({ from: decimal(from), to: decimal(to), groupBy, provider, model, source, sessionId });
    const includeCodex = source === undefined || source === 'codex';
    return res.json({ ok: true, data: rows,
      ...(includeCodex ? { codex_import: codexImportStatus ?? null } : {}),
      ...(source === undefined || source === 'claude_code' ? { claude_code_import: claudeImportStatus ?? null } : {}),
      ...(source === undefined || source === 'gemini_cli' ? { gemini_cli_import: geminiImportStatus ?? null } : {})
    });
  } catch (error) {
    const invalid = error instanceof TypeError;
    return res.status(invalid ? 400 : 503).json({ ok: false, error: invalid ? 'invalid_usage_query' : 'usage_unavailable' });
  }
});
const personaProfileStore = new PersonaProfileStore();
const personaConfigStore = new PersonaConfigStore();
const skillConfigStore = new SkillConfigStore();
const toolConfigStore = toolConfigManager.store;
const desktopLive2dConfigPath = process.env.DESKTOP_LIVE2D_CONFIG_PATH
  || require('node:path').resolve(runtimePaths.configDir, 'desktop-live2d.json');
const personaContextBuilder = new PersonaContextBuilder({
  workspaceDir: process.cwd(),
  profileStore: personaProfileStore
});

const contextMaxMessages = Math.max(0, Number(process.env.CONTEXT_MAX_MESSAGES) || 12);
const contextMaxChars = Math.max(0, Number(process.env.CONTEXT_MAX_CHARS) || 12000);
const maxInputImageBytes = Math.max(1024, Number(process.env.MAX_INPUT_IMAGE_BYTES) || 8 * 1024 * 1024);
const maxInputImages = Math.max(0, Number(process.env.MAX_INPUT_IMAGES) || 4);
const maxInputImageDataUrlChars = Math.max(
  128,
  Number(process.env.MAX_INPUT_IMAGE_DATA_URL_CHARS) || Math.ceil(maxInputImageBytes * 1.5)
);
const sessionImageStoreDir = path.resolve(
  process.env.SESSION_IMAGE_STORE_DIR || path.join(getRuntimePaths().dataDir, 'session-images')
);

function extensionFromMimeType(mimeType) {
  const normalized = String(mimeType || '').toLowerCase();
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return 'jpg';
  if (normalized === 'image/png') return 'png';
  if (normalized === 'image/webp') return 'webp';
  if (normalized === 'image/gif') return 'gif';
  if (normalized === 'image/bmp') return 'bmp';
  if (normalized === 'image/avif') return 'avif';
  return 'img';
}

function sanitizeToken(value) {
  return String(value || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 80);
}

function buildSessionImagePublicUrl(sessionId, fileName) {
  return `/api/session-images/${encodeURIComponent(sessionId)}/${encodeURIComponent(fileName)}`;
}

function resolveLegacySessionImageDir(sessionId) {
  const encodedSessionId = encodeURIComponent(String(sessionId || ''));
  return path.resolve(path.join(sessionImageStoreDir, encodedSessionId));
}

function resolveWorkspaceSessionImageDir(workspaceRoot) {
  const normalizedRoot = String(workspaceRoot || '').trim();
  if (!normalizedRoot) {
    return '';
  }
  return path.resolve(path.join(path.resolve(normalizedRoot), '.yachiyo', 'session-images'));
}

function resolveSessionImagePath(baseDir, fileName) {
  const absoluteBaseDir = path.resolve(String(baseDir || ''));
  const absolutePath = path.resolve(path.join(absoluteBaseDir, String(fileName || '')));
  if (absolutePath !== absoluteBaseDir && !absolutePath.startsWith(`${absoluteBaseDir}${path.sep}`)) {
    return null;
  }
  return absolutePath;
}

function decodeImageDataUrl(dataUrl) {
  const commaIndex = dataUrl.indexOf(',');
  const base64Payload = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1).replace(/\s+/g, '') : '';
  return Buffer.from(base64Payload, 'base64');
}

function parseBooleanEnv(name, fallback = false) {
  const raw = String(process.env[name] || '').trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return Boolean(fallback);
}

function parseToolAsyncMode(rawValue, fallback = 'serial') {
  const raw = String(rawValue || fallback).trim().toLowerCase();
  if (raw === 'serial' || raw === 'parallel') return raw;
  return String(fallback);
}

function parsePositiveIntEnv(name, fallback = 1) {
  const value = Number.parseInt(process.env[name], 10);
  if (!Number.isFinite(value) || value < 1) {
    return Math.max(1, Number.parseInt(fallback, 10) || 1);
  }
  return value;
}

async function persistSessionInputImages(sessionId, inputImages = [], workspaceRoot = '') {
  if (!Array.isArray(inputImages) || inputImages.length === 0) return [];

  const workspaceImageDir = resolveWorkspaceSessionImageDir(workspaceRoot);
  const legacySessionDir = resolveLegacySessionImageDir(sessionId);
  const sessionDir = workspaceImageDir || legacySessionDir;
  await fs.mkdir(sessionDir, { recursive: true });

  const persisted = [];
  for (const image of inputImages) {
    const ext = extensionFromMimeType(image.mime_type);
    const clientId = sanitizeToken(image.client_id) || sanitizeToken(image.name) || uuidv4().replaceAll('-', '');
    const fileName = `${clientId}.${ext}`;
    const filePath = path.join(sessionDir, fileName);
    const binary = decodeImageDataUrl(image.data_url);
    await fs.writeFile(filePath, binary);

    persisted.push({
      client_id: clientId,
      name: image.name,
      mime_type: image.mime_type,
      size_bytes: image.size_bytes || binary.length,
      file_name: fileName,
      url: buildSessionImagePublicUrl(sessionId, fileName)
    });
  }

  return persisted;
}

const runner = new ToolLoopRunner({
  bus,
  getReasoner: () => llmManager.getReasoner(),
  resolveMemoryTurn: turn => memory?.turn(turn),
  listTools: () => executor.listTools(),
  resolvePersonaContext: ({ sessionId, input }) => personaContextBuilder.build({ sessionId, input }),
  resolveSkillsContext: ({ sessionId, input }) => skillRuntimeManager.buildTurnContext({ sessionId, input }),
  maxStep: parsePositiveIntEnv('RUNTIME_MAX_STEP', 128),
  toolErrorMaxRetries: parsePositiveIntEnv('RUNTIME_TOOL_ERROR_MAX_RETRIES', 5),
  toolResultTimeoutMs: parsePositiveIntEnv('RUNTIME_TOOL_RESULT_TIMEOUT_MS', 30000),
  runtimeStreamingEnabled: parseBooleanEnv('RUNTIME_STREAMING_ENABLED', true),
  toolAsyncMode: parseToolAsyncMode(process.env.RUNTIME_TOOL_ASYNC_MODE, 'parallel'),
  toolEarlyDispatch: parseBooleanEnv('RUNTIME_TOOL_EARLY_DISPATCH', true),
  maxParallelTools: parsePositiveIntEnv('RUNTIME_MAX_PARALLEL_TOOLS', 3)
});

const dispatcher = new ToolCallDispatcher({
  bus,
  executor,
  dedupTtlMs: Math.max(1000, Number(process.env.RUNTIME_TOOL_CALL_DEDUP_TTL_MS) || 5 * 60 * 1000)
});
dispatcher.start();

const worker = new RuntimeRpcWorker({ queue, runner, bus });
worker.start();

app.get('/api/session-images/:sessionId/:fileName', protectMemorySession, async (req, res) => {
  const rawSessionId = String(req.params.sessionId || '');
  const safeFileName = String(req.params.fileName || '');
  if (!safeFileName || safeFileName.includes('/') || safeFileName.includes('\\')) {
    res.status(400).json({ ok: false, error: 'invalid file name' });
    return;
  }

  const sessionSettings = await sessionStore.getSessionSettings(rawSessionId);
  const workspaceRoot = normalizeWorkspaceSettings(sessionSettings?.workspace).root_dir;
  const workspaceImageDir = resolveWorkspaceSessionImageDir(workspaceRoot);
  const legacySessionDir = resolveLegacySessionImageDir(rawSessionId);
  const workspaceImagePath = workspaceImageDir ? resolveSessionImagePath(workspaceImageDir, safeFileName) : null;
  const legacyImagePath = resolveSessionImagePath(legacySessionDir, safeFileName);

  if ((workspaceImageDir && !workspaceImagePath) || !legacyImagePath) {
    res.status(400).json({ ok: false, error: 'invalid image path' });
    return;
  }

  const candidates = [];
  if (workspaceImagePath) {
    candidates.push(workspaceImagePath);
  }
  candidates.push(legacyImagePath);

  for (const candidatePath of candidates) {
    try {
      await fs.access(candidatePath);
      res.sendFile(candidatePath);
      return;
    } catch {
      // check next candidate path
    }
  }

  res.status(404).json({ ok: false, error: 'image not found' });
});

app.get('/api/git/branch', (_, res) => {
  execFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: path.resolve(__dirname, '../..') }, (err, stdout) => {
    if (err) {
      res.json({ ok: false, branch: null });
      return;
    }
    res.json({ ok: true, branch: stdout.trim() });
  });
});

app.get('/health', async (_, res) => {
  const sessionStats = await sessionStore.getStats();
  const memoryStats = memory?.store.stats() ?? null;
  res.json({
    ok: true,
    uptime_seconds: Math.floor(process.uptime()),
    queue_size: queue.size(),
    runtime: {
      streaming_enabled: runner.runtimeStreamingEnabled,
      tool_async_mode: runner.toolAsyncMode,
      tool_early_dispatch: runner.toolEarlyDispatch,
      max_parallel_tools: runner.maxParallelTools,
      tool_error_max_retries: runner.toolErrorMaxRetries,
      tool_call_dedup_ttl_ms: dispatcher.dedupTtlMs
    },
    llm: llmManager.getConfigSummary(),
    tools: toolConfigManager.getSummary(),
    session_store: sessionStats,
    memory_store: memoryStats,
    debug_stream: {
      enabled: true,
      debug_mode: debugMode,
      ...debugEventStream.stats()
    },
    workspace_store: {
      root_dir: workspaceManager.rootDir
    }
  });
});

app.get('/api/debug/mode', (_, res) => {
  res.json({ ok: true, data: { debug: debugMode } });
});

app.put('/api/debug/mode', (req, res) => {
  const raw = req.body?.debug;
  if (typeof raw !== 'boolean') {
    res.status(400).json({ ok: false, error: 'body.debug must be boolean' });
    return;
  }
  debugMode = raw;
  res.json({ ok: true, data: { debug: debugMode } });
});

app.get('/api/debug/events', (req, res) => {
  debugEventStream.handleStream(req, res);
});

app.get('/debug/stream', (req, res) => {
  debugEventStream.handleStream(req, res);
});

app.post('/api/debug/emit', (req, res) => {
  debugEventStream.handleEmit(req, res);
});

app.post('/debug/emit', (req, res) => {
  debugEventStream.handleEmit(req, res);
});

app.get('/api/sessions', async (req, res) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 200));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const privateSessions = !isLocalConfigRequest(req) && memory?.store.privateSessions();
  const result = await sessionStore.listSessions({ limit, offset,
    filter:privateSessions ? row => !privateSessions.has(row.session_id) : undefined });
  res.json({ ok: true, data: result });
});

app.get('/api/version', (req, res) => {
  try {
    const { execSync } = require('node:child_process');
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: 'pipe' }).toString().trim();
    res.json({ ok: true, data: { branch } });
  } catch (e) {
    res.json({ ok: true, data: { branch: 'unknown' } });
  }
});

app.get('/api/onboarding/state', async (_, res) => {
  const state = await readOnboardingState();
  res.json({ ok: true, data: state });
});

app.post('/api/onboarding/provider/save', async (req, res) => {
  const provider = req.body?.provider;
  const activeProvider = req.body?.active_provider;
  if (!provider || typeof provider !== 'object' || Array.isArray(provider)) {
    res.status(400).json({ ok: false, error: 'body.provider must be an object' });
    return;
  }

  try {
    const nextConfig = await saveLlmProvider({
      providerStore,
      providerInput: provider,
      activeProvider
    });
    await markOnboardingStep('preferences');
    res.json({ ok: true, data: redactProviderConfig(nextConfig, { status: true }) });
  } catch (err) {
    const status = err instanceof OnboardingError ? 400 : 500;
    res.status(status).json({
      ok: false,
      code: err.code || 'ONBOARDING_CONFIG_SAVE_FAILED',
      error: err.message || String(err)
    });
  }
});

app.post('/api/onboarding/preferences/save', async (req, res) => {
  const input = req.body || {};
  try {
    saveOnboardingPreferences({
      personaConfigStore,
      skillConfigStore,
      input
    });
    await markOnboardingStep('complete');
    res.json({ ok: true });
  } catch (err) {
    const status = err instanceof OnboardingError ? 400 : 500;
    res.status(status).json({
      ok: false,
      code: err.code || 'ONBOARDING_CONFIG_SAVE_FAILED',
      error: err.message || String(err)
    });
  }
});

app.post('/api/onboarding/complete', async (_, res) => {
  const state = await markOnboardingCompleted();
  res.json({ ok: true, data: state });
});

app.post('/api/onboarding/skip', async (_, res) => {
  const state = await markOnboardingCompleted({ skipped: true });
  res.json({ ok: true, data: state });
});

const deletingSessions = new Set();
const pendingSessions = new Map();
app.delete('/api/sessions/:sessionId', localConfigOnly, async (req,res) => {
  const id=req.params.sessionId;
  if (!id.trim() || id.length>256 || /[\\/\x00-\x1f]/.test(id) || id==='config-v2-agent') {
    return res.status(400).json({ok:false,error:'invalid_session'});
  }
  if (deletingSessions.has(id) || pendingSessions.has(id)) {
    return res.status(409).json({ok:false,error:'session_busy'});
  }
  deletingSessions.add(id);
  try {
    // Local-only drafts and repeated deletes are idempotent.
    const deleted=await sessionStore.deleteSession(id);
    if (deleted) {
      for (const client of wss.clients) {
        if (!client.memoryTrusted || client.readyState !== 1) continue;
        client.send(JSON.stringify({jsonrpc:'2.0',method:'runtime.event',params:{name:'session.deleted',session_id:id}}));
      }
    }
    res.json({ok:true,data:{deleted}});
  } catch {
    res.status(500).json({ok:false,error:'session_delete_failed'});
  } finally { deletingSessions.delete(id); }
});

app.get('/api/sessions/:sessionId', protectMemorySession, async (req, res) => {
  const session = await sessionStore.getSession(req.params.sessionId);
  if (!session) {
    res.status(404).json({ ok: false, error: 'session not found' });
    return;
  }
  res.json({ ok: true, data: session });
});

app.get('/api/sessions/:sessionId/events', protectMemorySession, async (req, res) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 200, 500));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const events = await sessionStore.getSessionEvents(req.params.sessionId, { limit, offset });
  res.json({ ok: true, data: events });
});

app.get('/api/sessions/:sessionId/memory', protectMemorySession, async (req, res) => {
  const session = await sessionStore.getSession(req.params.sessionId);
  if (!session) {
    res.status(404).json({ ok: false, error: 'session not found' });
    return;
  }
  res.json({ ok: true, data: session.memory || null });
});

app.get('/api/sessions/:sessionId/settings', protectMemorySession, async (req, res) => {
  const settings = await sessionStore.getSessionSettings(req.params.sessionId);
  if (!settings) {
    res.status(404).json({ ok: false, error: 'session not found' });
    return;
  }
  res.json({ ok: true, data: settings });
});

app.put('/api/sessions/:sessionId/settings', protectMemorySession, async (req, res) => {
  if (deletingSessions.has(req.params.sessionId)) return res.status(409).json({ok:false,error:'session_busy'});
  const settings = req.body?.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    res.status(400).json({ ok: false, error: 'body.settings must be an object' });
    return;
  }

  if (
    Object.prototype.hasOwnProperty.call(settings, 'permission_level')
    && !isSessionPermissionLevel(settings.permission_level)
  ) {
    res.status(400).json({ ok: false, error: 'settings.permission_level must be low|medium|high' });
    return;
  }

  if (Object.prototype.hasOwnProperty.call(settings, 'workspace')) {
    if (!settings.workspace || typeof settings.workspace !== 'object' || Array.isArray(settings.workspace)) {
      res.status(400).json({ ok: false, error: 'settings.workspace must be an object' });
      return;
    }
  }

  if (
    Object.prototype.hasOwnProperty.call(settings, 'voice_auto_reply_enabled')
    && typeof settings.voice_auto_reply_enabled !== 'boolean'
  ) {
    res.status(400).json({ ok: false, error: 'settings.voice_auto_reply_enabled must be boolean' });
    return;
  }

  if (
    Object.prototype.hasOwnProperty.call(settings, 'voice_auto_reply_mode')
    && !['policy', 'force_on', 'force_off'].includes(String(settings.voice_auto_reply_mode || '').trim().toLowerCase())
  ) {
    res.status(400).json({ ok: false, error: 'settings.voice_auto_reply_mode must be policy|force_on|force_off' });
    return;
  }

  if (
    Object.prototype.hasOwnProperty.call(settings, 'voice_auto_reply_enabled')
    && !Object.prototype.hasOwnProperty.call(settings, 'voice_auto_reply_mode')
  ) {
    settings.voice_auto_reply_mode = settings.voice_auto_reply_enabled ? 'force_on' : 'force_off';
  }

  const updated = await sessionStore.updateSessionSettings(req.params.sessionId, settings);
  res.json({ ok: true, data: updated });
});

app.get('/api/persona/profile', (_, res) => {
  try {
    const profile = personaProfileStore.load();
    res.json({ ok: true, data: profile });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.put('/api/persona/profile', (req, res) => {
  const profilePatch = req.body?.profile;
  if (!profilePatch || typeof profilePatch !== 'object' || Array.isArray(profilePatch)) {
    res.status(400).json({ ok: false, error: 'body.profile must be an object' });
    return;
  }

  try {
    const updated = personaProfileStore.save(profilePatch);
    res.json({ ok: true, data: updated });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || String(err) });
  }
});

app.get('/api/config/providers', (_, res) => {
  res.json({ ok: true, data: llmManager.getConfigSummary() });
});

async function saveProviderConfig(config) {
  const expected = providerStore.loadRawYaml();
  const previous = providerStore.load();
  if (!config || typeof config.providers !== 'object' || !config.providers) throw new Error('invalid_provider_config');
  // Keep retired entries opaque, including their original credential binding.
  const retired = Object.entries(previous.providers).filter(([, entry]) => entry.type === 'tts_dashscope');
  for (const [name, entry] of retired) config.providers[name] = entry;
  if (config.providers[config.active_provider]?.type === 'tts_dashscope') throw new Error('invalid_provider_config');
  for (const [name, entry] of Object.entries(config.providers)) {
    if (previous.providers[name]?.type === 'tts_dashscope') continue;
    if (entry?.type === 'tts_dashscope') throw new Error('invalid_provider_config');
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('invalid_provider_config');
    if (Object.hasOwn(entry, 'api_key_ciphertext')) throw new Error('ciphertext_import_not_supported');
    delete entry.has_api_key;
    delete entry.credential_storage;
    const before = Object.hasOwn(previous.providers, name) ? previous.providers[name] : null;
    if (!entry.api_key && before && (before.api_key || before.api_key_ciphertext)) {
      if (credentialBinding(name, before) !== credentialBinding(name, entry)) throw new Error('credential_endpoint_mismatch');
      if (before.api_key) entry.api_key = before.api_key;
      if (before.api_key_ciphertext) entry.api_key_ciphertext = before.api_key_ciphertext;
    }
    authorizedBaseUrl(resolveProvider(entry).base_url);
  }
  return providerStore.saveSecure(config, providerStore.credentialCodec, expected);
}

app.post('/api/config/providers/test', async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const data = await llmManager.testConnection(req.body?.provider, { signal: controller.signal });
    if (!res.destroyed) res.json({ ok: true, data });
  } catch {
    if (!res.destroyed) res.status(400).json({ ok: false, error: 'invalid_provider_config' });
  }
});

app.post('/api/config/providers/migrate-keys', async (_, res) => {
  try {
    const expected = providerStore.loadRawYaml();
    const config = providerStore.load();
    const sealed = await providerStore.saveSecure(config, providerStore.credentialCodec, expected);
    res.json({ ok: true, data: redactProviderConfig(sealed, { status: true }) });
  } catch {
    res.status(400).json({ ok: false, error: 'provider_credential_migration_failed' });
  }
});

app.get('/api/config/providers/presets', (_, res) => {
  res.json({ ok: true, data: llmManager.listPresets() });
});

app.get('/api/config/providers/models', async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const data = await llmManager.listModels(req.query.provider, { signal: controller.signal });
    if (!res.destroyed) res.json({ ok: true, data });
  } catch (error) {
    if (!res.destroyed) res.status(400).json({ ok: false, error: 'invalid_provider_config' });
  }
});

app.get('/api/config/providers/config', (_, res) => {
  try {
    res.json({ ok: true, data: redactProviderConfig(llmManager.getConfig(), { status: true }) });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'invalid_provider_config' });
  }
});

app.get('/api/config/providers/raw', (_, res) => {
  res.json({ ok: true, yaml: require('yaml').stringify(redactProviderConfig(llmManager.getConfig())) });
});

app.get('/api/config/tools/config', (_, res) => {
  try {
    res.json({ ok: true, data: toolConfigManager.getConfig() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.get('/api/config/tools/raw', (_, res) => {
  try {
    res.json({ ok: true, yaml: toolConfigManager.loadYaml() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.put('/api/config/providers/config', async (req, res) => {
  const config = req.body?.config;
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    res.status(400).json({ ok: false, error: 'body.config must be an object' });
    return;
  }

  try {
    await saveProviderConfig(config);
    res.json({ ok: true, data: llmManager.getConfigSummary() });
  } catch (err) {
    const allowed = ['secure_storage_unavailable', 'secure_storage_encrypt_failed', 'secure_storage_verification_failed',
      'secure_storage_decrypt_failed', 'credential_endpoint_mismatch', 'provider_config_changed', 'invalid_base_url', 'base_url_not_authorized'];
    res.status(400).json({ ok: false, error: allowed.includes(err?.message) ? err.message : 'provider_config_save_failed' });
  }
});

app.put('/api/config/providers/raw', async (req, res) => {
  const yaml = req.body?.yaml;
  if (typeof yaml !== 'string') {
    res.status(400).json({ ok: false, error: 'body.yaml must be a string' });
    return;
  }

  try {
    await saveProviderConfig(require('yaml').parse(yaml));
    res.json({ ok: true, data: llmManager.getConfigSummary() });
  } catch (err) {
    const allowed = ['secure_storage_unavailable', 'secure_storage_encrypt_failed', 'secure_storage_verification_failed',
      'secure_storage_decrypt_failed', 'credential_endpoint_mismatch', 'provider_config_changed', 'invalid_base_url', 'base_url_not_authorized'];
    res.status(400).json({ ok: false, error: allowed.includes(err?.message) ? err.message : 'provider_config_save_failed' });
  }
});
// --- Config v2: 专属 config git 仓库 ---
// 使用 runtime configDir（~/yachiyo/config/）作为独立 git 仓库，与项目仓库完全隔离
const CONFIG_GIT_DIR = getRuntimePaths().configDir;
const CONFIG_FILES = ['tools.yaml', 'skills.yaml', 'persona.yaml', 'desktop-live2d.json'];

// 启动时确保 config 目录已 git init，并配置 user 信息
(function ensureConfigGitRepo() {
  const { execSync } = require('node:child_process');
  try {
    execSync('git rev-parse --git-dir', { cwd: CONFIG_GIT_DIR, stdio: 'ignore' });
  } catch {
    // 未初始化，执行 init
    try { execSync('git init', { cwd: CONFIG_GIT_DIR, stdio: 'ignore' }); }
    catch { console.warn('[config-git] history unavailable: could not initialize the optional Git repository'); return; }
    execSync('git config user.email "yachiyo@local"', { cwd: CONFIG_GIT_DIR, stdio: 'ignore' });
    execSync('git config user.name "Yachiyo"', { cwd: CONFIG_GIT_DIR, stdio: 'ignore' });
    // 把现有文件做一次初始 commit
    try {
      const existing = CONFIG_FILES.filter(name => require('node:fs').existsSync(path.join(CONFIG_GIT_DIR, name)));
      if (existing.length) execSync('git add -- ' + existing.join(' ') + ' && git commit -m "init: initial config snapshot"', { cwd: CONFIG_GIT_DIR, stdio: 'ignore' });
    } catch (_) {}
    console.log(`[config-git] initialized repo at ${CONFIG_GIT_DIR}`);
  }
})();

function commitConfigChange(filename) {
  const { execSync } = require('node:child_process');
  try {
    execSync(
      `git add "${filename}" && git commit -m "config: update ${filename} at ${new Date().toISOString()}" -- "${filename}"`,
      { cwd: CONFIG_GIT_DIR, stdio: 'ignore' }
    );
  } catch (_) { /* 无变更或 git 未配置时静默跳过 */ }
}

function gitExec(args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: CONFIG_GIT_DIR }, (err, stdout, stderr) => {
      if (err) { reject(new Error(stderr || err.message)); return; }
      resolve(stdout.trim());
    });
  });
}

// --- Config v2: tools.yaml ---
app.put('/api/config/tools/raw', (req, res) => {
  const yaml = req.body?.yaml;
  if (typeof yaml !== 'string') {
    res.status(400).json({ ok: false, error: 'body.yaml must be a string' });
    return;
  }
  try {
    toolConfigStore.saveRawYaml(yaml);
    commitConfigChange('tools.yaml');
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || String(err) });
  }
});

// --- Config v2: persona.yaml ---
app.get('/api/config/persona/raw', (_, res) => {
  try {
    res.json({ ok: true, yaml: personaConfigStore.loadRawYaml() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.put('/api/config/persona/raw', (req, res) => {
  const yaml = req.body?.yaml;
  if (typeof yaml !== 'string') {
    res.status(400).json({ ok: false, error: 'body.yaml must be a string' });
    return;
  }
  try {
    personaConfigStore.saveRawYaml(yaml);
    commitConfigChange('persona.yaml');
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || String(err) });
  }
});

// --- Config v2: skills.yaml ---
app.get('/api/config/skills/raw', (_, res) => {
  try {
    res.json({ ok: true, yaml: skillConfigStore.loadRawYaml() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.put('/api/config/skills/raw', (req, res) => {
  const yaml = req.body?.yaml;
  if (typeof yaml !== 'string') {
    res.status(400).json({ ok: false, error: 'body.yaml must be a string' });
    return;
  }
  try {
    skillConfigStore.saveRawYaml(yaml);
    commitConfigChange('skills.yaml');
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || String(err) });
  }
});

const fsSync = require('node:fs');
// --- Config v2: desktop-live2d.json ---
const { activityConfig } = require('../desktop-live2d/main/activityReactions');
const { MODEL_ASSET_RELATIVE_DIR, MODEL_JSON_NAME } = require('../desktop-live2d/main/constants');

function protectMemorySession(req,res,next) {
  return memory?.store.isPrivate(req.params.sessionId) ? localConfigOnly(req,res,next) : next();
}

function sameOriginRequest(req) {
  const origin=req.headers.origin;
  const scheme=req.socket.encrypted ? 'https' : 'http';
  return req.headers['sec-fetch-site'] !== 'cross-site' && (!origin || origin === scheme + '://' + req.headers.host);
}

function isLocalConfigRequest(req) {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host || '');
  return local && sameOriginRequest(req);
}

function localConfigOnly(req,res,next) {
  if (!isLocalConfigRequest(req)) {
    return res.status(403).json({ ok: false, error: 'local_config_required' });
  }
  next();
}

function readActivityConfig() {
  const raw = fsSync.existsSync(desktopLive2dConfigPath)
    ? parseJsonWithComments(fsSync.readFileSync(desktopLive2dConfigPath, 'utf8')) : {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid_desktop_config');
  const activity = activityConfig(raw.activity);
  const revision = require('node:crypto').createHash('sha256').update(JSON.stringify(raw.activity ?? null)).digest('hex');
  let refs;
  try {
    const file = path.resolve(__dirname, '../..', MODEL_ASSET_RELATIVE_DIR, MODEL_JSON_NAME);
    refs = JSON.parse(fsSync.readFileSync(file, 'utf8')).FileReferences;
  } catch { /* Model may not have been imported. */ }
  const motions = Object.entries(refs?.Motions ?? {}).filter(([, rows]) => Array.isArray(rows) && rows.length).map(([name]) => name);
  const expressions = (Array.isArray(refs?.Expressions) ? refs.Expressions : []).map(row => row?.Name).filter(name => typeof name === 'string');
  return { raw, activity, motions, expressions, revision };
}

const { LocalAsr } = require('../runtime/asr/localAsr');
const { MAX_BYTES: MAX_ASR_BYTES } = require('../runtime/asr/wav');
const localAsr = new LocalAsr({ configPath: path.join(runtimePaths.configDir, 'asr.json'), codec:providerStore.credentialCodec });
const asrConfigUrl = '/api/config/asr';
const asrErrors = new Set(['asr_config_changed','asr_key_missing','asr_auth_failed','base_url_not_authorized','invalid_base_url',
  'secure_storage_unavailable','secure_storage_encrypt_failed','secure_storage_verification_failed','secure_storage_key_unavailable','invalid_asr_config', 'asr_disabled', 'asr_busy', 'model_missing', 'backend_unavailable',
  'audio_too_large', 'audio_too_long', 'unsupported_audio', 'empty_audio', 'asr_timeout', 'asr_cancelled', 'audio_cleanup_failed', 'backend_failed']);
function sendAsrError(res, error) {
  const code = asrErrors.has(error?.code) ? error.code : 'asr_unavailable';
  res.status(code === 'asr_busy' ? 409 : code === 'asr_timeout' ? 504 : code === 'asr_unavailable' ? 503 : 400)
    .json({ ok:false, error:code });
}
app.get(asrConfigUrl, localConfigOnly, async (_, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json({ ok:true, data:await localAsr.status() }); }
  catch (error) { sendAsrError(res, error); }
});
app.put(asrConfigUrl, localConfigOnly, async (req, res) => {
  try { res.json({ ok:true, data:await localAsr.save(req.body?.config) }); }
  catch (error) { sendAsrError(res, error); }
});
app.post(asrConfigUrl + '/status', localConfigOnly, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json({ ok:true, data:await localAsr.status(req.body?.config) }); }
  catch (error) { sendAsrError(res, error); }
});
const readAsrAudio = express.raw({ limit:MAX_ASR_BYTES, type:'application/octet-stream', inflate:false });
app.post(asrConfigUrl + '/test', localConfigOnly, (req, res, next) => {
  if (!req.is('application/octet-stream')) return sendAsrError(res, { code:'unsupported_audio' });
  readAsrAudio(req, res, error => error ? sendAsrError(res, { code:error.status === 413 ? 'audio_too_large' : 'unsupported_audio' }) : next());
}, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const data = await localAsr.transcribe(req.body, { signal:controller.signal, revision:req.get('X-Yachiyo-ASR-Revision') });
    if (!res.destroyed) res.json({ ok:true, data });
  } catch (error) { if (!res.destroyed) sendAsrError(res, error); }
});

const controlUrl = '/api/config/desktop-live2d/model-control';
const modelControl = require('../desktop-live2d/shared/modelControl');
function controlRevision(raw) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify(raw.modelControl ?? null)).digest('hex');
}
app.get(controlUrl, localConfigOnly, (_, res) => {
  try {
    const { raw } = readActivityConfig();
    res.json({ ok: true, data: { config: modelControl.validControl(raw.modelControl) ? raw.modelControl : modelControl.defaults,
      revision: controlRevision(raw) } });
  } catch { res.status(503).json({ ok: false, error: 'invalid_desktop_config' }); }
});
app.put(controlUrl, localConfigOnly, (req, res) => {
  try {
    const { raw } = readActivityConfig();
    if (req.body?.revision !== controlRevision(raw)) return res.status(409).json({ ok: false, error: 'activity_config_changed' });
    if (!modelControl.validControl(req.body.config)) return res.status(400).json({ ok: false, error: 'invalid_model_control' });
    const temp = desktopLive2dConfigPath + '.' + uuidv4() + '.tmp';
    fsSync.mkdirSync(path.dirname(desktopLive2dConfigPath), { recursive: true });
    try {
      fsSync.writeFileSync(temp, serializeDesktopLive2dUiConfig({ ...raw, modelControl: req.body.config }), { flag: 'wx' });
      fsSync.renameSync(temp, desktopLive2dConfigPath);
    } finally { fsSync.rmSync(temp, { force: true }); }
    res.json({ ok: true });
  } catch { res.status(400).json({ ok: false, error: 'invalid_desktop_config' }); }
});
const behaviorUrl = '/api/config/desktop-live2d/behavior';
const behaviorSettings = require('../desktop-live2d/shared/behaviorConfig');
const { invokeLive2dRpc } = require('../runtime/tooling/adapters/live2d').__internal;
function behaviorRevision(raw) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify(raw.behavior ?? null)).digest('hex');
}
app.get(behaviorUrl, localConfigOnly, (_, res) => {
  try {
    const { raw } = readActivityConfig();
    res.json({ ok:true, data:{ config:behaviorSettings.valid(raw.behavior) ? raw.behavior : behaviorSettings.defaults, revision:behaviorRevision(raw) } });
  } catch { res.status(503).json({ ok:false, error:'invalid_desktop_config' }); }
});
app.put(behaviorUrl, localConfigOnly, (req,res) => {
  try {
    const { raw } = readActivityConfig();
    if (req.body?.revision !== behaviorRevision(raw)) return res.status(409).json({ ok:false,error:'behavior_config_changed' });
    if (!behaviorSettings.valid(req.body.config)) return res.status(400).json({ ok:false,error:'invalid_behavior_config' });
    const temp = desktopLive2dConfigPath + '.' + uuidv4() + '.tmp';
    fsSync.mkdirSync(path.dirname(desktopLive2dConfigPath), { recursive:true });
    try {
      fsSync.writeFileSync(temp, serializeDesktopLive2dUiConfig({ ...raw, behavior:req.body.config }), { flag:'wx' });
      fsSync.renameSync(temp,desktopLive2dConfigPath);
    } finally { fsSync.rmSync(temp,{ force:true }); }
    res.json({ ok:true });
  } catch { res.status(400).json({ ok:false,error:'invalid_desktop_config' }); }
});
for (const [route, method] of [['status','behavior.status'],['reset','behavior.reset'],['clear-history','behavior.clearHistory']]) {
  app[route === 'status' ? 'get' : 'post'](behaviorUrl + '/' + route, localConfigOnly, async (_,res) => {
    try {
      const data = await invokeLive2dRpc({ method, timeoutMs:1500 });
      res.json({ ok:true,data });
    } catch { res.status(503).json({ ok:false,error:'desktop_unavailable' }); }
  });
}

const activityConfigUrl = '/api/config/desktop-live2d/activity';
app.get(activityConfigUrl, localConfigOnly, (_, res) => {
  try {
    const { activity, motions, expressions, revision } = readActivityConfig();
    res.json({ ok: true, data: { activity, motions, expressions, revision, ...activityMonitor.snapshot() } });
  } catch { res.status(503).json({ ok: false, error: 'activity_config_unavailable' }); }
});
app.put(activityConfigUrl, localConfigOnly, (req, res) => {
  try {
    const { raw, activity: previous, motions, expressions, revision } = readActivityConfig();
    if (req.body?.revision !== revision) return res.status(409).json({ ok: false, error: 'activity_config_changed' });
    const draft = req.body?.activity;
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('invalid_activity_config');
    const activity = activityConfig(draft);
    for (const [state, mapping] of Object.entries(activity.map)) {
      for (const [key, options] of [['motion', motions], ['expression', expressions]]) {
        const name = mapping[key];
        if (name && !options.includes(name) && previous.map[state]?.[key] !== name) {
          throw new Error('activity_asset_unavailable');
        }
      }
    }
    const target = path.resolve(desktopLive2dConfigPath);
    const temporary = target + '.' + uuidv4() + '.tmp';
    fsSync.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fsSync.writeFileSync(temporary, serializeDesktopLive2dUiConfig({ ...raw, activity: { ...raw.activity, ...activity } }), { flag: 'wx' });
      fsSync.renameSync(temporary, target);
    } finally { fsSync.rmSync(temporary, { force: true }); }
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message === 'activity_asset_unavailable'
      ? 'activity_asset_unavailable' : 'activity_config_save_failed' });
  }
});
app.get('/api/config/desktop-live2d/raw', (_, res) => {
  try {
    const raw = fsSync.existsSync(desktopLive2dConfigPath) ? fsSync.readFileSync(desktopLive2dConfigPath, 'utf8') : '{}';
    res.json({ ok: true, json: raw });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.put('/api/config/desktop-live2d/raw', (req, res) => {
  const rawJson = req.body?.json;
  if (typeof rawJson !== 'string') {
    res.status(400).json({ ok: false, error: 'body.json must be a string' });
    return;
  }
  try {
    const parsed = parseJsonWithComments(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      res.status(400).json({ ok: false, error: 'desktop-live2d.json root must be an object' });
      return;
    }
    const normalized = serializeDesktopLive2dUiConfig(parsed);
    fsSync.writeFileSync(desktopLive2dConfigPath, normalized, 'utf8');
    commitConfigChange('desktop-live2d.json');
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || String(err) });
  }
});

// --- Config v2: git log & revert ---
// gitExec 和 CONFIG_FILES 已在上方 "专属 config git 仓库" 块中定义

// GET /api/config/git/log?file=tools.yaml&limit=10
app.get('/api/config/git/log', async (req, res) => {
  const file = req.query.file;
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));

  if (file && !CONFIG_FILES.includes(file)) {
    res.status(400).json({ ok: false, error: 'unknown config file' });
    return;
  }

  // cwd 已是 config 目录，直接用文件名，不加 config/ 前缀
  const pathArg = file || '.';

  try {
    const raw = await gitExec([
      'log', `--max-count=${limit}`,
      '--format=%H\x1f%h\x1f%s\x1f%ai',
      '--', ...(file ? [pathArg] : CONFIG_FILES)
    ]);

    if (!raw) { res.json({ ok: true, commits: [] }); return; }

    const commits = raw.split('\n').filter(Boolean).map(line => {
      const [hash, short, subject, date] = line.split('\x1f');
      return { hash, short, subject, date };
    });

    const dirty = await gitExec(['status', '--porcelain', '--', pathArg])
      .then(out => out.length > 0)
      .catch(() => false);

    res.json({ ok: true, commits, dirty });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/config/git/show?hash=abc123&file=tools.yaml
app.get('/api/config/git/show', async (req, res) => {
  const { hash, file } = req.query;
  if (!hash || !/^[0-9a-f]{4,64}$/i.test(hash)) {
    res.status(400).json({ ok: false, error: 'invalid hash' });
    return;
  }
  if (!file || !CONFIG_FILES.includes(file)) {
    res.status(400).json({ ok: false, error: 'unknown config file' });
    return;
  }
  try {
    // 专属仓库里文件直接在根目录，用 hash:filename
    const content = await gitExec(['show', `${hash}:${file}`]);
    res.json({ ok: true, content });
  } catch (err) {
    res.status(404).json({ ok: false, error: `file not found in commit ${hash}` });
  }
});

// POST /api/config/git/restore  { hash, file }
app.post('/api/config/git/restore', async (req, res) => {
  const { hash, file } = req.body || {};
  if (!hash || !/^[0-9a-f]{4,64}$/i.test(hash)) {
    res.status(400).json({ ok: false, error: 'invalid hash' });
    return;
  }
  if (!file || !CONFIG_FILES.includes(file)) {
    res.status(400).json({ ok: false, error: 'unknown config file' });
    return;
  }
  try {
    const content = await gitExec(['show', `${hash}:${file}`]);
    const filePath = path.join(CONFIG_GIT_DIR, file);
    fsSync.writeFileSync(filePath, content, 'utf8');
    commitConfigChange(file);
    res.json({ ok: true, message: `restored ${file} to ${hash.slice(0, 7)}` });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';

const server = app.listen(port, host, () => {
  codexQuota.schedule(0);
  void ecosystem?.autoStart().catch(()=>{});
  const summary = llmManager.getConfigSummary();
  console.log(`Debug web: http://localhost:${port} (listening on ${host})`);
  console.log(`LLM provider: ${summary.active_provider} / ${summary.active_model} / has_api_key=${summary.has_api_key}`);
  if (process.connected) process.send({ kind:'gateway-ready', port:server.address().port }, ()=>{});
});
server.once('error',error=>{
  console.error('[gateway] listen failed',error);
  if (process.connected) process.send({ kind:'gateway-start-error', code:error.code }, ()=>shutdownQuota(1));
  else shutdownQuota(1);
});
function stopCodexQuota() { return codexQuota.stop(); }

let shuttingDown = false;
function shutdownQuota(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  localAsr.close();
  chatgptPlan.close();
  agentScheduler?.close();
  void Promise.allSettled([stopCodexQuota(), localAsr.whenIdle(),(async()=>{await ecosystem?.close();await agent?.close();})()]).then(() => { memory?.close(); process.exit(exitCode); });
}
const onQuotaSigint = () => shutdownQuota(130);
const onQuotaSigterm = () => shutdownQuota(143);
const onGatewayShutdown = message => {
  if (message?.kind === 'gateway-shutdown') shutdownQuota(0);
};
const onGatewayDisconnect = () => shutdownQuota(0);
process.once('SIGINT', onQuotaSigint);
process.once('SIGTERM', onQuotaSigterm);
if (process.connected) {
  process.on('message', onGatewayShutdown);
  process.once('disconnect', onGatewayDisconnect);
}

server.once('close', () => {
  void stopCodexQuota();
  process.removeListener('SIGINT', onQuotaSigint);
  process.removeListener('SIGTERM', onQuotaSigterm);
  process.removeListener('message', onGatewayShutdown);
  process.removeListener('disconnect', onGatewayDisconnect);
  localAsr.close();
  activityMonitor.close();
  stopUsageCollection?.();
  clearInterval(codexImportTimer);
  clearTimeout(initialCodexImport);
  clearInterval(claudeImportTimer);
  clearTimeout(initialClaudeImport);
  clearInterval(geminiImportTimer);
  clearTimeout(initialGeminiImport);
  const imports = [codexUsageAdapter?.pending, claudeUsageAdapter?.pending, geminiUsageAdapter?.pending].filter(Boolean);
  if (imports.length) {
    void Promise.allSettled(imports).then(() => { try { usageStore?.close(); } catch {} });
    return;
  }
  try { usageStore?.close(); } catch { /* Usage storage is best effort. */ }
});

const wss = new WebSocketServer({ server, path: '/ws', verifyClient:({req})=>sameOriginRequest(req) });

function sendSafe(ws, payload) {
  if (ws.readyState !== 1) return;
  publishChainEvent(bus, 'gateway.ws.outbound', {
    channel: '/ws',
    payload_type: payload?.type || payload?.method || 'rpc',
    rpc_id: payload?.id ?? null,
    session_id: payload?.session_id || payload?.params?.session_id || null
  });
  ws.send(JSON.stringify(payload));
}

function normalizeInputImages(rawInputImages) {
  if (rawInputImages === undefined || rawInputImages === null) {
    return { ok: true, images: [] };
  }

  if (!Array.isArray(rawInputImages)) {
    return { ok: false, error: 'params.input_images must be an array' };
  }

  if (rawInputImages.length > maxInputImages) {
    return { ok: false, error: `params.input_images exceeds limit (${maxInputImages})` };
  }

  const images = [];
  for (const rawImage of rawInputImages) {
    if (!rawImage || typeof rawImage !== 'object' || Array.isArray(rawImage)) {
      return { ok: false, error: 'params.input_images entries must be objects' };
    }

    const dataUrl = typeof rawImage.data_url === 'string' ? rawImage.data_url.trim() : '';
    if (!/^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/.test(dataUrl)) {
      return { ok: false, error: 'params.input_images[].data_url must be a valid image data URL' };
    }

    if (dataUrl.length > maxInputImageDataUrlChars) {
      return { ok: false, error: `params.input_images[].data_url exceeds max chars (${maxInputImageDataUrlChars})` };
    }

    const commaIndex = dataUrl.indexOf(',');
    const base64Payload = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1).replace(/\s+/g, '') : '';
    const padding = base64Payload.endsWith('==') ? 2 : (base64Payload.endsWith('=') ? 1 : 0);
    const estimatedBytes = Math.max(0, Math.floor((base64Payload.length * 3) / 4) - padding);
    if (estimatedBytes > maxInputImageBytes) {
      return { ok: false, error: `params.input_images[] exceeds max bytes (${maxInputImageBytes})` };
    }

    const declaredBytes = Number(rawImage.size_bytes) || 0;
    if (declaredBytes > maxInputImageBytes) {
      return { ok: false, error: `params.input_images[].size_bytes exceeds max bytes (${maxInputImageBytes})` };
    }

    images.push({
      client_id: typeof rawImage.client_id === 'string' ? sanitizeToken(rawImage.client_id) : '',
      name: typeof rawImage.name === 'string' ? rawImage.name.trim() : '',
      mime_type: typeof rawImage.mime_type === 'string' ? rawImage.mime_type.trim() : '',
      size_bytes: declaredBytes || estimatedBytes,
      data_url: dataUrl
    });
  }

  return { ok: true, images };
}

function normalizeInputAudio(rawInputAudio) {
  if (rawInputAudio === undefined || rawInputAudio === null) {
    return { ok: true, audio: null };
  }

  if (!rawInputAudio || typeof rawInputAudio !== 'object' || Array.isArray(rawInputAudio)) {
    return { ok: false, error: 'params.input_audio must be an object' };
  }

  const audioRef = typeof rawInputAudio.audio_ref === 'string' ? rawInputAudio.audio_ref.trim() : '';
  const format = typeof rawInputAudio.format === 'string' ? rawInputAudio.format.trim().toLowerCase() : '';
  const lang = typeof rawInputAudio.lang === 'string' ? rawInputAudio.lang.trim().toLowerCase() : 'auto';
  const hints = Array.isArray(rawInputAudio.hints)
    ? rawInputAudio.hints.filter((item) => typeof item === 'string').map((s) => s.trim()).filter(Boolean)
    : [];

  if (!audioRef || !format) {
    return { ok: false, error: 'params.input_audio.audio_ref and params.input_audio.format are required' };
  }

  if (!['wav', 'mp3', 'ogg', 'webm', 'm4a'].includes(format)) {
    return { ok: false, error: 'params.input_audio.format must be one of wav|mp3|ogg|webm|m4a' };
  }

  if (!['zh', 'en', 'auto'].includes(lang)) {
    return { ok: false, error: 'params.input_audio.lang must be one of zh|en|auto' };
  }

  return {
    ok: true,
    audio: {
      audio_ref: audioRef,
      format,
      lang,
      hints
    }
  };
}

async function enqueueRpc(ws, rpcPayload, mode) {
  const requestInput = String(rpcPayload.params?.input || '');
  const normalizedImages = normalizeInputImages(rpcPayload.params?.input_images);
  const normalizedAudio = normalizeInputAudio(rpcPayload.params?.input_audio);
  const requestId = rpcPayload.id ?? null;
  const requestedPermissionLevel = rpcPayload.params?.permission_level;
  const requestedSession = rpcPayload.params?.session_id;
  if (!ws.memoryTrusted && typeof requestedSession === 'string' && memory?.store.isPrivate(requestedSession)) {
    const message = 'This session is local only';
    sendSafe(ws, mode === 'legacy' ? { type:'error',message } : createRpcError(requestId,RpcErrorCode.INVALID_PARAMS,message));
    return;
  }
  publishChainEvent(bus, 'gateway.enqueue.start', {
    mode,
    request_id: requestId,
    method: rpcPayload?.method || 'runtime.run',
    session_id: rpcPayload?.params?.session_id || null,
    input_chars: requestInput.length,
    input_images: Array.isArray(rpcPayload?.params?.input_images) ? rpcPayload.params.input_images.length : 0,
    has_input_audio: Boolean(rpcPayload?.params?.input_audio)
  });

  if (!normalizedImages.ok) {
    publishChainEvent(bus, 'gateway.enqueue.rejected', {
      mode,
      request_id: requestId,
      reason: 'invalid_input_images',
      error: normalizedImages.error
    });
    if (mode === 'legacy') {
      sendSafe(ws, { type: 'error', message: normalizedImages.error });
      return;
    }
    sendSafe(ws, createRpcError(requestId, RpcErrorCode.INVALID_PARAMS, normalizedImages.error));
    return;
  }

  if (!normalizedAudio.ok) {
    publishChainEvent(bus, 'gateway.enqueue.rejected', {
      mode,
      request_id: requestId,
      reason: 'invalid_input_audio',
      error: normalizedAudio.error
    });
    if (mode === 'legacy') {
      sendSafe(ws, { type: 'error', message: normalizedAudio.error });
      return;
    }
    sendSafe(ws, createRpcError(requestId, RpcErrorCode.INVALID_PARAMS, normalizedAudio.error));
    return;
  }

  if (/^\/agent(?:\s|$)/i.test(requestInput.trim())) {
    const reject = message=>sendSafe(ws,mode==='legacy' ? {type:'error',message} : createRpcError(requestId,RpcErrorCode.INVALID_PARAMS,message));
    try {
      if (!ws.memoryTrusted || !agent) throw new Error('agent_unavailable');
      const value = requestInput.trim().replace(/^\/agent\s*/i,'');
      const split = value.indexOf('|');
      const root = split<0 ? agent.store.config().roots[0]?.path : value.slice(0,split).trim();
      if (split<0 && agent.store.config().roots.length!==1) throw new Error('agent_root_required');
      const description = (split<0 ? value : value.slice(split+1)).trim();
      const result = await agent.create({ title:description.slice(0,80),description,root,session_id:requestedSession });
      const response = { session_id:requestedSession ?? null, output:`Agent task ${result.id}: /agent.html#${result.id}`,state:'DONE' };
      sendSafe(ws,mode==='legacy' ? { type:'final',...response } : { jsonrpc:'2.0',method:'runtime.final',params:response });
      if (mode!=='legacy' && requestId!==null) sendSafe(ws,{ jsonrpc:'2.0',id:requestId,result:response });
    } catch(error) { reject(/^[a-z_]+$/.test(error?.code ?? '') ? error.code : 'agent_request_refused'); }
    return;
  }

  const inputImages = normalizedImages.images;
  const inputAudio = normalizedAudio.audio;
  if (!requestInput.trim() && inputImages.length === 0 && !inputAudio) {
    publishChainEvent(bus, 'gateway.enqueue.rejected', {
      mode,
      request_id: requestId,
      reason: 'empty_input'
    });
    if (mode === 'legacy') {
      sendSafe(ws, { type: 'error', message: 'input text or input_images or input_audio is required' });
      return;
    }
    sendSafe(ws, createRpcError(requestId, RpcErrorCode.INVALID_PARAMS, 'params.input or params.input_images or params.input_audio is required'));
    return;
  }

  if (requestedPermissionLevel !== undefined && !isSessionPermissionLevel(requestedPermissionLevel)) {
    publishChainEvent(bus, 'gateway.enqueue.rejected', {
      mode,
      request_id: requestId,
      reason: 'invalid_permission_level',
      permission_level: requestedPermissionLevel
    });
    if (mode === 'legacy') {
      sendSafe(ws, { type: 'error', message: 'permission_level must be low|medium|high' });
      return;
    }
    sendSafe(ws, createRpcError(requestId, RpcErrorCode.INVALID_PARAMS, 'params.permission_level must be low|medium|high'));
    return;
  }

  const context = {
    signal:ws.runtimeSignal,
    canAccessSession:sessionId => ws.memoryTrusted || !memory?.store.isPrivate(sessionId),
    buildRunContext: async ({ session_id: sessionId }) => {
      if (ws.memoryTrusted && memory?.store.getSettings().enabled) memory.store.protectSession(sessionId);
      const existingSettings = await sessionStore.getSessionSettings(sessionId);
      const permissionLevel = normalizeSessionPermissionLevel(
        requestedPermissionLevel !== undefined
          ? requestedPermissionLevel
          : existingSettings?.permission_level
      );
      const workspace = await workspaceManager.getWorkspaceInfo(sessionId);
      const normalizedWorkspace = normalizeWorkspaceSettings(workspace);

      await sessionStore.updateSessionSettings(sessionId, {
        permission_level: permissionLevel,
        workspace: normalizedWorkspace,
      });

      return {
        permission_level: permissionLevel,
        workspace_root: normalizedWorkspace.root_dir,
        memory_trusted:ws.memoryTrusted,
        memory_redact:!!(memory?.store.isPrivate(sessionId) || (ws.memoryTrusted && memory?.store.getSettings().enabled)),
      };
    },
    transcribeAudio: async ({ session_id: sessionId, input_audio: inputAudio, runtime_context: runtimeContext }) => {
      if (!inputAudio || typeof inputAudio !== 'object') {
        return { text: '', confidence: null };
      }

      const toolResult = await executor.execute({
        name: 'voice.asr_aliyun',
        args: {
          audioRef: inputAudio.audio_ref,
          format: inputAudio.format,
          lang: inputAudio.lang || 'auto',
          hints: Array.isArray(inputAudio.hints) ? inputAudio.hints : []
        }
      }, {
        permission_level: runtimeContext?.permission_level || null,
        workspace_root: runtimeContext?.workspace_root || null,
        workspaceRoot: runtimeContext?.workspace_root || process.cwd(),
        bus,
        meta: {
          session_id: sessionId,
          permission_level: runtimeContext?.permission_level || null,
          workspace_root: runtimeContext?.workspace_root || null,
          input_type: 'audio'
        },
        publishEvent: (topic, eventPayload = {}) => {
          bus.publish(topic, {
            session_id: sessionId,
            tool_name: 'voice.asr_aliyun',
            ...eventPayload
          });
        }
      });

      if (!toolResult.ok) {
        throw new Error(toolResult.error || 'asr failed');
      }

      let parsed = null;
      try {
        parsed = JSON.parse(String(toolResult.result || '{}'));
      } catch {
        parsed = null;
      }

      return {
        text: typeof parsed?.text === 'string' ? parsed.text : '',
        confidence: Number(parsed?.confidence) || null,
        segments: Array.isArray(parsed?.segments) ? parsed.segments : []
      };
    },
    send: (payload) => sendSafe(ws, payload),
    buildPromptMessages: async ({ session_id: sessionId }) => {
      if (!ws.memoryTrusted && memory?.store.isPrivate(sessionId)) return [];
      const session = await sessionStore.getSession(sessionId);
      const safeHistory = session && { ...session,
        messages:session.messages.filter(message => message.metadata?.memory_assisted !== true) };
      return buildRecentContextMessages(safeHistory, {
        maxMessages:contextMaxMessages, maxChars:contextMaxChars
      });
    },
    onRunStart: async ({ session_id: sessionId, input, runtime_context: runtimeContext }) => {
      await sessionStore.createSessionIfNotExists({ sessionId, title: 'New chat' });
      let persistedInputImages = [];
      try {
        persistedInputImages = await persistSessionInputImages(
          sessionId,
          inputImages,
          runtimeContext?.workspace_root || ''
        );
      } catch {
        persistedInputImages = inputImages.map((image) => ({
          client_id: image.client_id || '',
          name: image.name,
          mime_type: image.mime_type,
          size_bytes: image.size_bytes,
          url: ''
        }));
      }
      await sessionStore.appendMessage(sessionId, {
        role: 'user',
        content: String(input || requestInput || ''),
        request_id: requestId,
        metadata: {
          mode,
          permission_level: runtimeContext?.permission_level || normalizeSessionPermissionLevel(requestedPermissionLevel),
          workspace_root: runtimeContext?.workspace_root || null,
          input_images: persistedInputImages.map((image) => ({
            client_id: image.client_id || '',
            name: image.name,
            mime_type: image.mime_type,
            size_bytes: image.size_bytes,
            url: image.url || ''
          })),
          input_audio: runtimeContext?.input_audio
            ? {
              audio_ref: runtimeContext.input_audio.audio_ref || '',
              format: runtimeContext.input_audio.format || '',
              lang: runtimeContext.input_audio.lang || 'auto',
              transcribed_text: runtimeContext.input_audio.transcribed_text || '',
              confidence: runtimeContext.input_audio.confidence ?? null
            }
            : null
        }
      });
    },
    onRuntimeEvent: async (event) => {
      const sessionId = event.session_id || rpcPayload.params?.session_id;
      if (!sessionId || event[recallEvent]) return;
      await sessionStore.appendEvent(sessionId, event);
    },
    onRunFinal: async ({ session_id: sessionId, trace_id: traceId, input, output, state, memory_assisted, runtime_context: runtimeContext }) => {
      if (state === 'DONE') {
        try { memory?.capture(input,{ trusted:ws.memoryTrusted,sessionId,traceId,signal:ws.runtimeSignal }); }
        catch { /* Storage failure cannot affect the response. */ }
      }
      const settings = await sessionStore.getSessionSettings(sessionId);
      const permissionLevel = normalizeSessionPermissionLevel(settings?.permission_level);

      await sessionStore.appendMessage(sessionId, {
        role: 'assistant',
        content: String(output || ''),
        trace_id: traceId,
        request_id: requestId,
        metadata: {
          state,
          mode,
          ...(memory_assisted ? { memory_assisted:true } : {}),
          permission_level: permissionLevel,
          workspace_root: runtimeContext?.workspace_root || settings?.workspace?.root_dir || null
        }
      });
      await sessionStore.appendRun(sessionId, {
        request_id: requestId,
        trace_id: traceId,
        input: requestInput,
        output: String(output || ''),
        state,
        mode,
        permission_level: permissionLevel,
        workspace_root: runtimeContext?.workspace_root || settings?.workspace?.root_dir || null,
        metadata: {
          input_images_count: inputImages.length
        }
      });
    },
    sendEvent: (eventPayload) => {
      if (mode === 'legacy') {
        if (eventPayload.method === 'runtime.start') {
          sendSafe(ws, { type: 'start', ...eventPayload.params });
          return;
        }

        if (eventPayload.method === 'runtime.event') {
          sendSafe(ws, { type: 'event', data: eventPayload.params });
          return;
        }

        if (eventPayload.method === 'runtime.final') {
          sendSafe(ws, { type: 'final', ...eventPayload.params });
          return;
        }

        if (eventPayload.method === 'message.delta') {
          sendSafe(ws, { type: 'delta', ...eventPayload.params });
          return;
        }

        return;
      }

      sendSafe(ws, eventPayload);
    }
  };

  if (deletingSessions.has(requestedSession)) {
    const message = 'Session is being deleted';
    sendSafe(ws, mode === 'legacy' ? {type:'error',message} : createRpcError(requestId,RpcErrorCode.INVALID_PARAMS,message));
    return;
  }
  if (typeof requestedSession === 'string' && requestedSession) {
    pendingSessions.set(requestedSession,(pendingSessions.get(requestedSession) || 0)+1);
    context.onSettled=()=>{
      const count=pendingSessions.get(requestedSession)-1;
      if (count) pendingSessions.set(requestedSession,count);
      else pendingSessions.delete(requestedSession);
    };
  }
  let result;
  try { result = await queue.submit(rpcPayload, context); }
  finally { if (!result?.accepted) context.onSettled?.(); }
  if (result.accepted) {
    publishChainEvent(bus, 'gateway.enqueue.accepted', {
      mode,
      request_id: requestId,
      queue_size: queue.size()
    });
    return;
  }

  publishChainEvent(bus, 'gateway.enqueue.rejected', {
    mode,
    request_id: requestId,
    reason: 'queue_submit_rejected',
    code: result?.response?.error?.code ?? null,
    error: result?.response?.error?.message || null
  });

  if (mode === 'legacy') {
    sendSafe(ws, { type: 'error', message: result.response.error?.message || 'request rejected' });
    return;
  }

  sendSafe(ws, result.response);
}

wss.on('connection', (ws, request) => {
  const runtimeAbort = new AbortController();
  ws.runtimeSignal = runtimeAbort.signal;
  ws.once('close', () => runtimeAbort.abort());
  const activityRequested = new URL(request.url, 'http://localhost').searchParams.get('activity') === '1';
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || '');
  const originAllowed = !request.headers.origin ||
    ['http://' + request.headers.host, 'https://' + request.headers.host].includes(request.headers.origin);
  ws.memoryTrusted = loopback && localHost && originAllowed && request.headers['sec-fetch-site'] !== 'cross-site';
  const activityClient = activityRequested && loopback && localHost && originAllowed;
  const sendActivity = data => {
    if (ws.bufferedAmount < 256 * 1024) sendSafe(ws, { jsonrpc: '2.0', method: 'runtime.event',
      params: { name: ACTIVITY_TOPIC, data } });
  };
  if (activityRequested) {
    if (!activityClient) { ws.close(1008, 'Local activity subscription required'); return; }
    sendActivity({ ...activityMonitor.snapshot(), transitions: [] });
    const unsubscribeActivity = bus.subscribe(ACTIVITY_TOPIC, sendActivity);
    const unsubscribeAgent = bus.subscribe(AGENT_TOPIC,data=>{
      if (ws.bufferedAmount<256*1024) sendSafe(ws,{ jsonrpc:'2.0',method:'runtime.event',params:{ name:AGENT_TOPIC,data } });
    });
    const unsubscribeEcosystem=bus.subscribe('ecosystem.activity',data=>{
      if(ws.bufferedAmount<256*1024) sendSafe(ws,{jsonrpc:'2.0',method:'runtime.event',params:{name:'ecosystem.activity',data}});
    });
    ws.once('close',()=>{ unsubscribeActivity(); unsubscribeAgent(); unsubscribeEcosystem(); });
    return;
  }
  publishChainEvent(bus, 'gateway.ws.connected', {
    channel: '/ws'
  });
  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      publishChainEvent(bus, 'gateway.ws.parse_error', {
        channel: '/ws'
      });
      sendSafe(ws, createRpcError(null, RpcErrorCode.PARSE_ERROR, 'Invalid JSON'));
      return;
    }

    publishChainEvent(bus, 'gateway.ws.inbound', {
      channel: '/ws',
      raw_type: msg?.type || null,
      method: msg?.method || null,
      jsonrpc: msg?.jsonrpc || null,
      id: msg?.id ?? null
    });

    if (msg && msg.jsonrpc === '2.0') {
      console.log(`[GW RPC] [${msg.id || 'notify'}] ${msg.method}`);
      await enqueueRpc(ws, msg, 'rpc');
      return;
    }

    if (msg && msg.type === 'run') {
      const rpcPayload = {
        jsonrpc: '2.0',
        method: 'runtime.run',
        params: {
          session_id: msg.session_id || `web-${uuidv4()}`,
          input: msg.input || '',
          permission_level: msg.permission_level,
          input_images: msg.input_images
        }
      };

      await enqueueRpc(ws, rpcPayload, 'legacy');
      return;
    }

    publishChainEvent(bus, 'gateway.ws.invalid_request', {
      channel: '/ws'
    });
    sendSafe(ws, createRpcError(null, RpcErrorCode.INVALID_REQUEST, 'Unsupported message format'));
  });

  const onGlobalEvent = (topic, payload) => {
    if (typeof topic === 'string' && (topic.startsWith('ui.') || topic.startsWith('client.') || topic.startsWith('voice.job.'))) {
      const rpcPayload = {
        jsonrpc: '2.0',
        method: 'runtime.event',
        params: {
          name: topic,
          data: payload
        }
      };
      sendSafe(ws, rpcPayload);
    }
  };

  const unsubscribe = bus.subscribe('*', onGlobalEvent);

  ws.on('close', () => {
    unsubscribe();
    publishChainEvent(bus, 'gateway.ws.closed', {
      channel: '/ws'
    });
  });
});
