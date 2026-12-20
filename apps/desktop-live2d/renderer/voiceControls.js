(()=>{
  const bridge=window.desktopLive2dBridge;
  const trigger=document.getElementById('pocket-toggle');
  const preview=document.getElementById('pocket-preview');
  const toggle=document.getElementById('pocket-enable');
  const hint=document.getElementById('pocket-info');
  function render({ready,enabled,phase}){
    const busy=phase==='playing'||phase==='synthesizing';
    trigger.textContent=busy?'停止':enabled?'日语':'语音';
    trigger.dataset.busy=String(busy);
    trigger.title=phase==='playing'?'停止朗读':busy?'取消合成':'本地语音 · Pocket TTS JP';
    preview.disabled=toggle.disabled=!ready;
    toggle.checked=enabled;
    hint.textContent=!ready?'未安装本地日语音色包，请查看 README。':phase==='failed'?'合成或播放失败，请检查本地依赖。':
      busy?phase==='playing'?'正在朗读…':'正在合成…':'仅在本机合成，朗读日语，保留中文字幕。';
  }
  const command=action=>bridge.pocket(action).then(render).catch(()=>{hint.textContent='本地语音操作失败';});
  trigger.onclick=()=>trigger.dataset.busy==='true'?command('stop'):document.getElementById('pocket-options').togglePopover();
  toggle.onchange=()=>command('toggle');
  preview.onclick=()=>command('preview');
  bridge.onPocketStatus(render);
  command('status');
})();
