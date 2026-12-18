const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { ResponsesReasoner } = require('../../apps/runtime/llm/responsesReasoner');
const { LlmProviderManager } = require('../../apps/runtime/config/llmProviderManager');
const { validateConfig } = require('../../apps/runtime/config/providerConfigStore');

const config = { type: 'openai_compatible', model: 'mock', base_url: 'http://localhost/v1', api_key: 'mock-key' };
const tool = { name: 'sum', input_schema: { type: 'object', required: ['x'], properties: { x: { type: 'integer' } } } };
const call = { type: 'function_call', status: 'completed', call_id: 'call1', name: 'sum', arguments: '{"x":3}' };
const message = { type: 'message', content: [{ type: 'output_text', text: '完成' }] };
const completed = (...output) => ({ status: 'completed', output });
const event = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n';

async function endpoint(t, handler, options = {}) {
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    await handler(JSON.parse(body), res, req);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return new ResponsesReasoner({ baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'mock-key', reasoningEffort: 'medium', ...options });
}

test('explicit protocol selects Responses and changes the cached reasoner', () => {
  const provider = { ...config };
  const settings = { active_provider: 'x', providers: { x: provider } };
  const manager = new LlmProviderManager({ store: { load: () => settings } });
  assert.equal(manager.getReasoner() instanceof ResponsesReasoner, false);
  provider.protocol = 'responses';
  validateConfig(settings);
  assert.ok(manager.getReasoner() instanceof ResponsesReasoner);
  provider.protocol = 'chat_completions';
  assert.equal(manager.getReasoner() instanceof ResponsesReasoner, false);
  provider.protocol = 'typo';
  assert.throws(() => validateConfig(settings), /protocol/);
});

test('non-stream tool round trip preserves opaque reasoning and call IDs', async t => {
  const requests = [];
  const reasoner = await endpoint(t, (body, res, req) => {
    assert.equal(req.url, '/v1/responses');
    assert.equal(req.headers.authorization, 'Bearer mock-key');
    requests.push(body);
    res.end(JSON.stringify(requests.length === 1 ? completed(
      { type: 'reasoning', id: 'rs1', encrypted_content: 'opaque-value', summary: [{ text: 'private' }] }, call
    ) : completed(message)));
  });
  const messages = [{ role: 'system', content: 'system' }, { role: 'user', content: 'sum' }];
  const decision = await reasoner.decide({ messages, tools: [tool] });
  assert.deepEqual(decision.tools, [{ call_id: 'call1', name: 'sum', args: { x: 3 } }]);
  assert.doesNotMatch(JSON.stringify(decision), /private|opaque-value/);
  messages.push(decision.assistantMessage, { role: 'tool', tool_call_id: 'call1', content: '3' });
  assert.equal((await reasoner.decide({ messages, tools: [tool] })).output, '完成');
  assert.deepEqual(requests[0].reasoning, { effort: 'medium' });
  assert.equal(requests[0].tools[0].name, 'sum');
  assert.equal(requests[0].store, false);
  assert.deepEqual(requests[1].input.slice(2).map(x => x.type), ['reasoning','function_call','function_call_output']);
  assert.equal(requests[1].input.at(-1).call_id, 'call1');
  assert.equal(requests[1].input[2].encrypted_content, 'opaque-value');
});

test('fragmented SSE emits only public text and commits the final batch once', async t => {
  const stream = ': keepalive\r\n\r\n' + [
    { type: 'response.reasoning_summary_text.delta', delta: 'private' },
    { type: 'response.function_call_arguments.done', arguments: call.arguments },
    { type: 'response.output_text.delta', delta: '完成' },
    { type: 'response.completed', response: completed(message, call, { ...call, call_id: 'call2' }) }
  ].map(event).join('');
  const reasoner = await endpoint(t, async (body, res) => {
    assert.equal(body.stream, true);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const bytes = Buffer.from(stream);
    const split = bytes.indexOf(Buffer.from('完成')) + 1;
    res.write(bytes.subarray(0, split));
    await new Promise(resolve => setImmediate(resolve));
    res.end(bytes.subarray(split));
  });
  const deltas = [];
  let early = 0;
  const result = await reasoner.decideStream({ messages: [], tools: [tool], onDelta: v => deltas.push(v),
    onToolCallStable: () => early++ });
  assert.equal(early, 0);
  assert.deepEqual(deltas, ['完成']);
  assert.deepEqual(result.tools.map(x => x.call_id), ['call1', 'call2']);
});

test('rejects the whole batch for malformed, invalid, unknown or repeated calls', () => {
  const reasoner = new ResponsesReasoner({ apiKey: 'mock' });
  const payload = reasoner.buildPayload({ messages: [], tools: [tool] });
  for (const patch of [{ arguments: '{' }, { arguments: '[]' }, { arguments: '{"x":"3"}' }, { name: 'unknown' }, { call_id: 'call1' }]) {
    assert.throws(() => reasoner.buildDecision(completed(call, { ...call, call_id: 'call2', ...patch }), payload));
  }
  payload.input.push({ type: 'function_call_output', call_id: 'call1', output: '3' });
  assert.throws(() => reasoner.buildDecision(completed(call), payload), /duplicate/);
});

test('rejects failed, incomplete, malformed and truncated SSE without leaking bodies', async t => {
  const cases = ['response.failed','response.incomplete','error'].map(type => event({ type, message: 'private' }));
  cases.push('data: private\n\n', event({ type: 'response.function_call_arguments.done', arguments: '{}' }));
  const reasoner = await endpoint(t, (_, res) => res.end(cases.shift()));
  while (cases.length) {
    await assert.rejects(reasoner.decideStream({ messages: [] }), err => !/private|mock-key/.test(err.message));
  }
});

test('cancellation and timeout interrupt an open response body', async t => {
  const controller = new AbortController();
  const reasoner = await endpoint(t, (_, res) => {
    res.write(event({ type: 'response.output_text.delta', delta: 'hello' }));
  }, { timeoutMs: 300 });
  await assert.rejects(reasoner.decideStream({ messages: [], signal: controller.signal,
    onDelta: () => controller.abort('private') }), { name: 'AbortError' });
  await assert.rejects(reasoner.decide({ messages: [] }), { name: 'TimeoutError' });
});
