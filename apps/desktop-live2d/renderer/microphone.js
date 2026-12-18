(function expose(root) {
  function matchesShortcut(event, shortcut) {
    const [modifier, code] = (shortcut || '').split('+');
    return event.code === code && !event.metaKey && event.altKey === (modifier === 'Alt') &&
      event.ctrlKey === (modifier === 'Control') && event.shiftKey === (modifier === 'Shift');
  }

  function encodeWav(samples, rate) {
    const bytes = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(bytes);
    const tag = (offset, value) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
    tag(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true);
    tag(8, 'WAVEfmt '); view.setUint32(16,16,true);
    view.setUint16(20,1,true); view.setUint16(22,1,true);
    view.setUint32(24,rate,true); view.setUint32(28,rate*2,true);
    view.setUint16(32,2,true); view.setUint16(34,16,true);
    tag(36,'data'); view.setUint32(40,samples.length*2,true);
    samples.forEach((value, i) => view.setInt16(44+i*2, Math.round(Math.max(-1,Math.min(1,value))*32767),true));
    return new Uint8Array(bytes);
  }

  function mount({ bridge, accept, canAutoSend, ready = () => true }) {
    const status = document.getElementById('mic-status');
    const meter = document.getElementById('mic-meter');
    const selector = document.getElementById('mic-device');
    const toggle = document.getElementById('mic-toggle');
    const cancelButton = document.getElementById('mic-cancel');
    let job;
    let settings;
    let held;
    let deviceChosen = false;
    const media = navigator.mediaDevices;
    if (!media || !bridge?.asr) { toggle.disabled = true; status.textContent = '麦克风不可用'; return; }
    function release(current) {
      clearTimeout(current.timer);
      current.stream?.getTracks().forEach(track => track.stop());
      if (current.processor) { current.processor.onaudioprocess = null; current.processor.disconnect(); }
      current.source?.disconnect();
      if (current.context && current.context.state !== 'closed') void current.context.close().catch(() => {});
      meter.value = 0;
    }
    function reset() { toggle.textContent = '录音'; cancelButton.disabled = true; toggle.disabled = false; }
    function cancel(message = '已取消') {
      held = null;
      if (!job) return;
      const old = job;
      job = null;
      release(old);
      void bridge.asr('cancel').catch(() => {});
      status.textContent = message;
      reset();
    }
    async function refreshDevices() {
      const previous = deviceChosen ? selector.value : selector.value || settings?.config.deviceId || '';
      const devices = (await media.enumerateDevices()).filter(item => item.kind === 'audioinput' && item.deviceId && item.deviceId !== 'default');
      selector.replaceChildren(new Option('系统默认',''), ...devices.map((item, index) =>
        new Option(item.label || '麦克风 ' + (index + 1), item.deviceId)));
      if (previous && !devices.some(item => item.deviceId === previous)) selector.add(new Option('已保存设备（未发现）', previous));
      selector.value = previous;
    }
    selector.onchange = () => { deviceChosen = true; cancel('已切换麦克风'); };
    media.addEventListener('devicechange', () => {
      if (job) cancel('音频设备发生变化，录音已取消');
      void refreshDevices().catch(() => {});
    });
    async function start() {
      if (job || !ready()) return;
      const current = { length:0, peak:0, phase:'permission' };
      job = current;
      toggle.disabled = true;
      cancelButton.disabled = false;
      status.textContent = '正在申请麦克风权限…';
      try {
        const result = await bridge.asr('status');
        if (job !== current) return;
        if (!result?.data?.config?.enabled) { cancel('请先在 Config v2 启用 ASR'); return; }
        settings = result.data;
        const cloud = ['openai','aliyun'].includes(settings.config.backend);
        // Selecting and enabling a cloud backend in Config v2 is the opt-in.
        if (cloud) status.textContent = '正在申请权限 · 音频将发送给所选云端服务';
        if (job !== current) return;
        if (!(await bridge.asr('listen'))?.ok) { cancel('麦克风暂不可用'); return; }
        if (job !== current) { await bridge.asr('cancel'); return; }
        const device = selector.value || (!deviceChosen && settings.config.deviceId);
        const stream = await media.getUserMedia({ audio:{ ...(device ? { deviceId:{ exact:device } } : {}),
          echoCancellation:true, noiseSuppression:true, channelCount:1 }, video:false });
        if (job !== current) { stream.getTracks().forEach(track => track.stop()); return; }
        current.stream = stream;
        stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => {
          if (job === current && current.phase !== 'transcribing') cancel('麦克风已断开');
        }));
        const context = new AudioContext();
        current.context = context;
        current.samples = new Float32Array(Math.min(context.sampleRate * 30, Math.floor((8*1024*1024-44)/2)));
        const source = context.createMediaStreamSource(stream);
        current.source = source;
        const processor = context.createScriptProcessor(2048,1,1);
        current.processor = processor;
        const silent = context.createGain();
        silent.gain.value = 0;
        source.connect(processor); processor.connect(silent); silent.connect(context.destination);
        await context.resume();
        if (job !== current) return;
        current.phase = 'recording';
        current.timer = setTimeout(() => void stop(),30000);
        toggle.textContent = '停止'; toggle.disabled = false;
        status.textContent = cloud ? '正在录音 · 云端转写' : '正在录音 · 本地转写';
        processor.onaudioprocess = event => {
          if (job !== current || current.phase !== 'recording') return;
          const samples = event.inputBuffer.getChannelData(0);
          const copied = samples.subarray(0, current.samples.length-current.length);
          let peak = 0;
          for (const value of copied) peak = Math.max(peak,Math.abs(value));
          current.peak = Math.max(current.peak,peak);
          meter.value = peak;
          current.samples.set(copied,current.length);
          current.length += copied.length;
          if (current.length === current.samples.length) void stop();
        };
        void refreshDevices().catch(() => {});
      } catch {
        if (job === current) cancel('麦克风不可用或权限被拒绝');
      }
    }
    async function stop() {
      const current = job;
      if (!current || current.phase === 'transcribing') return;
      if (current.phase !== 'recording') { cancel(); return; }
      const auto = settings.config.autoSend;
      const revision = settings.revision;
      current.phase = 'transcribing';
      release(current);
      if (!current.length || current.peak < 0.002) { cancel('未检测到声音'); return; }
      status.textContent = '正在转写…'; toggle.disabled = true;
      try {
        const audio = encodeWav(current.samples.subarray(0,current.length),current.context.sampleRate);
        current.samples = null;
        const result = await bridge.asr('transcribe', { audio, revision });
        if (job !== current) return;
        const text = result?.data?.text;
        if (!result?.ok) status.textContent = result?.error === 'asr_config_changed' ? '配置已改变，请重新录音' : '转写失败';
        else if (!text) status.textContent = '未检测到语音';
        else { accept(text, auto === true && canAutoSend()); status.textContent = '转写完成'; }
      } catch { if (job === current) status.textContent = '转写失败'; }
      finally { if (job === current) { job = null; void bridge.asr('cancel').catch(() => {}); reset(); } }
    }
    toggle.onclick = () => job ? void stop() : void start();
    cancelButton.onclick = () => cancel();
    document.addEventListener('keydown', event => {
      if (event.code === 'Escape' && job) { cancel(); return; }
      if (event.defaultPrevented || event.repeat || event.isComposing || job || !settings?.config.enabled ||
          !matchesShortcut(event, settings.config.shortcut) ||
          ((event.ctrlKey || event.shiftKey) && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName))) return;
      event.preventDefault();
      held = event.code;
      void start();
    });
    document.addEventListener('keyup', event => { if (event.code === held) { held = null; void stop(); } });
    window.addEventListener('blur', () => { if (job) cancel(); });
    window.addEventListener('pagehide', () => cancel());
    bridge.onAsrInterrupt?.(() => cancel('窗口失焦或会话已切换，录音已取消'));
    function loadSettings() {
      if (!job) void bridge.asr('status').then(result => {
        if (job) return;
        settings = result?.data;
        return refreshDevices();
      }).catch(() => {});
    }
    window.addEventListener('focus', loadSettings);
    loadSettings();
  }
  const api = { mount, encodeWav, matchesShortcut };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.YachiyoMicrophone = api;
})(globalThis);
