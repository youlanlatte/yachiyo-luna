const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { LocalAsr } = require('../../apps/runtime/asr/localAsr');
const { normalizeWav } = require('../../apps/runtime/asr/wav');

function wav({ channels=2, rate=48000, frames=480, silent=false, float=false } = {}) {
  const bytes = float ? 4 : 2;
  const buffer = Buffer.alloc(44 + channels * frames * bytes);
  buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length-8,4);
  buffer.write('WAVEfmt ',8); buffer.writeUInt32LE(16,16);
  buffer.writeUInt16LE(float ? 3 : 1,20); buffer.writeUInt16LE(channels,22);
  buffer.writeUInt32LE(rate,24); buffer.writeUInt32LE(rate*channels*bytes,28);
  buffer.writeUInt16LE(channels*bytes,32); buffer.writeUInt16LE(bytes*8,34);
  buffer.write('data',36); buffer.writeUInt32LE(buffer.length-44,40);
  if (!silent) for (let i=44;i<buffer.length;i+=bytes) {
    if (float) buffer.writeFloatLE(0.5,i);
    else buffer.writeInt16LE(500,i);
  }
  return buffer;
}

async function fixture(t, run, timeoutMs, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'asr-fixture-'));
  t.after(() => fs.rm(dir, { recursive:true, force:true }));
  const cli = path.join(dir, process.platform === 'win32' ? 'mock.exe' : 'mock');
  const modelPath = path.join(dir, 'model');
  for (const file of [cli, modelPath, path.join(dir, 'tokens.txt')]) await fs.writeFile(file, 'fixture', { mode:0o700 });
  const asr = new LocalAsr({ configPath:path.join(dir,'settings.json'), run, timeoutMs,
    ...options, env:{ YACHIYO_WHISPER_CLI:cli, YACHIYO_SHERPA_ONNX_CLI:cli, ASR_CLI:cli, TEST_SECRET:'omitted', ...options.env } });
  return { asr, modelPath };
}

test('converts PCM stereo and float WAV to bounded mono PCM, rejecting silence and invalid audio', () => {
  const converted = normalizeWav(wav());
  assert.equal(converted.readUInt16LE(22),1);
  assert.equal(converted.readUInt32LE(24),16000);
  assert.equal(converted.length,364);
  assert.equal(converted.readInt16LE(44),500);
  assert.equal(normalizeWav(wav({ float:true })).readInt16LE(44),16384);
  assert.throws(() => normalizeWav(wav({ silent:true })), /empty_audio/);
  assert.throws(() => normalizeWav(wav({ frames:0 })), /empty_audio/);
  assert.throws(() => normalizeWav(wav().subarray(0,48)), /unsupported_audio/);
  assert.throws(() => normalizeWav(wav({ rate:8000, frames:240001 })), /audio_too_long/);
});

test('defaults disabled, persists config, checks local dependencies and switches recognition backends', async t => {
  const calls = [];
  const { asr, modelPath } = await fixture(t, async (_, args, options) => {
    calls.push({ args, options });
    assert.equal(options.env.TEST_SECRET, undefined);
    if (args.includes('-otxt')) await fs.writeFile(args[args.indexOf('-of')+1]+'.txt','こんにちは');
    return { stdout:'{"text":"你好"}\n' };
  });
  assert.equal((await asr.config()).enabled,false);
  await assert.rejects(asr.transcribe(wav()), /asr_disabled/);
  await asr.save({ enabled:true, modelPath, language:'ja' });
  assert.equal((await asr.status()).modelAvailable,true);
  assert.equal((await asr.transcribe(wav())).text,'こんにちは');
  assert.ok(calls[0].args.includes('-ng'));
  assert.ok(calls[0].args.includes('ja'));
  await assert.rejects(fs.stat(calls[0].options.cwd), { code:'ENOENT' });
  await asr.save({ enabled:true, backend:'funasr', modelPath, language:'auto', device:'gpu' });
  assert.equal((await asr.transcribe(wav())).text,'你好');
  assert.ok(calls[1].args.includes('--provider=cuda'));
  assert.ok(calls[1].args.includes('--sense-voice-language=auto'));
  await asr.save({ enabled:true, modelPath:modelPath+'.missing', language:'en' });
  await assert.rejects(asr.transcribe(wav()), /model_missing/);
  const missing = new LocalAsr({ configPath:asr.configPath, env:{} });
  await assert.rejects(missing.transcribe(wav()), /backend_unavailable/);
  await assert.rejects(asr.save({ language:'invalid' }), /invalid_asr_config/);
});

test('cloud selection requires the exact revision and sends only normalized audio to the chosen provider', async t => {
  const uploads = [];
  const { asr, modelPath } = await fixture(t, async (_, args) => {
    assert.ok(args.includes('--audio-ref'));
    const wavPath = new URL(args[args.indexOf('--audio-ref')+1]);
    assert.equal((await fs.readFile(wavPath)).readUInt32LE(24),16000);
    return { stdout:'{"text":"Aliyun fixture"}' };
  }, undefined, {
    codec:{ encrypt: value => Buffer.from(value).toString('base64'), decrypt: value => Buffer.from(value,'base64').toString() },
    fetcher: async (url, request) => {
      uploads.push({ url, request });
      return Response.json({ text:'OpenAI fixture' });
    }
  });
  await asr.save({ enabled:true, modelPath:modelPath+'.missing' });
  const local = await asr.status();
  await assert.rejects(asr.transcribe(wav(), { revision:local.revision }), /model_missing/);
  assert.equal(uploads.length,0);
  await asr.save({ enabled:true, backend:'openai', language:'ja', apiKey:'fixture-key' });
  const cloud = await asr.status();
  assert.equal(cloud.credentialStorage,'encrypted');
  assert.doesNotMatch(JSON.stringify(cloud), /fixture-key|ciphertext/);
  await assert.rejects(asr.transcribe(wav(), { revision:local.revision }), /asr_config_changed/);
  assert.equal(uploads.length,0);
  assert.equal((await asr.transcribe(wav(), { revision:cloud.revision })).text,'OpenAI fixture');
  assert.equal(uploads[0].url,'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(uploads[0].request.headers.Authorization,'Bearer fixture-key');
  assert.equal(uploads[0].request.redirect,'error');
  assert.equal(uploads[0].request.body.get('language'),'ja');
  assert.equal(uploads[0].request.body.get('model'),'gpt-4o-mini-transcribe');
  assert.equal(Buffer.from(await uploads[0].request.body.get('file').arrayBuffer()).readUInt32LE(24),16000);
  await asr.save({ enabled:true, backend:'aliyun' });
  const aliyun = await asr.status();
  assert.equal((await asr.transcribe(wav(), { revision:aliyun.revision })).text,'Aliyun fixture');
  assert.equal(uploads.length,1);
});

test('cancel, timeout and shutdown abort workers, keep one job and remove temporary files', async t => {
  let started;
  const folders = [];
  const { asr, modelPath } = await fixture(t, (_, __, options) => new Promise((resolve, reject) => {
    folders.push(options.cwd);
    options.signal.addEventListener('abort', () => reject(new Error('private transcript')), { once:true });
    started();
  }), 100);
  const keepAlive = setInterval(() => {},1000);
  t.after(() => clearInterval(keepAlive));
  await asr.save({ enabled:true, modelPath });
  for (const mode of ['cancel','timeout','shutdown']) {
    const controller = new AbortController();
    const ready = new Promise(resolve => { started = resolve; });
    const job = asr.transcribe(wav(), { signal:controller.signal });
    const result = assert.rejects(job, mode === 'timeout' ? /asr_timeout/ : /asr_cancelled/);
    await ready;
    await assert.rejects(asr.transcribe(wav()), /asr_busy/);
    if (mode === 'cancel') controller.abort();
    if (mode === 'shutdown') asr.close();
    await result;
    await asr.whenIdle();
    await assert.rejects(fs.stat(folders.at(-1)), { code:'ENOENT' });
  }
});
