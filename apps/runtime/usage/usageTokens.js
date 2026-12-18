const TOKEN_FIELDS = [
  'input_tokens', 'output_tokens', 'cached_tokens', 'cache_write_tokens',
  'reasoning_tokens', 'total_tokens', 'uncached_input_tokens', 'tool_prompt_tokens'
];

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function sumKnown(...values) {
  return values.every(value => value !== null) ? count(values.reduce((sum, value) => sum + value, 0)) : null;
}

// Copy only numeric fields. Cumulative snapshots replace counters instead of adding deltas.
function mergeUsage(protocol, counters, usage) {
  if (!usage || typeof usage !== 'object') return;
  let fields;
  switch (protocol) {
    case 'chat_completions':
      fields = {
        input: usage.prompt_tokens, output: usage.completion_tokens, total: usage.total_tokens,
        cached: usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens,
        cacheWrite: usage.prompt_tokens_details?.cache_write_tokens,
        reasoning: usage.completion_tokens_details?.reasoning_tokens
      };
      break;
    case 'responses':
      fields = {
        input: usage.input_tokens, output: usage.output_tokens, total: usage.total_tokens,
        cached: usage.input_tokens_details?.cached_tokens, cacheWrite: usage.input_tokens_details?.cache_write_tokens,
        reasoning: usage.output_tokens_details?.reasoning_tokens
      };
      break;
    case 'anthropic_messages':
      fields = {
        uncached: usage.input_tokens, output: usage.output_tokens,
        cached: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens,
        reasoning: usage.output_tokens_details?.thinking_tokens
      };
      break;
    case 'gemini':
      fields = {
        prompt: usage.promptTokenCount, candidates: usage.candidatesTokenCount, total: usage.totalTokenCount,
        cached: usage.cachedContentTokenCount, toolPrompt: usage.toolUsePromptTokenCount, reasoning: usage.thoughtsTokenCount
      };
      break;
    default: return;
  }
  for (const [key, value] of Object.entries(fields)) {
    if (count(value) !== null) counters[key] = value;
  }
}

function normalizedUsage(protocol, counters) {
  const cached = count(counters.cached);
  const cacheWrite = count(counters.cacheWrite);
  const reasoning = count(counters.reasoning);
  const uncached = count(counters.uncached);
  const toolPrompt = count(counters.toolPrompt);
  let input = count(counters.input);
  let output = count(counters.output);
  let total = count(counters.total);
  if (protocol === 'anthropic_messages') {
    input = sumKnown(uncached, cached, cacheWrite);
  } else if (protocol === 'gemini') {
    const prompt = count(counters.prompt);
    const candidates = count(counters.candidates);
    input = sumKnown(prompt, toolPrompt);
    output = sumKnown(candidates, reasoning);
    // If Google's reported total reconciles exactly, omitted optional components
    // contribute nothing to these subtotals. Their individual fields stay unknown.
    const reportedInput = prompt === null ? null : sumKnown(prompt, toolPrompt ?? 0);
    const reportedOutput = candidates === null ? null : sumKnown(candidates, reasoning ?? 0);
    if (total !== null && total === sumKnown(reportedInput, reportedOutput)) {
      input = reportedInput;
      output = reportedOutput;
    }
  }
  total ??= sumKnown(input, output);
  return {
    input_tokens: input, output_tokens: output, cached_tokens: cached, cache_write_tokens: cacheWrite,
    reasoning_tokens: reasoning, total_tokens: total, uncached_input_tokens: uncached, tool_prompt_tokens: toolPrompt
  };
}

module.exports = { TOKEN_FIELDS, count, mergeUsage, normalizedUsage };
