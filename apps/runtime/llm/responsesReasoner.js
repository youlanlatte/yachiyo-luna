const { createHash } = require('node:crypto');
const { openRouterHeaders } = require('../usage/priceMatching');
const { readSseData } = require('./readSseData');
const Ajv = require('ajv');
const { trackUsage } = require('../usage/trackUsage');
const { requestDecision } = require('./requestDecision');
const { OpenAIReasoner } = require('./openaiReasoner');

class ResponsesError extends Error {}

function inputItems(message, replay) {
  if (replay.has(message)) return replay.get(message);
  if (message.role === 'tool') {
    return [{ type: 'function_call_output', call_id: message.tool_call_id, output: message.content }];
  }
  let content = message.content;
  if (Array.isArray(content)) {
    content = content.map(part => {
      if (part.type === 'text') return { type: 'input_text', text: part.text };
      if (part.type === 'image_url') return {
        type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail || 'auto'
      };
      throw new ResponsesError('Unsupported Responses input content');
    });
  }
  const items = content ? [{ role: message.role, content }] : [];
  for (const call of message.tool_calls || []) {
    items.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments });
  }
  return items;
}

function parseJson(value) {
  try { return JSON.parse(value); }
  catch { throw new ResponsesError('Invalid JSON in Responses payload'); }
}

async function readStream(body, onDelta, observe, chatgptPlan) {
  for await (const data of readSseData(body)) {
    const event = parseJson(data);
    observe(event?.response?.usage, event?.response, event);
    switch (event?.type) {
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        if (typeof event.delta === 'string') onDelta?.(event.delta);
        break;
      case 'response.completed':
        return event.response;
      case 'error':
      case 'response.failed':
      case 'response.incomplete':
      case 'response.cancelled':
        if(chatgptPlan&&['subscription_sharing_usage_limit_exceeded','subscription_sharing_usage_unavailable'].includes(event.response?.error?.code ?? event.code))
          throw new ResponsesError('ChatGPT 套餐用量已达上限或当前不可用');
        throw new ResponsesError('Responses stream terminated unsuccessfully');
    }
  }
  throw new ResponsesError('Responses stream ended before completion');
}

class ResponsesReasoner extends OpenAIReasoner {
  constructor(options) {
    super(options);
    this.chatgptPlan = options?.chatgptPlan === true;
    // Opaque reasoning continuity is scoped to this provider and live message.
    this.replay = new WeakMap();
    this.planToolNames = new WeakMap();
    this.schemaValidator = new Ajv({ strict: false, addUsedSchema: false });
  }

  buildPayload({ messages, tools = [], stream = false }) {
    const payload = {
      model: this.model, stream, store: false, input: messages.flatMap(message => inputItems(message, this.replay)),
      include: ['reasoning.encrypted_content']
    };
    if(this.chatgptPlan) for(const item of payload.input) {if(item.role==='system')item.role='developer';}
    if (this.reasoningEffort) payload.reasoning = { effort: this.reasoningEffort };
    if (tools.length) payload.tools = tools.map(tool => ({
      type: 'function', name: tool.name, description: tool.description || '',
      parameters: tool.input_schema || { type: 'object' }, strict: false
    }));
    if(this.chatgptPlan) {
      const names=new Map();
      const alias=name=>'fn_'+createHash('sha256').update(name).digest('hex').slice(0,24);
      for(const item of payload.input) {
        if(item.type==='function_call'&&!item.namespace) {
          item.name=alias(item.name);
          item.namespace='yachiyo';
        }
      }
      if(payload.tools?.length) {
        payload.tools=[{type:'namespace',name:'yachiyo',description:'Yachiyo Luna local tools',tools:payload.tools.map(tool=>{
          const name=alias(tool.name);
          names.set(name,tool.name);
          return {...tool,name};
        })}];
      }
      this.planToolNames.set(payload,names);
    }
    return payload;
  }

  buildDecision(response, payload) {
    if (response?.status !== 'completed' || !Array.isArray(response.output)) {
      throw new ResponsesError('Responses request did not complete');
    }
    const seen = new Set(payload.input.filter(item => item.type === 'function_call' ||
      item.type === 'function_call_output').map(item => item.call_id));
    const assistant = { role: 'assistant', content: '' };
    const history = [];
    for (const item of response.output) {
      if (item.status && item.status !== 'completed') throw new ResponsesError('Incomplete Responses output item');
      if (item.type === 'reasoning') {
        if (item.encrypted_content) history.push({
          type: 'reasoning', id: item.id, summary: [], encrypted_content: item.encrypted_content
        });
      } else if (item.type === 'message') {
        const text = item.content.map(part => part.type === 'output_text' ? part.text :
          part.type === 'refusal' ? part.refusal : '').join('');
        assistant.content += text;
        history.push({ role: 'assistant', content: text });
      } else if (item.type === 'function_call') {
        const declared=this.chatgptPlan?payload.tools?.[0]?.tools:payload.tools;
        const tool = declared?.find(tool => tool.name === item.name);
        if (!tool || typeof item.call_id !== 'string' || !item.call_id.trim() || seen.has(item.call_id)) {
          throw new ResponsesError('Unknown or duplicate Responses function call');
        }
        seen.add(item.call_id);
        const localName=this.chatgptPlan?this.planToolNames.get(payload)?.get(item.name):item.name;
        if(!localName||(this.chatgptPlan&&item.namespace&&item.namespace!=='yachiyo'))throw new ResponsesError('Invalid Responses tool namespace');
        const args = typeof item.arguments === 'string' && parseJson(item.arguments);
        if (!args || typeof args !== 'object' || Array.isArray(args) ||
            tool.parameters.$async || this.schemaValidator.validate(tool.parameters, args) !== true) {
          throw new ResponsesError('Invalid Responses function arguments');
        }
        (assistant.tool_calls ||= []).push({ type: 'function', id: item.call_id,
          function: { name: localName, arguments: item.arguments } });
        history.push({ type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments,
          ...(this.chatgptPlan?{namespace:'yachiyo'}:{}) });
      }
    }
    if (!assistant.content && !assistant.tool_calls) throw new ResponsesError('Empty Responses output');
    if (assistant.tool_calls) this.replay.set(assistant, history);
    return this.buildDecisionFromAssistantMessage(assistant);
  }

  decide(options) { return this.request(options, false); }
  decideStream(options) { return this.request(options, true); }

  request(options, stream) {
    const streaming=this.chatgptPlan||stream;
    return trackUsage(this, options, 'responses', streaming, tracker => this.requestTracked(options, streaming, tracker));
  }

  async requestTracked(options, stream, tracker) {
    const payload = this.buildPayload({ ...options, stream });
    return requestDecision(this, {
      tracker,
      path: '/responses', headers: { ...openRouterHeaders(this.baseUrl), Authorization: 'Bearer ' + this.apiKey }, payload,
      read: async (response, observe) => {
        if (stream) return readStream(response.body, options.onDelta, observe,this.chatgptPlan);
        const result = parseJson(await response.text());
        observe(result?.usage, result);
        return result;
      },
      decide: result => this.buildDecision(result, payload), signal: options.signal,
      label: 'Responses', ErrorType: ResponsesError
    });
  }
}

module.exports = { ResponsesReasoner };
