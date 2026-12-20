const path = require('node:path');
const fs = require('node:fs');
const {spawn} = require('node:child_process');

function spokenLines(output) {
  const clean = String(output || '').replace(/[\x60]{3}[\s\S]*?(?:[\x60]{3}|$)/g,'')
    .replace(/<(think|analysis)>[\s\S]*?(?:<\/\1>|$)/gi,'')
    .replace(/https?:\/\/\S+|[\x60][^\x60]*[\x60]/g,'');
  const lines=clean.split(/\r?\n/).map(s=>s.trim()).filter(s=>s);
  const labeled=lines.filter(s=>s.startsWith('【JP】'));
  const text=(labeled.length?labeled:lines).map(s=>s.replace(/^【JP】\s*/,''))
    .filter(s=>/[\u3041-\u30fa]/.test(s)).join(' ');
  const sentences=[];
  for(const match of text.matchAll(/[^。！？!?]+[。！？!?]*/gu)) {
    const part=match[0].trim();
    if(!part || [...part].length>165 || !/[\p{L}]/u.test(part))continue;
    sentences.push(part);
    if(sentences.length===3)break;
  }
  return sentences;
}

function createPocketVoice({home,sendAudio,sendStatus,spawnWorker=spawn}) {
  const root=path.join(home,'models','pocket-ja');
  const python=process.env.YACHIYO_POCKET_PYTHON || path.join(home,'pocket-ja-venv',
    process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const ready=[python,...['step.onnx','decoder.onnx','vocab.tsv','voice.bin'].map(f=>path.join(root,f))]
    .every(file=>{
      try{return fs.statSync(file).isFile();}catch{return false;}
    });
  const setting=path.join(home,'config','pocket-ja.disabled');
  let enabled=ready && !fs.existsSync(setting), job=null, sequence=0, phase='idle';
  const snapshot=()=>({ready,enabled,phase,sequence});
  const status=value=>{phase=value;sendStatus(snapshot());};
  function stop(next='idle'){
    sequence++;
    if(job){clearTimeout(job.timer);job.child.kill();job=null;}
    sendAudio({type:'stop',sequence});
    status(next);
  }
  function speak(text,preview=false) {
    if(!ready || (!enabled&&!preview))return false;
    const lines=spokenLines(text);
    if(!lines.length)return false;
    stop();
    const id=sequence;
    status('synthesizing');
    try{
      const worker=fs.readFileSync(path.join(__dirname,'pocket_ja.py'),'utf8');
      const child=spawnWorker(python,['-I','-u','-c',worker,root],{windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
      const chunks=[];
      let size=0;
      const fail=()=>{if(id===sequence)stop('failed');};
      job={child,timer:setTimeout(fail,90000)};
      child.on('error',fail);
      child.stdin.on('error',fail);
      child.stdout.on('error',fail);
      child.stdout.on('data',chunk=>{
        if(id!==sequence)return;
        size+=chunk.length;
        if(size>24000*2*45)return fail();
        chunks.push(chunk);
      });
      child.on('close',code=>{
        if(id!==sequence)return;
        if(code!==0 || !size || size%2)return fail();
        clearTimeout(job.timer);
        job=null;
        status('playing');
        sendAudio({type:'play',sequence:id,pcm:Uint8Array.from(Buffer.concat(chunks))});
      });
      child.stdin.end(lines.join('\n'),'utf8');
      return true;
    }catch{stop('failed');return false;}
  }
  function command(action){
    if(action==='stop')stop();
    if(action==='toggle'&&ready){
      if(enabled)fs.writeFileSync(setting,'off',{mode:0o600});
      else fs.rmSync(setting,{force:true});
      enabled=!enabled;
      stop();
    }
    if(action==='preview')speak('こんにちは、月見ヤチヨです。今日もよろしくね！',true);
    return snapshot();
  }
  return {snapshot,speak,stop,command,finished(id,ok){
    if(id===sequence&&phase==='playing')status(ok?'idle':'failed');
  }};
}
module.exports={createPocketVoice,spokenLines};
