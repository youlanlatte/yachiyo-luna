'use strict';
window.bindPocketAudio=(bridge,getState)=>{
  let context, source, frame, generation=0;
  function stop(){
    generation++;
    cancelAnimationFrame(frame);
    if(source){source.onended=null;source.stop();source.disconnect();source=null;}
    const state=getState();
    if(state){state.lip=0;if(state.mode==='speak')state.mode='idle';}
  }
  bridge.onPocketAudio(async message=>{
    stop();
    if(message.type!=='play')return;
    const id=generation;
    try{
      context??=new AudioContext();
      await context.resume();
      if(id!==generation)return;
      const bytes=message.pcm;
      const samples=new Int16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2);
      const buffer=context.createBuffer(1,samples.length,24000);
      const data=buffer.getChannelData(0);
      for(let i=0;i<data.length;i++)data[i]=samples[i]/32768;
      const node=context.createBufferSource();
      source=node;
      node.buffer=buffer;
      node.connect(context.destination);
      const start=context.currentTime;
      function tick(){
        if(id!==generation)return;
        const state=getState();
        if(state){
          const offset=Math.floor((context.currentTime-start)*24000);
          let sum=0;
          for(let i=offset;i<Math.min(offset+480,data.length);i++)sum+=data[i]*data[i];
          state.mode='speak';
          state.lip=.33*state.lip+.67*Math.min(1,Math.sqrt(sum/480)*5.5);
        }
        frame=requestAnimationFrame(tick);
      }
      node.onended=()=>{
        if(id!==generation)return;
        stop();
        bridge.pocketFinished(message.sequence,true);
      };
      node.start(start);
      tick();
    }catch{
      if(id===generation){stop();bridge.pocketFinished(message.sequence,false);}
    }
  });
  window.addEventListener('pagehide',()=>{stop();context?.close();},{once:true});
};
