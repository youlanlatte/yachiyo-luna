const { fingerprint } = require('./incrementalJsonl');
const { count } = require('./usageTokens');

const SOURCE = 'codex';
const fields = {
  input_tokens: 'input_tokens',
  output_tokens: 'output_tokens',
  cached_tokens: 'cached_input_tokens',
  cache_write_tokens: 'cache_write_input_tokens',
  reasoning_tokens: 'reasoning_output_tokens',
  total_tokens: 'total_tokens'
};
const keys = Object.keys(fields);
const primary = ['total_tokens', 'input_tokens', 'output_tokens'];


function identifier(value, pattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,127}$/) {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

function counters(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const result = Object.fromEntries(keys.map(key => [key, count(usage[fields[key]])]));
  if (result.total_tokens === null && result.input_tokens !== null && result.output_tokens !== null) {
    result.total_tokens = count(result.input_tokens + result.output_tokens);
  }
  return keys.some(key => result[key] !== null) ? result : null;
}

function parseStamp(value) {
  // Require an explicit UTC offset so the same file imports identically on every host.
  if (typeof value !== 'string') return null;
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!parts) return null;
  const timestamp = count(Date.parse(value));
  if (timestamp === null) return null;
  return { timestamp, stampKey: [timestamp, (parts[2] || '').padEnd(9, '0').slice(3)] };
}

const metadataKeys = new Set([
  'type', 'timestamp', 'id', 'event_id', 'response_id', 'payload', 'info', 'model',
  'model_id', 'thread_id', 'session_id', 'forked_from_id',
  'last_token_usage', 'total_token_usage', 'usage', 'thread_token_usage',
  ...Object.values(fields)
]);

function readMetadata(line) {
  let offset = 0;
  const whitespace = () => { while ([9, 10, 13, 32].includes(line[offset])) offset++; };
  function string(decode) {
    const start = offset++;
    while (offset < line.length) {
      const byte = line[offset++];
      if (byte === 92) offset++;
      else if (byte === 34) return decode ? JSON.parse(line.toString('utf8', start, offset)) : null;
    }
    throw new Error('Unterminated JSON string');
  }
  function value(keep, depth) {
    if (depth > 64) throw new Error('JSON depth limit');
    whitespace();
    if (line[offset] === 34) return string(keep);
    if (line[offset] === 123 || line[offset] === 91) {
      const object = line[offset++] === 123;
      const end = object ? 125 : 93;
      const result = keep && object ? Object.create(null) : null;
      whitespace();
      if (line[offset] === end) { offset++; return result; }
      while (offset < line.length) {
        let key;
        if (object) {
          if (line[offset] !== 34) throw new Error('Invalid JSON key');
          key = string(Boolean(result));
          whitespace();
          if (line[offset++] !== 58) throw new Error('Invalid JSON separator');
        }
        const selected = Boolean(result && metadataKeys.has(key));
        const item = value(selected, depth + 1);
        if (selected) result[key] = item;
        whitespace();
        if (line[offset] === end) { offset++; return result; }
        if (line[offset++] !== 44) throw new Error('Invalid JSON separator');
        whitespace();
      }
      throw new Error('Unterminated JSON value');
    }
    const start = offset;
    while (offset < line.length && ![9, 10, 13, 32, 44, 93, 125].includes(line[offset])) offset++;
    if (offset === start) throw new Error('Missing JSON value');
    return JSON.parse(line.toString('utf8', start, offset));
  }
  if (line[0] === 0xef && line[1] === 0xbb && line[2] === 0xbf) offset = 3;
  const result = value(true, 0);
  whitespace();
  if (offset !== line.length) throw new Error('Invalid JSON suffix');
  return result;
}

function parseUsageLine(line, state) {
  // Buffer matching rejects ordinary transcripts before decoding any string values.
  if (!['session_meta', 'turn_context', 'token_count', 'token_usage_record'].some(kind => line.includes(kind))) return null;
  let row;
  try { row = readMetadata(line); } catch { return null; }
  const kind = row?.type;
  if (!['event_msg', 'token_count', 'token_usage_record', 'session_meta', 'turn_context'].includes(kind)) return null;
  const data = row.payload;
  if (!data || typeof data !== 'object') return null;
  if (kind === 'session_meta') {
    state.sessionId = identifier(data.thread_id) || identifier(data.id) || state.sessionId;
    state.model = identifier(data.model);
    state.hasSessionMeta = true;
    state.continuation = Boolean(identifier(data.forked_from_id));
    return null;
  }
  if (kind === 'turn_context') {
    state.model = identifier(data.model || data.model_id);
    return null;
  }
  if (kind === 'event_msg' && data.type !== 'token_count') return null;
  const stamp = parseStamp(row.timestamp ?? data.timestamp);
  if (!stamp) return null;
  const info = data.info ?? data;
  const native = kind === 'token_usage_record';
  const delta = counters(native ? data.usage : info.last_token_usage);
  const snapshot = counters(native ? data.thread_token_usage : info.total_token_usage);
  if (!delta && !snapshot) return null;
  const sessionId = identifier(data.thread_id) || (state.hasSessionMeta ? state.sessionId : identifier(data.session_id) || state.sessionId);
  const model = identifier(data.model || info.model) || state.model || null;
  const explicit = identifier(data.response_id || data.event_id || row.event_id || row.id);
  const id = fingerprint([sessionId, explicit ? ['id', explicit] : [stamp.stampKey, delta, snapshot]]);
  const incrementKey = delta ? fingerprint([sessionId, stamp.stampKey, delta]) : null;
  return { id, sessionId, model, timestamp: stamp.timestamp, delta, snapshot, incrementKey, continuation: state.continuation };
}

function applyUsageRecord(record, state) {
  const { snapshot } = record;
  const delta = record.repeatedIncrement ? null : record.delta;
  if (!delta && !snapshot) return null;
  const high = state.high ||= {};
  const pending = state.pending ||= {};
  let tokens;
  let incomplete = false;

  if (snapshot) {
    const comparable = primary.filter(key => count(high[key]) !== null && snapshot[key] !== null);
    const prior = state.hasSnapshot === true;
    const dropped = comparable.some(key => snapshot[key] < high[key]);
    const comparableTotals = comparable.includes('total_tokens') ? ['total_tokens'] : ['input_tokens', 'output_tokens'];
    const unchanged = comparableTotals.every(key => comparable.includes(key) && snapshot[key] === high[key]);
    if (dropped || unchanged) return null;
    if (!prior && record.continuation && !delta) {
      for (const key of keys) if (snapshot[key] !== null) high[key] = snapshot[key];
      state.hasSnapshot = true;
      return null;
    }

    tokens = {};
    for (const key of keys) {
      const after = snapshot[key];
      const before = count(high[key]);
      const seen = pending[key] || 0;
      let difference = null;
      if (after !== null && before !== null) difference = count(after - before - seen);
      else if (!prior && after !== null) difference = count(after - seen);
      const last = delta?.[key] ?? null;
      // Use a reported increment unless the comparable cumulative interval
      // proves it overlaps counters that were already imported.
      tokens[key] = last !== null && (difference === null ? !seen && (after === null || before === null) : last <= difference)
        ? last : difference;
      if (after !== null) {
        high[key] = Math.max(before ?? 0, after);
        pending[key] = 0;
      } else if (tokens[key] !== null) {
        pending[key] = (pending[key] || 0) + tokens[key];
      }
      if (primary.includes(key) && difference !== null && tokens[key] !== difference) incomplete = true;
    }
    state.hasSnapshot = true;
    if (record.continuation && !prior) incomplete = true;
    // A first snapshot without a comparable baseline cannot locate earlier
    // consumption in time once independent increments have been imported.
    if (state.hasUsage && !prior) incomplete = true;
  } else {
    tokens = delta;
    for (const key of keys) {
      if (tokens[key] !== null) pending[key] = (pending[key] || 0) + tokens[key];
    }
  }

  if (!keys.some(key => tokens[key] !== null && tokens[key] > 0)) return null;
  state.hasUsage = true;
  const id = SOURCE + ':' + record.id;
  return {
    event_id: id, request_id: id, source: SOURCE, protocol: 'codex_jsonl', provider: 'codex',
    model: record.model, session_id: record.sessionId, timestamp: record.timestamp,
    request_kind: 'imported', status: incomplete || primary.some(key => tokens[key] === null)
      ? 'incomplete' : 'observed',
    attempt: 1, ...tokens
  };
}

module.exports = { SOURCE, fingerprint, parseUsageLine, applyUsageRecord };
