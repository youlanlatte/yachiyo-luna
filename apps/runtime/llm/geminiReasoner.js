const { randomUUID } = require('node:crypto');
const Ajv = require('ajv');
const { OpenAIReasoner } = require('./openaiReasoner');
const { readSseData } = require('./readSseData');
const { trackUsage } = require('../usage/trackUsage');
const { requestDecision } = require('./requestDecision');

class GeminiError extends Error {}

const thinkingLevels = {
  'gemini-4-carbon': 'low medium high',
  'gemini-4-argon': 'low medium high',
  'gemini-4-neon': 'low medium high xhigh',
  'gemini-4-hydrogen': 'low medium high xhigh',
  'gemini-3.8-flash': 'low medium high',
  'gemini-3.6-flash': 'minimal low medium high',
  'gemini-3.5-flash-lite': 'minimal low medium high',
  'gemini-3.1-pro-preview': 'low medium high',
  'gemini-3.1-flash-lite': 'minimal low medium high',
  'gemini-3-flash-preview': 'minimal low medium high',
  'gemini-3-pro-preview': 'low high'
};

function thinkingConfig(model, effort) {
  const levels = Object.hasOwn(thinkingLevels, model) ? thinkingLevels[model].split(' ') : [];
  if (levels?.includes(effort)) return { thinkingLevel: effort.toUpperCase() };
  if (['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'].includes(model)) {
    const budget = new Map([['low', 1024], ['medium', 4096], ['high', 8192]]).get(effort);
    if (budget !== undefined) return { thinkingBudget: budget };
  }
  return undefined;
}

function parseJson(value) {
  try { return JSON.parse(value); }
  catch { throw new GeminiError('Invalid JSON in Gemini payload'); }
}

function contentParts(content) {
  if (typeof content === 'string') return content ? [{ text: content }] : [];
  return (content || []).map(part => {
    if (part.type === 'text') return { text: part.text };
    const image = part.type === 'image_url' &&
      /^data:(image\/(?:png|jpeg|webp|heic|heif));base64,([A-Za-z0-9+/=]+)$/.exec(part.image_url?.url);
    if (image) return { inlineData: { mimeType: image[1], data: image[2] } };
    throw new GeminiError('Unsupported Gemini input part; images require an inline image data URL');
  });
}

function collectChunk(chunk, result, observe, onDelta) {
  observe(chunk?.usageMetadata, chunk?.usageMetadata);
  if (chunk?.error) throw new GeminiError('Gemini response returned an error');
  if (chunk?.promptFeedback?.blockReason) throw new GeminiError('Gemini prompt blocked');
  if (chunk?.usageMetadata) result.usageMetadata = { ...result.usageMetadata, ...chunk.usageMetadata };
  const candidate = chunk?.candidates?.find(item => (item.index ?? 0) === 0);
  if (!candidate) return;
  if (candidate.finishReason && candidate.finishReason !== 'STOP') {
    throw new GeminiError('Gemini response blocked or incomplete');
  }
  const parts = candidate.content?.parts || [];
  if (!Array.isArray(parts) || (result.finished && parts.length)) {
    throw new GeminiError('Invalid Gemini candidate sequence');
  }
  for (const part of parts) {
    result.parts.push(part);
    if (!part.thought && typeof part.text === 'string' && part.text) onDelta?.(part.text);
  }
  if (candidate.finishReason === 'STOP') result.finished = true;
}

class GeminiReasoner extends OpenAIReasoner {
  #replay = new WeakMap();

  constructor(options) {
    super({ baseUrl: 'https://generativelanguage.googleapis.com/v1beta', ...options });
    this.validator = new Ajv({ strict: false, addUsedSchema: false });
  }

  buildPayload({ messages, tools = [], sessionId }) {
    const contents = [];
    const system = [];
    const wireCalls = new Map();
    let userAnchor;
    const append = (role, parts, mergeToolResults = false) => {
      if (!parts.length) return;
      const previous = contents.at(-1);
      if (mergeToolResults && previous?.role === 'user' && previous.parts.every(part => part.functionResponse)) {
        previous.parts.push(...parts);
      } else contents.push({ role, parts });
    };

    for (const message of messages) {
      if (message.role === 'system') {
        const parts = contentParts(message.content);
        if (parts.some(part => part.inlineData)) throw new GeminiError('Gemini system instructions require text');
        system.push(...parts);
      } else if (message.role === 'tool') {
        const call = wireCalls.get(message.tool_call_id);
        const name = call?.name || message.name;
        if (!name) throw new GeminiError('Gemini tool result has no matching function name');
        append('user', [{ functionResponse: {
          name, ...(call?.id ? { id: call.id } : {}), response: { result: message.content ?? '' }
        } }], true);
      } else if (message.role === 'assistant') {
        const saved = this.#replay.get(message);
        const compatible = saved && userAnchor && saved.userAnchor === userAnchor &&
          saved.model === this.model && saved.sessionId === sessionId;
        if (compatible) {
          append('model', saved.parts);
          for (const [localId, call] of saved.calls) wireCalls.set(localId, call);
        } else {
          const parts = contentParts(message.content);
          for (const call of message.tool_calls || []) {
            const wireCall = { name: call.function.name, args: parseJson(call.function.arguments) };
            wireCalls.set(call.id, wireCall);
            parts.push({ functionCall: wireCall });
          }
          append('model', parts);
        }
      } else if (message.role === 'user') {
        userAnchor = message;
        append('user', contentParts(message.content));
      }
    }

    const payload = { contents };
    if (system.length) payload.systemInstruction = { parts: system };
    const config = thinkingConfig(this.model.replace(/^models\//, ''), this.reasoningEffort);
    if (config) payload.generationConfig = { thinkingConfig: config };
    if (tools.length) payload.tools = [{ functionDeclarations: tools.map(tool => ({
      name: tool.name, description: tool.description || '', parametersJsonSchema: tool.input_schema || { type: 'object' }
    })) }];
    return payload;
  }

  buildDecision(result, payload, { messages, sessionId }) {
    if (!result.finished) throw new GeminiError('Gemini response ended before STOP');
    const assistant = { role: 'assistant', content: '' };
    const calls = new Map();
    const seen = new Set(payload.contents.flatMap(turn => turn.parts)
      .map(part => part.functionCall?.id || part.functionResponse?.id).filter(Boolean));
    for (const part of result.parts) {
      if (!part.thought && typeof part.text === 'string') assistant.content += part.text;
      if (!part.functionCall) continue;
      const call = part.functionCall;
      const schema = payload.tools?.[0].functionDeclarations.find(tool => tool.name === call.name)?.parametersJsonSchema;
      if (!schema || (call.id !== undefined && (typeof call.id !== 'string' || !call.id.trim() || seen.has(call.id)))) {
        throw new GeminiError('Unknown or duplicate Gemini function call');
      }
      // Protobuf JSON may omit an empty args object.
      const args = call.args === undefined ? {} : call.args;
      if (!args || typeof args !== 'object' || Array.isArray(args) || call.partialArgs || call.willContinue ||
          schema.$async || this.validator.validate(schema, args) !== true) {
        throw new GeminiError('Invalid or incomplete Gemini function arguments');
      }
      const id = call.id || randomUUID();
      seen.add(id);
      calls.set(id, call);
      (assistant.tool_calls ||= []).push({
        id, type: 'function', function: { name: call.name, arguments: JSON.stringify(args) }
      });
    }
    if (!assistant.content && !calls.size) throw new GeminiError('Empty Gemini response');
    this.#replay.set(assistant, {
      parts: result.parts, calls, model: this.model, sessionId,
      userAnchor: messages.findLast(message => message.role === 'user')
    });
    const decision = this.buildDecisionFromAssistantMessage(assistant);
    if (result.usageMetadata !== undefined) decision.usageMetadata = result.usageMetadata;
    return decision;
  }

  decide(options) { return this.request(options, false); }
  decideStream(options) { return this.request(options, true); }

  request(options, stream) {
    return trackUsage(this, options, 'gemini', stream, tracker => this.requestTracked(options, stream, tracker));
  }

  async requestTracked(options, stream, tracker) {
    const model = this.model.replace(/^models\//, '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(model)) throw new GeminiError('Invalid Gemini model identifier');
    const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const prefix = /\/v\d+(?:beta\d*|alpha\d*)?$/.test(this.baseUrl) ? '' : '/v1beta';
    const payload = this.buildPayload(options);
    return requestDecision(this, {
      tracker,
      path: prefix + '/models/' + model + ':' + method,
      headers: { 'x-goog-api-key': this.apiKey }, payload, signal: options.signal,
      label: 'Gemini', ErrorType: GeminiError, retryNetwork: true, redirect: 'manual',
      read: async (response, observe) => {
        const result = { parts: [], finished: false };
        if (stream) {
          for await (const raw of readSseData(response.body)) collectChunk(parseJson(raw), result, observe, options.onDelta);
        } else collectChunk(parseJson(await response.text()), result, observe);
        return result;
      },
      decide: result => this.buildDecision(result, payload, options)
    });
  }
}

module.exports = { GeminiReasoner };
