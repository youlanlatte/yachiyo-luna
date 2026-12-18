const MAX_BYTES = 8 * 1024 * 1024;
const TARGET_RATE = 16000;

function asrError(code) { return Object.assign(new Error(code), { code }); }

function normalizeWav(audio) {
  const invalid = () => asrError('unsupported_audio');
  if (!Buffer.isBuffer(audio) || audio.length > MAX_BYTES) throw asrError('audio_too_large');
  if (audio.length < 12 || audio.toString('ascii', 0, 4) !== 'RIFF' ||
      audio.toString('ascii', 8, 12) !== 'WAVE' || audio.readUInt32LE(4) + 8 !== audio.length) throw invalid();
  let fmt;
  let data;
  for (let start = 12; start < audio.length;) {
    if (start + 8 > audio.length) throw invalid();
    const length = audio.readUInt32LE(start + 4);
    const end = start + 8 + length;
    if (end + (length % 2) > audio.length) throw invalid();
    const name = audio.toString('ascii', start, start + 4);
    if (name === 'fmt ' && !fmt) fmt = audio.subarray(start + 8, end);
    if (name === 'data' && !data) data = audio.subarray(start + 8, end);
    start = end + (length % 2);
  }
  if (!fmt || fmt.length < 16 || !data) throw invalid();
  const format = fmt.readUInt16LE(0);
  const channels = fmt.readUInt16LE(2);
  const rate = fmt.readUInt32LE(4);
  const bits = fmt.readUInt16LE(14);
  if (![1, 2].includes(channels) || rate < 8000 || rate > 96000 ||
      !((format === 1 && bits === 16) || (format === 3 && bits === 32))) throw invalid();
  const stride = channels * bits / 8;
  if (fmt.readUInt16LE(12) !== stride || data.length % stride) throw invalid();
  const frames = data.length / stride;
  if (frames / rate > 30) throw asrError('audio_too_long');
  if (!frames) throw asrError('empty_audio');
  const count = Math.ceil(frames * TARGET_RATE / rate);
  const wav = Buffer.alloc(44 + count * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(TARGET_RATE, 24); wav.writeUInt32LE(TARGET_RATE * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(count * 2, 40);
  function sample(frame) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const offset = frame * stride + c * bits / 8;
      const value = format === 1 ? data.readInt16LE(offset) : data.readFloatLE(offset) * 32768;
      if (!Number.isFinite(value)) throw invalid();
      sum += Math.max(-32768, Math.min(32767, value));
    }
    return sum / channels;
  }
  let nonzero = false;
  const step = rate / TARGET_RATE;
  for (let i = 0; i < count; i++) {
    const position = Math.min(i * step, frames - 1);
    const start = Math.floor(position);
    let value;
    if (step > 1) {
      // Weighted average over the source interval to attenuate aliasing.
      const end = Math.min(position + step, frames);
      let sum = 0;
      for (let j = start; j < end; j++) sum += sample(j) * (Math.min(end, j + 1) - Math.max(position, j));
      value = sum / (end - position);
    } else {
      const a = sample(start);
      value = a + (sample(Math.min(start + 1, frames - 1)) - a) * (position - start);
    }
    value = Math.round(value);
    nonzero ||= value !== 0;
    wav.writeInt16LE(value, 44 + i * 2);
  }
  if (!nonzero) throw asrError('empty_audio');
  return wav;
}

module.exports = { MAX_BYTES, normalizeWav, asrError };
