const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Database } = require('node-sqlite3-wasm');
const { RuntimeEventBus } = require('../../apps/runtime/bus/eventBus');
const { OpenAIReasoner } = require('../../apps/runtime/llm/openaiReasoner');
const { ResponsesReasoner } = require('../../apps/runtime/llm/responsesReasoner');
const { AnthropicReasoner } = require('../../apps/runtime/llm/anthropicReasoner');
const { GeminiReasoner } = require('../../apps/runtime/llm/geminiReasoner');
const { USAGE_TOPIC } = require('../../apps/runtime/usage/trackUsage');
const { mergeUsage, normalizedUsage } = require('../../apps/runtime/usage/usageTokens');
const { UsageStore, collectUsage } = require('../../apps/runtime/usage/usageStore');

const chatUsage = {
  prompt_tokens: 12, completion_tokens: 8, total_tokens: 20,
  prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 3 }
};
const responsesUsage = {
  input_tokens: 12, output_tokens: 8, total_tokens: 20,
  input_tokens_details: { cached_tokens: 4 }, output_tokens_details: { reasoning_tokens: 3 }
};
const anthropicInput = { input_tokens: 6, cache_read_input_tokens: 4, cache_creation_input_tokens: 2 };
const anthropicOutput = { output_tokens: 8, output_tokens_details: { thinking_tokens: 3 } };
const geminiUsage = {
  promptTokenCount: 11, toolUsePromptTokenCount: 1, candidatesTokenCount: 5, thoughtsTokenCount: 3,
  totalTokenCount: 20, cachedContentTokenCount: 4
};
const chat = usage => ({ choices: [{ message: { role: 'assistant', content: 'reply-secret' } }], usage });
const responses = usage => ({ status: 'completed', output: [
  { type: 'message', content: [{ type: 'output_text', text: 'reply-secret' }] }
], usage });
const anthropic = usage => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'reply-secret' }], usage });
const gemini = (parts, finishReason, usageMetadata) => ({
  candidates: [{ content: { parts }, finishReason }], usageMetadata
});
const sse = chunks => new Response(chunks.map(chunk =>
  'data: ' + (chunk === '[DONE]' ? chunk : JSON.stringify(chunk)) + '\n\n').join(''),
{ headers: { 'Content-Type': 'text/event-stream' } });

function createReasoner(Reasoner = OpenAIReasoner, overrides = {}) {
  const bus = new RuntimeEventBus();
  const reasoner = new Reasoner({ apiKey: 'key-secret', model: 'usage-model', retryDelayMs: 0, ...overrides });
  reasoner.usageBus = bus;
  reasoner.usageProvider = 'provider-a';
  return { bus, reasoner };
}

const request = {
  messages: [{ role: 'user', content: 'prompt-secret' }],
  sessionId: 'session-a', turnId: 'turn-a', requestKind: 'tool_followup'
};

test('four protocols normalize complete JSON and cumulative streams without double counting', async t => {
  const cases = [
    [OpenAIReasoner, 'chat_completions', chat(chatUsage), [
      { choices: [{ delta: { content: 'reply-secret', reasoning_content: 'thought-secret' } }] },
      { choices: [], usage: chatUsage }, { choices: [], usage: chatUsage }, '[DONE]'
    ]],
    [ResponsesReasoner, 'responses', responses(responsesUsage), [
      { type: 'response.output_text.delta', delta: 'reply-secret' },
      { type: 'response.completed', response: responses(responsesUsage) }
    ]],
    [AnthropicReasoner, 'anthropic_messages', anthropic({ ...anthropicInput, ...anthropicOutput }), [
      { type: 'message_start', message: { usage: { ...anthropicInput, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'reply-secret' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', usage: anthropicOutput, delta: { stop_reason: 'end_turn' } },
      { type: 'message_delta', usage: { output_tokens: 8, cache_read_input_tokens: null } },
      { type: 'message_stop' }
    ]],
    [GeminiReasoner, 'gemini', gemini([{ text: 'reply-secret' }], 'STOP', geminiUsage), [
      gemini([{ thought: true, text: 'thought-secret' }, { text: 'reply-secret' }]),
      gemini([], 'STOP', geminiUsage), { usageMetadata: geminiUsage }
    ]]
  ];
  let response;
  let payload;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    payload = JSON.parse(options.body);
    return response;
  });
  for (const [Reasoner, protocol, json, chunks] of cases) {
    const { bus, reasoner } = createReasoner(Reasoner);
    const events = [];
    bus.subscribe(USAGE_TOPIC, event => events.push(event));
    for (const stream of [false, true]) {
      response = stream ? sse(chunks) : Response.json(json);
      const decision = await (stream ? reasoner.decideStream(request) : reasoner.decide(request));
      assert.equal(decision.output, 'reply-secret');
      const [attempt, logical] = events.splice(0);
      assert.equal(attempt.protocol, protocol);
      assert.equal(attempt.streaming, stream);
      assert.equal(attempt.attempt, 1);
      assert.equal(attempt.status, 'success');
      assert.equal(attempt.http_status, 200);
      assert.equal(attempt.input_tokens, 12);
      assert.equal(attempt.output_tokens, 8);
      assert.equal(attempt.total_tokens, 20);
      assert.equal(attempt.cached_tokens, 4);
      assert.equal(attempt.reasoning_tokens, 3);
      assert.equal(attempt.cache_write_tokens, protocol === 'anthropic_messages' ? 2 : null);
      assert.equal(attempt.request_id, logical.request_id);
      assert.equal(attempt.event_id, attempt.request_id + ':1');
      assert.equal(attempt.session_id, request.sessionId);
      assert.equal(attempt.turn_id, request.turnId);
      assert.equal(logical.attempt, 0);
      assert.equal(logical.total_tokens, null);
      assert.doesNotMatch(JSON.stringify([attempt, logical]), /-secret/);
      if (protocol === 'chat_completions' && stream) assert.deepEqual(payload.stream_options, { include_usage: true });
    }
  }
});

test('normalization retains unknowns and explicit zero without guessing component counts', () => {
  const counters = {};
  mergeUsage('gemini', counters, { promptTokenCount: 2, candidatesTokenCount: 3, totalTokenCount: 5 });
  const known = normalizedUsage('gemini', counters);
  assert.equal(known.input_tokens, 2);
  assert.equal(known.output_tokens, 3);
  assert.equal(known.reasoning_tokens, null);
  assert.equal(known.cached_tokens, null);
  const incomplete = {};
  mergeUsage('anthropic_messages', incomplete, { input_tokens: 5, output_tokens: 0, cache_read_input_tokens: 0 });
  const unknown = normalizedUsage('anthropic_messages', incomplete);
  assert.equal(unknown.input_tokens, null);
  assert.equal(unknown.uncached_input_tokens, 5);
  assert.equal(unknown.total_tokens, null);
  assert.equal(unknown.output_tokens, 0);
  assert.equal(unknown.cached_tokens, 0);
});

test('retry, preflight cancellation, and in-flight cancellation have distinct attempt counts', async t => {
  let fetchCount = 0;
  let controller;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    fetchCount++;
    if (fetchCount === 1) return new Response(null, { status: 429 });
    if (fetchCount === 2) return Response.json(chat(chatUsage));
    return new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      controller.abort('cancel-secret');
    });
  });
  const { bus, reasoner } = createReasoner();
  const events = [];
  bus.subscribe(USAGE_TOPIC, event => events.push(event));
  await reasoner.decide(request);
  assert.deepEqual(events.splice(0).map(event => [event.attempt, event.status, event.total_tokens]), [
    [1, 'error', null], [2, 'success', 20], [0, 'success', null]
  ]);
  controller = new AbortController();
  await assert.rejects(reasoner.decideStream({ ...request, signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(events.splice(0).map(event => [event.attempt, event.status]), [[1, 'cancelled'], [0, 'cancelled']]);
  await assert.rejects(reasoner.decide({ ...request, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(events.map(event => [event.attempt, event.status]), [[0, 'cancelled']]);
  assert.equal(fetchCount, 3);
});

test('native stream failures retain the last known counters and expose only failure status', async t => {
  t.mock.method(globalThis, 'fetch', async () => sse([
    { type: 'message_start', message: { usage: anthropicInput } },
    { type: 'error', error: { message: 'provider-secret' } }
  ]));
  const { bus, reasoner } = createReasoner(AnthropicReasoner);
  const events = [];
  bus.subscribe(USAGE_TOPIC, event => events.push(event));
  await assert.rejects(reasoner.decideStream(request), /stream returned an error/);
  assert.deepEqual(events.map(e => e.status), ['error', 'error']);
  assert.equal(events[0].input_tokens, 12);
  assert.equal(events[0].output_tokens, null);
  assert.equal(events[0].total_tokens, null);
  assert.doesNotMatch(JSON.stringify(events), /-secret/);
});

test('SQLite migrates, reopens, deduplicates and aggregates only observed token values', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yachiyo-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'usage.sqlite');
  const old = new Database(filename);
  old.exec('PRAGMA user_version = 0; CREATE TABLE existing_data (id INTEGER); INSERT INTO existing_data VALUES (1)');
  old.close();

  const store = new UsageStore(filename);
  const { bus, reasoner } = createReasoner();
  const stop = collectUsage(bus, store);
  const replay = [];
  bus.subscribe(USAGE_TOPIC, event => replay.push(event));
  let result = chat(chatUsage);
  t.mock.method(globalThis, 'fetch', async () => Response.json(result));
  await reasoner.decide(request);
  result = chat(undefined);
  reasoner.model = 'unknown-model';
  await reasoner.decide({ ...request, requestKind: 'tool' });
  for (const event of [...replay]) bus.publish(USAGE_TOPIC, { ...event, content: 'prompt-secret', apiKey: 'key-secret' });
  stop();
  store.close();

  const reopened = new UsageStore(filename);
  try {
    assert.equal(reopened.db.get('PRAGMA user_version').user_version, 5);
    assert.equal(reopened.db.get('SELECT id FROM existing_data').id, 1);
    assert.equal(reopened.db.get('SELECT COUNT(*) AS n FROM usage_events').n, 4);
    assert.doesNotMatch(JSON.stringify(reopened.db.all('SELECT * FROM usage_events')), /-secret/);
    const query = { from: Date.now() - 60000, to: Date.now() + 60000 };
    const [unknownModel, knownModel] = reopened.aggregate({ ...query, groupBy: 'model' });
    assert.equal(unknownModel.total_tokens, null);
    assert.equal(unknownModel.total_tokens_samples, 0);
    assert.equal(knownModel.logical_requests, 1);
    assert.equal(knownModel.api_attempts, 1);
    assert.equal(knownModel.total_tokens, 20);
    assert.equal(knownModel.tool_requests, 1);
    for (const groupBy of ['hour', 'day']) {
      assert.equal(reopened.aggregate({ ...query, groupBy }).reduce((sum, row) => sum + row.total_tokens, 0), 20);
    }
    assert.equal(reopened.aggregate({ ...query, model: 'unknown-model' })[0].total_tokens, null);
    assert.deepEqual(reopened.aggregate({ ...query, source: 'future_adapter' }), []);
    assert.throws(() => reopened.aggregate({ ...query, groupBy: 'invalid' }), TypeError);
  } finally {
    reopened.close();
  }
});

test('collector failures do not affect the decision', async t => {
  const { bus, reasoner } = createReasoner();
  const stop = collectUsage(bus, { record() { throw new Error('SQLite unavailable'); } });
  t.after(stop);
  bus.subscribe(USAGE_TOPIC, () => { throw new Error('Broken listener'); });
  t.mock.method(globalThis, 'fetch', async () => Response.json(chat(chatUsage)));
  assert.equal((await reasoner.decide(request)).output, 'reply-secret');
});

test('timeouts are recorded on attempts and logical requests', async t => {
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('Expected timeout')), 1500);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  }));
  for (const Reasoner of [OpenAIReasoner, ResponsesReasoner]) {
    const { bus, reasoner } = createReasoner(Reasoner, { timeoutMs: 15, maxRetries: 0 });
    const events = [];
    bus.subscribe(USAGE_TOPIC, event => events.push(event));
    await assert.rejects(reasoner.decide(request), { name: 'TimeoutError' });
    assert.deepEqual(events.map(e => [e.attempt, e.status]), [[1, 'timeout'], [0, 'timeout']]);
  }
});
