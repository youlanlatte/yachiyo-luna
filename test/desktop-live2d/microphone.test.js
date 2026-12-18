const test = require('node:test');
const assert = require('node:assert/strict');
const { mount, encodeWav, matchesShortcut } = require('../../apps/desktop-live2d/renderer/microphone');
const { normalizeWav } = require('../../apps/runtime/asr/wav');

test('microphone samples use the same WAV normalization as the test upload', () => {
  const pcm = new Float32Array(480).fill(0.4);
  const wav = normalizeWav(Buffer.from(encodeWav(pcm,48000)));
  assert.equal(wav.readUInt32LE(24),16000);
  assert.equal(wav.readUInt16LE(22),1);
  assert.equal(wav.readInt16LE(44),13107);
});

test('mock microphone permission, device selection, PTT, duplicate stop and disconnect', async t => {
  const { setImmediate: tick } = require('node:timers/promises');
  const nodes = Object.fromEntries(['mic-status','mic-meter','mic-device','mic-toggle','mic-cancel'].map(id =>
    [id,{ value:'', replaceChildren(){}, add(){} }]));
  const events = {};
  let processor;
  let track;
  let denied = false;
  let input;
  let submitted = 0;
  let stopped = 0;
  const accepted = [];
  const media = {
    addEventListener() {},
    enumerateDevices: async () => [{ kind:'audioinput', deviceId:'mic1' }],
    async getUserMedia(options) {
      input = options.audio;
      if (denied) throw new Error('denied');
      track = { stop(){ stopped++; }, addEventListener(name, fn){ this[name] = fn; } };
      return { getTracks:() => [track], getAudioTracks:() => [track] };
    }
  };
  const install = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{ configurable:true, value });
    t.after(() => old ? Object.defineProperty(globalThis,name,old) : delete globalThis[name]);
  };
  install('navigator',{ mediaDevices:media });
  install('Option',class {});
  install('window',{ addEventListener() {} });
  install('document',{ getElementById:id => nodes[id], addEventListener:(event, handler) => { events[event]=handler; } });
  const node = () => ({ connect(){}, disconnect(){} });
  install('AudioContext',class {
    sampleRate=48000;
    destination={};
    createMediaStreamSource(){ return node(); }
    createScriptProcessor(){ processor=node(); return processor; }
    createGain(){ return { ...node(),gain:{} }; }
    async resume(){}
    async close(){ this.state='closed'; }
  });
  mount({ bridge:{ onAsrInterrupt(){}, async asr(action) {
    if (action==='status') return { data:{ revision:'fixture',config:{ enabled:true, backend:'whisper', shortcut:'Alt+KeyV',deviceId:'mic1' } } };
    if (action==='transcribe') { submitted++; return { ok:true,data:{ text:'fixture' } }; }
    return { ok:true };
  } }, accept:(...args) => accepted.push(args), canAutoSend:() => true });
  await tick();
  const altV = { code:'KeyV', altKey:true, ctrlKey:false, shiftKey:false, metaKey:false, preventDefault(){} };
  events.keydown(altV);
  await tick();
  assert.deepEqual(input.deviceId,{ exact:'mic1' });
  processor.onaudioprocess({ inputBuffer:{ getChannelData:() => new Float32Array(480).fill(0.4) } });
  events.keyup(altV);
  events.keyup(altV);
  await tick();
  assert.equal(submitted,1);
  assert.deepEqual(accepted,[['fixture',false]]);
  nodes['mic-toggle'].onclick();
  await tick();
  track.ended();
  assert.match(nodes['mic-status'].textContent,/断开/);
  assert.equal(submitted,1);
  nodes['mic-toggle'].onclick();
  await tick();
  processor.onaudioprocess({ inputBuffer:{ getChannelData:() => new Float32Array(480).fill(0.4) } });
  nodes['mic-cancel'].onclick();
  events.keyup(altV);
  await tick();
  assert.equal(submitted, 1);
  assert.equal(accepted.length, 1);
  denied=true;
  nodes['mic-toggle'].onclick();
  await tick();
  assert.match(nodes['mic-status'].textContent,/权限/);
  assert.equal(stopped,3);
});

test('PTT requires an exact configured chord', () => {
  const altV = { code:'KeyV', altKey:true, ctrlKey:false, shiftKey:false, metaKey:false };
  assert.equal(matchesShortcut(altV,'Alt+KeyV'),true);
  assert.equal(matchesShortcut({...altV,ctrlKey:true},'Alt+KeyV'),false);
  assert.equal(matchesShortcut(altV,''),false);
});
