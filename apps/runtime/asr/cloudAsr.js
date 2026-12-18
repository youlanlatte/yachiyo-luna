const { asrError } = require('./wav');
const { authorizedBaseUrl } = require('../config/providerEndpointPolicy');

const OPENAI_BASE = 'https://api.openai.com/v1';
function asrBase(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) throw asrError('invalid_asr_config');
  return authorizedBaseUrl(value);
}

async function openAiTranscribe(wav, config, key, signal, fetcher = fetch) {
  if (!key) throw asrError('asr_key_missing');
  const base = asrBase(config.baseUrl || OPENAI_BASE);
  signal.throwIfAborted();
  const form = new FormData();
  form.set('file', new Blob([wav], { type:'audio/wav' }), 'recording.wav');
  form.set('model', config.model);
  if (config.language !== 'auto') form.set('language', config.language);
  const response = await fetcher(base + '/audio/transcriptions', {
    method:'POST', headers:{ Authorization:'Bearer ' + key }, body:form, signal, redirect:'error'
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw asrError(response.status === 401 || response.status === 403 ? 'asr_auth_failed' : 'backend_failed');
  }
  const reader = response.body?.getReader();
  if (!reader) throw asrError('backend_failed');
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 256 * 1024) throw asrError('backend_failed');
      chunks.push(value);
    }
    const row = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof row?.text !== 'string') throw asrError('backend_failed');
    return { text:row.text.trim(), confidence:null };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
module.exports = { OPENAI_BASE, asrBase, openAiTranscribe };
