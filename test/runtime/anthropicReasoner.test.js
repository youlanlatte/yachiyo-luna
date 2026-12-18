const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { AnthropicReasoner } = require('../../apps/runtime/llm/anthropicReasoner');
const { LlmProviderManager } = require('../../apps/runtime/config/llmProviderManager');
const { validateConfig } = require('../../apps/runtime/config/providerConfigStore');

const messages = [{ role: 'user', content: 'hello' }];
const tool = { name: 'sum', input_schema: {
  type: 'object', properties: { x: { type: 'integer' } }, required: ['x']
} };
const thinking = { type: 'thinking', thinking: 'private', signature: 'signed' };
const redacted = { type: 'redacted_thinking', data: 'opaque' };
const call = { type: 'tool_use', id: 'toolu_a', name: 'sum', input: { x: 4 } };

async function mock(t, respond, options = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ url: req.url, headers: req.headers, body: JSON.parse(raw) });
    respond(res, requests.length);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/proxy/v1';
  return { requests, reasoner: new AnthropicReasoner({
    baseUrl, apiKey: 'mock-secret', model: 'claude-sonnet-4-6', reasoningEffort: 'medium', retryDelayMs: 1, ...options
  }) };
}

test('manager selects Anthropic and isolates model changes; effort is model-specific', () => {
  const provider = { type: 'openai_compatible', protocol: 'anthropic_messages', base_url: 'http://localhost',
    model: 'claude-sonnet-4-6', api_key: 'mock', reasoning_effort: 'max' };
  const config = { active_provider: 'a', providers: { a: provider } };
  validateConfig(config);
  const manager = new LlmProviderManager({ store: { load: () => config } });
  const first = manager.getReasoner();
  assert.ok(first instanceof AnthropicReasoner);
  assert.deepEqual(first.buildPayload({ messages }).output_config, { effort: 'max' });
  provider.model = 'claude-haiku-4-5-20251001';
  assert.notEqual(manager.getReasoner(), first);
  assert.equal(manager.getReasoner().buildPayload({ messages }).output_config, undefined);
  provider.reasoning_effort = 'low';
  assert.deepEqual(manager.getReasoner().buildPayload({ messages }).thinking, { type: 'enabled', budget_tokens: 1024 });
  provider.model = 'custom-unknown';
  assert.equal(manager.getReasoner().buildPayload({ messages }).thinking, undefined);
});

test('non-stream system, images, assistant and parallel tool results round trip', async t => {
  const second = { ...call, id: 'toolu_b' };
  const { reasoner, requests } = await mock(t, (res, count) => res.end(JSON.stringify(count === 1
    ? { content: [thinking, redacted, call, second], stop_reason: 'tool_use' }
    : { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' })));
  const history = [{ role: 'system', content: 'rules' }, ...messages, { role: 'assistant', content: 'reply' },
    { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
      { type: 'image_url', image_url: { url: 'https://example.org/test.png' } }] }];
  const decision = await reasoner.decide({ messages: history, tools: [tool] });
  assert.equal(decision.tools.length, 2);
  assert.doesNotMatch(JSON.stringify(decision), /private|signed|opaque/);
  history.push(decision.assistantMessage, ...decision.tools.map(item => ({
    role: 'tool', tool_call_id: item.call_id, content: '4'
  })));
  assert.equal((await reasoner.decide({ messages: history, tools: [tool] })).output, 'done');
  assert.equal(requests[0].url, '/proxy/v1/messages');
  assert.equal(requests[0].headers['x-api-key'], 'mock-secret');
  assert.equal(requests[0].headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(requests[0].body.system, [{ type: 'text', text: 'rules' }]);
  assert.deepEqual(requests[0].body.messages.at(-1).content.slice(1).map(b => b.source.type), ['base64', 'url']);
  assert.deepEqual(requests[1].body.messages.at(-2).content, [thinking, redacted, call, second]);
  assert.deepEqual(requests[1].body.messages.at(-1).content.map(b => b.tool_use_id), [call.id, second.id]);
  const other = new AnthropicReasoner({ apiKey: 'other', model: reasoner.model });
  assert.doesNotMatch(JSON.stringify(other.buildPayload({ messages: history })), /private|signed|opaque/);
});

const event = (type, fields = {}) => 'event: ' + type + '\r\ndata: ' + JSON.stringify({ type, ...fields }) + '\r\n\r\n';
const streamedCall = event('message_start') + event('ping') +
  event('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }) +
  event('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'private' } }) +
  event('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'signed' } }) +
  event('content_block_stop', { index: 0 }) +
  event('content_block_start', { index: 1, content_block: { ...call, input: {} } }) +
  ['{"x":', '4}'].map(partial_json => event('content_block_delta', { index: 1,
    delta: { type: 'input_json_delta', partial_json } })).join('') +
  event('content_block_stop', { index: 1 }) + event('message_delta', { delta: { stop_reason: 'tool_use' } });

test('stream validates complete tool call and preserves signature only after message_stop', async t => {
  const { reasoner } = await mock(t, (res, count) => {
    res.write(streamedCall.slice(0, 23));
    res.end(streamedCall.slice(23) + (count === 1 ? '' : event('message_stop')));
  });
  let early = 0;
  const deltas = [];
  const options = { messages, tools: [tool], onToolCallStable: () => early++, onDelta: d => deltas.push(d) };
  await assert.rejects(reasoner.decideStream(options), /message_stop/);
  const decision = await reasoner.decideStream(options);
  assert.deepEqual(decision.tool.args, { x: 4 });
  assert.equal(early, 0);
  assert.deepEqual(deltas, []);
  assert.deepEqual(reasoner.buildPayload({ messages: [...messages, decision.assistantMessage] })
    .messages.at(-1).content, [thinking, call]);
});

test('invalid schema, duplicate IDs and unsigned thinking reject the complete batch', () => {
  const reasoner = new AnthropicReasoner({ apiKey: 'mock' });
  const payload = reasoner.buildPayload({ messages, tools: [tool] });
  for (const block of [call, { ...call, id: 'other', input: { x: 'bad' } }, { ...thinking, signature: '' }]) {
    assert.throws(() => reasoner.buildDecision({ stop_reason: 'tool_use', content: [call, block] }, payload));
  }
});

test('stream handles text, cancellation, timeout and upstream error without leaking payloads', async t => {
  const controller = new AbortController();
  const { reasoner } = await mock(t, (res, count) => {
    if (count === 3) return res.end(event('error', { error: { message: 'private mock-secret' } }));
    res.write(event('message_start') + event('content_block_start', {
      index: 0, content_block: { type: 'text', text: '' }
    }) + event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hello' } }));
  }, { timeoutMs: 300 });
  await assert.rejects(reasoner.decideStream({ messages, signal: controller.signal, onDelta: value => {
    assert.equal(value, 'hello');
    controller.abort('private');
  } }), { name: 'AbortError' });
  await assert.rejects(reasoner.decideStream({ messages }), { name: 'TimeoutError' });
  await assert.rejects(reasoner.decideStream({ messages }), { message: 'Anthropic stream returned an error' });
});

test('transient connection failure retries before any stream data', async t => {
  const { reasoner, requests } = await mock(t, (res, count) => {
    if (count === 1) return res.destroy();
    res.end(JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }));
  });
  assert.equal((await reasoner.decide({ messages })).output, 'ok');
  assert.equal(requests.length, 2);
});
