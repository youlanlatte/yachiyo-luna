const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { GeminiReasoner } = require('../../apps/runtime/llm/geminiReasoner');
const { LlmProviderManager } = require('../../apps/runtime/config/llmProviderManager');
const { validateConfig } = require('../../apps/runtime/config/providerConfigStore');

const user = { role: 'user', content: 'add' };
const tools = [{ name: 'add', input_schema: {
  type: 'object', required: ['x'], properties: { x: { type: 'integer' } }
} }];
const signedCall = { functionCall: { id: 'fc1', name: 'add', args: { x: 3 } }, thoughtSignature: 'opaque' };
const candidate = (parts, finishReason) => ({ candidates: [{ content: { parts }, finishReason }] });
const sse = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n';

async function mock(t, handler, settings = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ url: req.url, headers: req.headers, body: JSON.parse(raw) });
    handler(res, requests.length);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/custom/v1beta';
  return { requests, reasoner: new GeminiReasoner({
    baseUrl, apiKey: 'mock-secret', model: 'models/gemini-3.1-pro-preview', reasoningEffort: 'medium',
    retryDelayMs: 1, ...settings
  }) };
}

test('Gemini protocol selection and effort capability are model-specific', () => {
  const provider = { type: 'openai_compatible', protocol: 'gemini', base_url: 'http://localhost',
    model: 'gemini-3-pro-preview', api_key: 'test', reasoning_effort: 'medium' };
  const config = { active_provider: 'gem', providers: { gem: provider } };
  validateConfig(config);
  const manager = new LlmProviderManager({ store: { load: () => config } });
  const first = manager.getReasoner();
  const options = { messages: [user] };
  assert.ok(first instanceof GeminiReasoner);
  assert.equal(first.buildPayload(options).generationConfig, undefined);
  provider.model = 'gemini-2.5-flash';
  assert.notEqual(manager.getReasoner(), first);
  assert.deepEqual(manager.getReasoner().buildPayload(options).generationConfig, { thinkingConfig: { thinkingBudget: 4096 } });
  provider.model = 'custom';
  assert.equal(manager.getReasoner().buildPayload(options).generationConfig, undefined);
});

test('non-stream converts history and images, round trips parallel calls, scopes signatures and preserves usage', async t => {
  const second = { functionCall: { name: 'add', args: { x: 4 } } };
  const thought = { thought: true, text: 'hidden summary' };
  const { requests, reasoner } = await mock(t, (res, n) => res.end(JSON.stringify(n === 1
    ? { ...candidate([thought, signedCall, second], 'STOP'), usageMetadata: { promptTokenCount: 8 } }
    : candidate([{ text: 'done' }], 'STOP'))));
  const imageUser = { role: 'user', content: [{ type: 'text', text: 'look' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] };
  const messages = [{ role: 'system', content: 'rules' }, user, { role: 'assistant', content: 'sure' }, imageUser];
  const decision = await reasoner.decide({ messages, tools, sessionId: 's1' });
  assert.equal(decision.tools.length, 2);
  assert.deepEqual(decision.usageMetadata, { promptTokenCount: 8 });
  assert.doesNotMatch(JSON.stringify(decision), /opaque|hidden summary/);
  messages.push(decision.assistantMessage, ...decision.tools.map(call => ({
    role: 'tool', tool_call_id: call.call_id, content: 'result'
  })));
  assert.equal((await reasoner.decide({ messages, tools, sessionId: 's1' })).output, 'done');
  assert.equal(requests[0].url, '/custom/v1beta/models/gemini-3.1-pro-preview:generateContent');
  assert.equal(requests[0].headers['x-goog-api-key'], 'mock-secret');
  assert.deepEqual(requests[0].body.systemInstruction, { parts: [{ text: 'rules' }] });
  assert.deepEqual(requests[0].body.generationConfig, { thinkingConfig: { thinkingLevel: 'MEDIUM' } });
  assert.deepEqual(requests[0].body.contents.at(-1).parts[1], { inlineData: { mimeType: 'image/png', data: 'YQ==' } });
  const replay = requests[1].body.contents;
  assert.deepEqual(replay.at(-2), { role: 'model', parts: [thought, signedCall, second] });
  assert.deepEqual(replay.at(-1).parts.map(part => part.functionResponse.id), ['fc1', undefined]);
  for (const options of [{ messages, tools, sessionId: 's2' },
    { messages: messages.map(message => message === imageUser ? { ...imageUser } : message), sessionId: 's1' }]) {
    assert.doesNotMatch(JSON.stringify(reasoner.buildPayload(options)), /opaque|hidden summary/);
  }
  const other = new GeminiReasoner({ apiKey: 'other', model: reasoner.model });
  assert.doesNotMatch(JSON.stringify(other.buildPayload({ messages, sessionId: 's1' })), /opaque|hidden summary/);
});

test('stream uses SSE and waits for STOP and trailing usage before returning tools', async t => {
  const { requests, reasoner } = await mock(t, res => {
    const body = sse(candidate([{ thought: true, text: 'hidden' }, { text: 'visible' }, signedCall])) +
      sse(candidate([], 'STOP')) + sse({ usageMetadata: { totalTokenCount: 18 } });
    res.write(body.slice(0, 19));
    res.end(body.slice(19));
  });
  const deltas = [];
  const decision = await reasoner.decideStream({ messages: [user], tools, onDelta: delta => deltas.push(delta),
    onToolCallStable: () => assert.fail('early tool dispatch') });
  assert.match(requests[0].url, /:streamGenerateContent\?alt=sse$/);
  assert.deepEqual(deltas, ['visible']);
  assert.deepEqual(decision.tool.args, { x: 3 });
  assert.deepEqual(decision.usageMetadata, { totalTokenCount: 18 });
});

test('blocked, incomplete and malformed tool batches fail without partial decisions', async t => {
  const scenarios = [
    sse({ promptFeedback: { blockReason: 'SAFETY', blockReasonMessage: 'private' } }),
    sse(candidate([signedCall], 'SAFETY')),
    sse(candidate([signedCall], 'MAX_TOKENS')),
    sse(candidate([signedCall])),
    sse(candidate([signedCall, signedCall], 'STOP')),
    sse(candidate([signedCall, { functionCall: { name: 'add', args: { x: 'bad' } } }], 'STOP')),
    sse(candidate([{ functionCall: { ...signedCall.functionCall, willContinue: true } }], 'STOP')),
    sse({ error: { message: 'private mock-secret' } })
  ];
  const { reasoner } = await mock(t, (res, n) => res.end(scenarios[n - 1]));
  for (const _ of scenarios) {
    await assert.rejects(reasoner.decideStream({ messages: [user], tools }),
      err => !/private|mock-secret/.test(err.message));
  }
});

test('retries pre-response network errors and honors abort and timeout during SSE', async t => {
  const { reasoner, requests } = await mock(t, (res, n) => {
    if (n === 1) return res.destroy();
    if (n === 2) return res.end(JSON.stringify(candidate([{ text: 'ok' }], 'STOP')));
    res.write(sse(candidate([{ text: 'waiting' }])));
  }, { timeoutMs: 350 });
  assert.equal((await reasoner.decide({ messages: [user] })).output, 'ok');
  assert.equal(requests.length, 2);
  const aborter = new AbortController();
  await assert.rejects(reasoner.decideStream({ messages: [user], signal: aborter.signal,
    onDelta: () => aborter.abort('private') }), { name: 'AbortError' });
  await assert.rejects(reasoner.decideStream({ messages: [user] }), { name: 'TimeoutError' });
});
