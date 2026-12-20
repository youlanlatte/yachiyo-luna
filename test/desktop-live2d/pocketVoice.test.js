const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {createPocketVoice,spokenLines}=require('../../apps/desktop-live2d/main/pocketVoice');

test('only Japanese reply text is spoken, never code blocks or hidden reasoning',()=>{
  assert.deepEqual(spokenLines('<think>いえ</think>\n【JP】おはよう！\n早上好。'),['おはよう！']);
  assert.deepEqual(spokenLines('只有中文。'),[]);
  assert.deepEqual(spokenLines('\x60\x60\x60\nあいう\n\x60\x60\x60'),[]);
  assert.deepEqual(spokenLines('こんにちは。元気？'),['こんにちは。','元気？']);
});

test('missing voice stays offline; toggling persists, cancellation isolates previous PCM and completion',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-test-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const audio=[],jobs=[];
  const init=()=>createPocketVoice({home,sendAudio:msg=>audio.push(msg),sendStatus:()=>{},spawnWorker:(_python,args)=>{
    assert.ok(!args.join(' ').includes('おはよう'));
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough(),kill(){this.killed=true;}});
    jobs.push(child);return child;
  }});
  assert.equal(init().speak('おはよう'),false);
  const model=path.join(home,'models','pocket-ja');
  fs.mkdirSync(model,{recursive:true});fs.mkdirSync(path.join(home,'config'));
  for(const file of ['voice.bin','decoder.onnx','step.onnx','vocab.tsv'])fs.writeFileSync(path.join(model,file),'test');
  const python=path.join(home,'pocket-ja-venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  fs.mkdirSync(path.dirname(python),{recursive:true});fs.writeFileSync(python,'');
  const voice=init();
  assert.equal(voice.command('toggle').enabled,false);
  assert.equal(init().snapshot().enabled,false);
  voice.command('toggle');
  voice.speak('おはよう');voice.speak('こんにちは');
  assert.equal(jobs[0].killed,true);
  jobs[0].stdout.write(Buffer.from([3,4]));jobs[0].emit('close',0);
  jobs[1].stdout.write(Buffer.from([1,2]));jobs[1].emit('close',0);
  assert.equal(audio.filter(row=>row.type==='play').length,1);
  assert.deepEqual([...audio.at(-1).pcm],[1,2]);
  voice.finished(audio.at(-1).sequence-1,true);
  assert.equal(voice.snapshot().phase,'playing');
  voice.stop();
  assert.equal(audio.at(-1).type,'stop');
  assert.equal(voice.snapshot().phase,'idle');
});
