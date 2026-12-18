const { openRouterHeaders } = require('../usage/priceMatching');
const Ajv = require('ajv');
const { OpenAIReasoner } = require('./openaiReasoner');
const { readSseData } = require('./readSseData');
const { trackUsage } = require('../usage/trackUsage');
const { requestDecision } = require('./requestDecision');

class AnthropicError extends Error {}

function parseJson(text) {
  try { return JSON.parse(text); }
  catch { throw new AnthropicError('Invalid JSON in Anthropic payload'); }
}

function contentBlocks(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  return (content || []).map(part => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (part.type === 'image_url') {
      const url = part.image_url?.url;
      const inline = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(url);
      if (inline) return { type: 'image', source: { type: 'base64', media_type: inline[1], data: inline[2] } };
      if (/^https?:\/\//i.test(url)) return { type: 'image', source: { type: 'url', url } };
    }
    throw new AnthropicError('Unsupported Anthropic message content');
  });
}

function reasoningOptions(model, effort) {
  const id = model.replace(/-\d{8}$/, '');
  const full = /^claude-(?:opus-4-[78]|opus-5(?:-5)?|sonnet-5(?:-5)?|haiku-5-5|(?:fable|mythos)-5(?:-[12])?)$/.test(id)
    || id === 'claude-mythos-preview';
  const adaptive = full || ['claude-opus-4-6', 'claude-sonnet-4-6'].includes(id);
  if (adaptive && (['low', 'medium', 'high', 'max'].includes(effort) || (full && effort === 'xhigh'))) {
    return { thinking: { type: 'adaptive', display: 'omitted' }, output_config: { effort } };
  }
  const legacy = /^claude-(?:3-7-sonnet|opus-4(?:-[15])?|sonnet-4(?:-5)?|haiku-4-5)$/.test(id);
  const budget = new Map([['low', 1024], ['medium', 2048], ['high', 4096]]).get(effort);
  if (legacy && budget) return { thinking: { type: 'enabled', budget_tokens: budget } };
  return {};
}

async function readMessage(body, onDelta, observe) {
  const content = [];
  let started = false;
  let stopReason;
  let active;
  for await (const data of readSseData(body)) {
    const event = parseJson(data);
    switch (event?.type) {
      case 'ping': break;
      case 'error': throw new AnthropicError('Anthropic stream returned an error');
      case 'message_start':
        if (started) throw new AnthropicError('Duplicate Anthropic message start');
        started = true;
        observe(event.message?.usage, event.message, event);
        break;
      case 'content_block_start':
        if (!started || active || stopReason || event.index !== content.length || !event.content_block) {
          throw new AnthropicError('Invalid Anthropic block start');
        }
        active = { block: { ...event.content_block }, json: '' };
        break;
      case 'content_block_delta': {
        if (!active || event.index !== content.length) throw new AnthropicError('Invalid Anthropic block delta');
        const delta = event.delta;
        const block = active.block;
        if (block.type === 'text' && delta.type === 'text_delta') {
          block.text += delta.text;
          onDelta?.(delta.text);
        } else if (block.type === 'thinking' && delta.type === 'thinking_delta') {
          block.thinking += delta.thinking;
        } else if (block.type === 'thinking' && delta.type === 'signature_delta') {
          block.signature = (block.signature || '') + delta.signature;
        } else if (block.type === 'tool_use' && delta.type === 'input_json_delta') {
          active.json += delta.partial_json;
        }
        break;
      }
      case 'content_block_stop':
        if (!active || event.index !== content.length) throw new AnthropicError('Invalid Anthropic block stop');
        if (active.block.type === 'tool_use' && active.json) active.block.input = parseJson(active.json);
        content.push(active.block);
        active = null;
        break;
      case 'message_delta':
        if (!started || active) throw new AnthropicError('Invalid Anthropic message delta');
        observe(event.usage, event, event);
        stopReason = event.delta?.stop_reason || stopReason;
        break;
      case 'message_stop':
        if (!started || active || !stopReason) throw new AnthropicError('Incomplete Anthropic stream');
        return { content, stop_reason: stopReason };
    }
  }
  throw new AnthropicError('Anthropic stream ended before message_stop');
}

class AnthropicReasoner extends OpenAIReasoner {
  constructor(options) {
    super({ baseUrl: 'https://api.anthropic.com/v1', ...options });
    this.replay = new WeakMap();
    this.validator = new Ajv({ strict: false, addUsedSchema: false });
  }

  buildPayload({ messages, tools = [], stream }) {
    const turns = [];
    const system = [];
    for (const message of messages) {
      if (message.role === 'system') {
        const blocks = contentBlocks(message.content);
        if (blocks.some(block => block.type !== 'text')) throw new AnthropicError('Invalid Anthropic system message');
        system.push(...blocks);
        continue;
      }
      const role = message.role === 'assistant' ? 'assistant' : 'user';
      let blocks = this.replay.get(message);
      if (!blocks) {
        if (message.role === 'tool') {
          blocks = [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content }];
        } else {
          blocks = contentBlocks(message.content);
          for (const call of message.tool_calls || []) {
            blocks.push({ type: 'tool_use', id: call.id, name: call.function.name, input: parseJson(call.function.arguments) });
          }
        }
      }
      if (blocks.length) {
        const previous = turns.at(-1);
        if (previous?.role === role) previous.content.push(...blocks);
        else turns.push({ role, content: [...blocks] });
      }
    }
    const options = reasoningOptions(this.model, this.reasoningEffort);
    const payload = { model: this.model, max_tokens: options.thinking ? 8192 : 4096, stream, messages: turns, ...options };
    if (system.length) payload.system = system;
    if (tools.length) payload.tools = tools.map(tool => ({
      name: tool.name, description: tool.description || '', input_schema: tool.input_schema || { type: 'object' }
    }));
    return payload;
  }

  buildDecision(result, payload) {
    if (!Array.isArray(result?.content) || !['end_turn', 'stop_sequence', 'tool_use'].includes(result.stop_reason)) {
      throw new AnthropicError('Anthropic message did not complete');
    }
    const assistant = { role: 'assistant', content: '' };
    const seen = new Set(payload.messages.flatMap(turn => turn.content)
      .flatMap(block => block.type === 'tool_use' ? [block.id] : block.type === 'tool_result' ? [block.tool_use_id] : []));
    for (const block of result.content) {
      if (block.type === 'text') {
        if (typeof block.text !== 'string') throw new AnthropicError('Invalid Anthropic text block');
        assistant.content += block.text;
      }
      if (block.type === 'thinking' && (typeof block.thinking !== 'string' || !block.signature ||
          typeof block.signature !== 'string')) throw new AnthropicError('Missing or invalid Anthropic thinking signature');
      if (block.type === 'redacted_thinking' && (typeof block.data !== 'string' || !block.data)) {
        throw new AnthropicError('Invalid redacted Anthropic thinking block');
      }
      if (block.type !== 'tool_use') continue;
      const tool = payload.tools?.find(tool => tool.name === block.name);
      if (!tool || typeof block.id !== 'string' || !block.id.trim() || seen.has(block.id)) {
        throw new AnthropicError('Unknown or duplicate Anthropic tool call');
      }
      const args = block.input;
      if (!args || typeof args !== 'object' || Array.isArray(args) || tool.input_schema.$async ||
          this.validator.validate(tool.input_schema, args) !== true) {
        throw new AnthropicError('Invalid Anthropic tool arguments');
      }
      seen.add(block.id);
      (assistant.tool_calls ||= []).push({
        type: 'function', id: block.id, function: { name: block.name, arguments: JSON.stringify(args) }
      });
    }
    if (Boolean(assistant.tool_calls) !== (result.stop_reason === 'tool_use')) {
      throw new AnthropicError('Inconsistent Anthropic tool stop reason');
    }
    // Preserve signed provider blocks verbatim only for live messages from this instance.
    this.replay.set(assistant, result.content);
    return this.buildDecisionFromAssistantMessage(assistant);
  }

  decide(options) { return this.request(options, false); }
  decideStream(options) { return this.request(options, true); }

  request(options, stream) {
    return trackUsage(this, options, 'anthropic_messages', stream, tracker => this.requestTracked(options, stream, tracker));
  }

  async requestTracked(options, stream, tracker) {
    const payload = this.buildPayload({ ...options, stream });
    return requestDecision(this, {
      tracker,
      path: this.baseUrl.endsWith('/v1') ? '/messages' : '/v1/messages',
      headers: { ...openRouterHeaders(this.baseUrl), 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      payload, signal: options.signal, label: 'Anthropic', ErrorType: AnthropicError, retryNetwork: true, redirect: 'manual',
      read: async (response, observe) => {
        if (stream) return readMessage(response.body, options.onDelta, observe);
        const result = parseJson(await response.text());
        observe(result?.usage, result);
        return result;
      },
      decide: result => this.buildDecision(result, payload)
    });
  }
}

module.exports = { AnthropicReasoner };
