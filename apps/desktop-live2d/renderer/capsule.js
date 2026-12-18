(() => {
  const bridge = window.desktopLive2dBridge;
  const progress = document.getElementById('codex-progress');
  const quota = document.getElementById('codex-quota');
  const launch = document.getElementById('launch-chatgpt');
  const text = progress.querySelector('b');
  // The model's layout box can include a large transparent border. Sample only
  // the avatar canvas after load/resize, never the desktop or every frame.
  window.placeCodexCapsule = app => {
    const bar = document.getElementById('codex-capsule');
    let resizeTimer;
    function place() {
      const canvas = app.canvas || app.view;
      const rect = canvas.getBoundingClientRect();
      const probe = document.createElement('canvas');
      probe.width = 96;
      probe.height = 160;
      const ctx = probe.getContext('2d');
      let pixels;
      try {
        ctx.drawImage(canvas,0,0,96,160);
        pixels = ctx.getImageData(0,0,96,160).data;
      } catch { return; }
      let bottom = -1, count = 0, sum = 0;
      for (let y=159;y>=0 && (bottom<0 || y>=bottom-8);y--) {
        for(let x=0;x<96;x++) {
          if (pixels[(y*96+x)*4+3] < 88) continue;
          if (bottom<0) bottom=y;
          count++;
          sum+=x+.5;
        }
      }
      if (!count) return;
      const center = rect.left+rect.width*sum/(96*count);
      const half = bar.offsetWidth/2+4;
      bar.style.left = Math.round(Math.max(half,Math.min(innerWidth-half,center)))+'px';
      const foot = rect.top+rect.height*(bottom+1)/160;
      bar.style.bottom = Math.round(Math.max(5,innerHeight-foot-bar.offsetHeight-8))+'px';
    }
    const schedule = () => {
      clearTimeout(resizeTimer);
      resizeTimer=setTimeout(()=>app.renderer.once('postrender',place),180);
    };
    window.addEventListener('resize',schedule);
    schedule();
  };
  let label = '待命', timer;
  function notice(message) {
    clearTimeout(timer);
    text.textContent = message;
    timer = setTimeout(() => { timer = null; text.textContent = label; }, 4000);
  }
  bridge.onCapsule(data => {
    if (data.label) {
      label = data.label;
      progress.title = 'Codex · '+label+' · 查看用量';
      if (!timer) text.textContent = label;
    }
    if (!Object.hasOwn(data, 'quota')) return;
    const q = data.quota;
    const percent = q ? Math.floor(q.percent) : null;
    const windowName = q?.minutes === 300 ? '5 小时' : q?.minutes === 10080 ? '每周' : q?.minutes ? q.minutes+' 分钟' : '当前窗口';
    const stale = Boolean(q?.stale || Date.parse(q?.resetsAt) <= Date.now());
    quota.classList.toggle('stale',stale);
    quota.title = q ? (stale ? '上次记录 · ' : '')+windowName+'剩余 '+q.percent+'%' : '暂无可用额度信息，点击查看详情';
    quota.setAttribute('aria-label',quota.title);
    quota.querySelector('b').textContent = q ? (percent===0 && q.percent>0 ? '<1' : percent)+'%' : '—';
    document.getElementById('quota-arc').setAttribute('stroke-dasharray',(q?.percent ?? 0)+' 100');
  });
  progress.onclick = quota.onclick = async () => {
    if (!await bridge.openRolePanel().catch(()=>false)) notice('面板未打开');
  };
  launch.onclick = async () => {
    if (launch.disabled) return;
    launch.disabled = true;
    try {
      if (!await bridge.launchChatGPT().catch(()=>false)) notice('未能打开 ChatGPT');
    } finally { launch.disabled = false; }
  };
})();
