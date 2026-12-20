(() => {
  const root = document.getElementById('cv2-settings');
  const providersUrl = '/api/config/providers';
  const activityUrl = '/api/config/desktop-live2d/activity';
  const sources = { open_yachiyo: 'Yachiyo Luna', codex: 'Codex', claude_code: 'Claude Code', gemini_cli: 'Gemini CLI' };
  const states = { idle:'待机', thinking:'思考', generating:'生成', tool_running:'工具运行', awaiting_approval:'等待授权',
    completed:'完成', cancelled:'取消', error:'错误', rate_limited:'限流', unknown:'未知', disconnected:'断开', listening:'录音中', transcribing:'转写中' };
  const capabilities = { vision:'图片输入', tool_calling:'工具调用', streaming:'流式输出', reasoning:'推理' };
  const protocols = { chat_completions:'OpenAI 聊天接口', responses:'OpenAI 响应接口', anthropic_messages:'Anthropic 消息接口', gemini:'Gemini 原生接口' };
  let current;
  function build(tag, parent, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  }
  function field(parent, label, value, options, type = 'text') {
    const wrapper = build('label', parent, label);
    const input = build(options ? 'select' : 'input', wrapper);
    if (options) choices(input, options, value);
    else {
      input.type = type;
      input.autocomplete = type === 'password' ? 'new-password' : 'off';
      if (type === 'checkbox') {
        input.checked = value === true;
        if (label !== '选择') input.setAttribute('role','switch');
      }
      else input.value = value ?? '';
    }
    return input;
  }
  function choices(select, items, value) {
    select.replaceChildren(...items.map(([key, label]) => new Option(label, key)));
    select.value = value ?? '';
  }
  const entries = Object.entries;
  const fallback = (list, label) => [['', label], ...entries(list)];
  function button(parent, label, click) {
    const node = build('button', parent, label);
    node.type = 'button';
    node.className = 'btn';
    node.onclick = click;
    return node;
  }
  function grid(parent) {
    const node = build('div', parent);
    node.className = 'cv2-form-grid';
    return node;
  }
  function send(method, body) {
    return { method, headers: { 'Content-Type':'application/json' }, body: JSON.stringify(body) };
  }
  function feedback(context, error) {
    const messages = {
      secure_storage_unavailable: '系统安全存储不可用。请使用支持加密的桌面 Gateway，或配置环境变量。',
      secure_storage_encrypt_failed: '密钥加密失败，配置未保存。',
      secure_storage_verification_failed: '安全存储校验失败，配置未保存。',
      secure_storage_decrypt_failed: '现有密钥无法解密。',
      invalid_base_url: 'Base URL 无效，请使用 HTTPS 地址。',
      base_url_not_authorized: '请先将自定义端点的来源加入 Gateway 的 YACHIYO_PROVIDER_ALLOWED_ORIGINS。',
      credential_endpoint_mismatch: '端点已更改，请为新端点重新提供密钥。',
      provider_config_changed: '配置已被修改，请重新加载后再保存。',
      unsafe_memory: '这段内容含有可能敏感的信息，已拒绝保存。',
      memory_conflict: '发现同主题的有效记忆。请保存为候选并确认替换。',
      memory_changed: '记忆已更新，请刷新后再试。',
      invalid_behavior_config: '请检查行为配置、时间范围和资源名称。',
      behavior_config_changed: '配置已改变，请重新加载。',
      desktop_unavailable: '请先打开本机桌宠。',
      activity_config_changed: '联动配置已被修改，请重新加载。',
      activity_asset_unavailable: '所选模型资源已不可用，请重新加载。',
      local_config_required: '请通过本机 Gateway 打开设置。',
      local_activity_config_required: '请通过本机 Gateway 编辑联动配置。',
      invalid_asr_config: '请选择有效的后端、语言和设备，并填写本地绝对路径。',
      asr_disabled: '请先启用并保存 ASR。', backend_unavailable: '未找到识别程序。', model_missing: '模型文件不完整。',
      audio_too_large: 'WAV 文件必须小于或等于 8 MiB。', audio_too_long: 'WAV 时长不得超过 30 秒。',
      unsupported_audio: '仅支持单声道或双声道 PCM16 / Float32 WAV。', empty_audio: '音频为空或为静音。',
      asr_config_changed: 'ASR 配置已变化，请重新加载。', asr_key_missing: '请配置云端 API Key。', asr_auth_failed: '云端 ASR 认证失败。',
      asr_timeout: '识别超时。', asr_busy: '已有识别任务运行中。', backend_failed: '所选后端未能完成识别。'
    };
    if (current === context) context.status(messages[error.message] || '操作失败，请检查配置后重试。', true);
  }
  async function providerForm(context) {
    const [{ data: config }, { data: presets }] = await Promise.all([
      context.request(providersUrl + '/config'), context.request(providersUrl + '/presets')
    ]);
    if (current !== context) return;
    const introduction=build('section',root);introduction.className='cv2-card cv2-card-intro';
    const bar = grid(introduction);
    const summary = build('span',bar);
    summary.className = 'current';
    const names = Object.keys(config.providers).filter(name => config.providers[name].type !== 'tts_dashscope' && config.providers[name].auth_mode !== 'chatgpt_plan');
    const selected = field(bar, '编辑连接', names.includes(config.active_provider) ? config.active_provider : names[0], names.map(name => [name, name]));
    selected.dataset.transient = '';
    selected.setAttribute('aria-label','编辑连接');
    selected.parentElement.firstChild.remove();
    const use = button(bar,'设为当前连接', () => {
      draft.active_provider = selected.value;
      updateSelection();
      use.dispatchEvent(new Event('input', { bubbles:true }));
    });
    function updateSelection() {
      const name = draft.active_provider;
      const label = config.providers[name]?.auth_mode === 'chatgpt_plan' ? 'ChatGPT 套餐' : name;
      summary.textContent = (config.active_provider === name ? '当前使用 · ' : '保存后使用 · ') + (label || '未选择');
      use.disabled = !selected.value || selected.value === name;
      use.hidden = use.disabled;
      selected.parentElement.hidden = !selected.length || (selected.length === 1 && selected.value === name);
    }
    const editor = build('section', root);
    editor.className='cv2-card';
    let collect = () => {};
    const draft = structuredClone(config);
    function render(name) {
      editor.hidden = false;
      updateSelection();
      editor.replaceChildren();
      const row = draft.providers[name];
      const fields = grid(editor);
      fields.classList.add('provider-fields');
      const advanced=build('details',editor);
      build('summary',advanced,'高级连接参数');
      const advancedFields=grid(advanced);
      const preset = field(fields, '厂商预设', row.preset, [['', '自定义'], ...presets.map(item => [item.preset, item.preset])]);
      const region = field(fields, '地区', '', []);
      const protocol = field(advancedFields, '接口协议', row.protocol, fallback(protocols, '默认'));
      const base = field(advancedFields, '服务地址', row.base_url);
      if (!row.preset && !config.providers[name]) advanced.open = true;
      const model = field(fields, '模型', row.model);
      model.placeholder = '输入模型名称或加载目录';
      const env = field(advancedFields, '密钥环境变量', row.api_key_env);
      const key = field(fields, '接口密钥', row.api_key, null, 'password');
      key.placeholder = row.has_api_key ? '已配置，留空保留' : '留空使用环境变量';
      const efforts={none:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高'};
      const effortOptions=fallback(efforts,'自动');
      if(row.reasoning_effort&&!Object.hasOwn(efforts,row.reasoning_effort))effortOptions.push([row.reasoning_effort,row.reasoning_effort]);
      const effort=field(advancedFields,'推理强度',row.reasoning_effort,effortOptions);
      const cap = {};
      const capGrid = grid(advanced);
      for (const [id, label] of entries(capabilities)) cap[id] = field(capGrid, label, '', [['', '默认'], ['true', '启用'], ['false', '关闭']]);
      let capModel = model.value.trim();
      function readCaps() {
        const entry = Object.fromEntries(entries(cap).filter(([, input]) => input.value).map(([id, input]) => [id, input.value === 'true']));
        if (capModel && !['__proto__', 'prototype', 'constructor'].includes(capModel)) {
          if (Object.keys(entry).length) (row.model_capabilities ??= {})[capModel] = entry;
          else if (row.model_capabilities) delete row.model_capabilities[capModel];
        }
      }
      function showCaps() {
        capModel = model.value.trim();
        for (const [id, input] of entries(cap)) input.value = String(row.model_capabilities?.[capModel]?.[id] ?? '');
      }
      model.addEventListener('change', () => { readCaps(); showCaps(); });
      showCaps();
      function showPreset(value) {
        const item = presets.find(candidate => candidate.preset === preset.value);
        choices(region, fallback(item?.endpoints || {}, '默认'), value);
        region.disabled = !item;
        region.parentElement.hidden = !item;
        base.placeholder = item?.endpoints[region.value || item.default_region] ?? '';
        env.placeholder = item?.api_key_env ?? '';
      }
      showPreset(row.region);
      preset.onchange = () => showPreset('');
      region.onchange = () => showPreset(region.value);
      collect = () => {
        readCaps();
        for (const [prop, input] of entries({ preset, region, protocol, base_url:base, model, api_key_env:env, api_key:key, reasoning_effort:effort })) {
          if (input.value.trim()) row[prop] = input.value.trim();
          else delete row[prop];
        }
      };
      const storage = { encrypted:'密钥已加密保存。', legacy:'旧版明文密钥待迁移，保存时尝试加密。',
        environment:'从环境变量读取密钥。', missing:'当前未检测到密钥。' };
      const info = build('p', editor, storage[row.credential_storage] || (row.has_api_key ? '密钥已配置。' : storage.missing));
      const catalog = field(fields, '可选模型', '', []);
      catalog.parentElement.classList.add('model-list');
      catalog.parentElement.hidden = true;
      catalog.onchange = () => {
        if (!catalog.value) return;
        model.value = catalog.value;
        model.dispatchEvent(new Event('change'));
        catalog.parentElement.hidden = true;
        model.focus();
      };
      const actions = build('div',editor);
      actions.className = 'provider-actions';
      actions.append(info);
      async function probe(run) {
        if (actions.inert) return;
        actions.inert = true;
        try {
          info.textContent = '正在查询已保存的配置…';
          await run();
        } catch (error) { feedback(context, error); info.textContent = '查询失败。'; }
        finally { actions.inert = false; }
      }
      button(actions, '加载模型目录', () => probe(async () => {
        const { data } = await context.request(providersUrl + '/models?' + new URLSearchParams({ provider:name }));
        choices(catalog, [['','选择模型'], ...data.models.map(item=>[item.id,item.id])], '');
        catalog.parentElement.hidden = !data.models.length;
        if (data.models.length) catalog.focus();
        info.textContent = data.models.length ? '已加载目录，选择后仍可手动修改。' : '暂无目录，请手动输入模型。';
      })).disabled = !Object.hasOwn(config.providers, name);
      button(actions, '测试已保存连接', () => probe(async () => {
        const { data } = await context.request(providersUrl + '/test', send('POST', { provider:name }));
        const outcomes = { catalog_reachable:'目录可达', authentication_failed:'认证失败', forbidden:'访问被拒绝', rate_limited:'触发限流',
          insufficient_balance:'余额不足', timeout:'请求超时', network_error:'网络错误', missing_key:'未配置密钥',
          secure_storage_key_unavailable:'密钥不可解密', catalog_unavailable:'目录不可用' };
        info.textContent = [outcomes[data.status] || '连接未验证', data.model === 'not_listed' ? '目录未列出该模型' : '', '推理未验证'].filter(Boolean).join(' · ');
      })).disabled = !Object.hasOwn(config.providers, name);
    }
    const add = build('div',introduction);
    add.hidden = true;
    const openAdd = button(bar,'＋ 新增连接',()=>{
      add.hidden = !add.hidden;
      openAdd.textContent = add.hidden ? '＋ 新增连接' : '取消新增';
      if (!add.hidden) newName.focus();
    });
    const creation = grid(add);
    const newName = field(creation, '连接名称', '');
    newName.dataset.transient = '';
    button(creation, '添加连接', () => {
      const name = newName.value.trim();
      if (!/^[\w.-]{1,80}$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name) || Object.hasOwn(draft.providers, name)) {
        context.status('请使用未占用的英文名称，可包含数字、点、短横线和下划线。', true); return;
      }
      collect();
      draft.providers[name] = { type:'openai_compatible' };
      selected.add(new Option(name, name));
      selected.value = name;
      newName.value = '';
      add.hidden = true;
      openAdd.textContent = '＋ 新增连接';
      if (!draft.active_provider) draft.active_provider = name;
      add.dispatchEvent(new Event('input', { bubbles:true }));
      render(name);
    });
    updateSelection();
    editor.hidden = !selected.value;
    selected.onchange = () => { collect(); render(selected.value); };
    if (Object.hasOwn(draft.providers, selected.value)) render(selected.value);
    context.save = async () => {
      collect();
      if (!draft.active_provider) throw new Error('invalid_provider_config');
      const { data: latest } = await context.request(providersUrl + '/config');
      if (JSON.stringify(latest) !== JSON.stringify(config)) throw new Error('provider_config_changed');
      const payload = structuredClone(draft);
      for (const row of Object.values(payload.providers)) { delete row.has_api_key; delete row.credential_storage; }
      await context.request(providersUrl + '/config', send('PUT', { config:payload }));
    };
  }

  async function planForm(context) {
    const base='/api/config/chatgpt-plan';
    const labels={connected:'已授权使用套餐',disconnected:'尚未登录',authorizing:'等待浏览器授权',
      permission_required:'需要允许使用套餐',unavailable:'桌面安全存储不可用',reauthorize:'需要重新登录'};
    const errors={chatgpt_authorization_declined:'你取消了登录或授权。',chatgpt_authorization_expired:'登录链接已过期。',
      chatgpt_network_denied:'登录服务拒绝了网络请求（403），请检查系统网络设置后重新授权。',
      chatgpt_access_denied:'OpenAI 拒绝了授权请求（403），请检查账号和工作区权限。',
      chatgpt_region_unavailable:'OpenAI 提示当前地区不支持此服务。',
      chatgpt_proxy_error:'无法使用系统代理。请检查网络设置，当前支持 HTTP 和 HTTPS 代理。',
      chatgpt_metadata_invalid:'未能验证登录服务的配置，请稍后重试。',
      chatgpt_identity_invalid:'登录身份验证失败，请检查系统时间或重新授权。',
      chatgpt_token_invalid:'未收到完整的登录凭据，请重新授权。',
      chatgpt_storage_failed:'无法保存或读取加密登录信息，请检查桌面应用的安全存储。',
      chatgpt_reauthorize:'授权已失效。请重新登录。',
      chatgpt_storage_unavailable:'请使用支持系统加密的桌面客户端。',chatgpt_network_error:'无法连接 OpenAI，请检查网络。',
      chatgpt_account_mismatch:'登录账号与保存的账号不一致。',chatgpt_plan_unavailable:'当前账号没有套餐调用授权。',
      chatgpt_activation_failed:'已登录，未能自动切换。请确认模型目录及当前配置后手动启用套餐。',
      chatgpt_rate_limited:'请求过于频繁，请稍后再试。'};
    const card=build('section',root); card.className='cv2-card cv2-plan-card';
    build('h2',card,'ChatGPT 套餐');
    build('p',card,'授权后默认使用 ChatGPT 套餐。优先沿用上次的套餐模型，否则选择账号可用列表中的第一项。发送消息会消耗套餐额度。');
    const account=build('p',card);account.className='cv2-plan-status';account.setAttribute('role','status');
    const actions=build('div',card);actions.className='cv2-option-actions';
    const result=build('p',card);result.setAttribute('aria-live','polite');
    if(!context.onPlanReady) addUsageLinks(card);
    function addUsageLinks(card) {
      const usage=build('a',card,'到 ChatGPT 查看和管理套餐额度');
      usage.href='https://chatgpt.com/settings/usage';usage.target='_blank';usage.rel='noreferrer noopener';
      const codex=build('a',card,'查看本机 Codex 账户额度');codex.href='/usage.html#quota';
      const other=build('section',root); other.className='cv2-card cv2-plan-card';
      build('h2',other,'其他服务');
      build('p',other,'DeepSeek 使用 API 账户余额。先在「模型连接」保存官方连接和密钥，再手动查询。');
      build('a',other,'查询 DeepSeek 余额').href='/usage.html#quota';
      build('p',other,'Claude 订阅额度请在官方页面查看，应用不会读取你的登录凭据。');
      const claude=build('a',other,'前往 Claude 查看用量');
      claude.href='https://claude.ai/settings/usage';claude.target='_blank';claude.rel='noopener noreferrer';
      build('p',card,'Codex 额度来自本机 Codex 账号。其登录账号可能与你在这里授权的账号不同。');
    }
    let refreshTimer, preparedLink, cancelling = false;
    function run(fn) {
      return async(event)=>{
        const button=event?.currentTarget;
        if(button)button.disabled=true;
        try {await fn();}
        catch(error){if(current===context)result.textContent=errors[error.message]||'操作失败，请稍后重试。';}
        finally{if(button)button.disabled=false;}
      };
    }
    context.controller.signal.addEventListener('abort',()=>clearTimeout(refreshTimer),{once:true});
    async function render() {
      const {data}=await context.request(base+'/status');
      if(current!==context || cancelling)return;
      clearTimeout(refreshTimer);
      account.textContent=[labels[data.status]||'状态未知',data.account,data.active?'正在使用'+(data.model?' · '+data.model:''):''].filter(Boolean).join(' · ');
      if (data.status==='authorizing' && actions.dataset.waiting) {
        if (!data.launchAvailable) actions.querySelector('a')?.remove();
        refreshTimer=setTimeout(run(render),2000);
        return;
      }
      delete actions.dataset.waiting;
      actions.replaceChildren();
      if(data.error)result.textContent=errors[data.error]||'上次操作未完成。';
      if(data.status==='authorizing') {
        actions.dataset.waiting='true';
        if(preparedLink && data.launchAvailable){
          const link=build('a',actions,'浏览器未打开？再次打开');link.className='btn';
          link.href=preparedLink;link.target='_blank';link.rel='noreferrer noopener';
        }
        button(actions,'取消授权',run(async()=>{
          cancelling=true;
          clearTimeout(refreshTimer);
          try { await context.request(base+'/cancel',send('POST',{})); preparedLink=null; result.textContent='已取消授权。'; }
          finally { cancelling=false; await render(); }
        }));
        refreshTimer=setTimeout(run(()=>render()) ,2000);
        return;
      }
      if (preparedLink && !data.error) result.textContent='';
      preparedLink=null;
      if(data.status!=='unavailable') {
        const activate=field(actions,'授权后启用套餐调用',true,null,'checkbox');
        button(actions,data.registered?'重新授权':'使用 ChatGPT 继续',run(async()=>{
          result.textContent='正在打开授权页面…';
          const {data}=await context.request(base+'/start',send('POST',{activate:activate.checked}));
          if(current!==context)return;
          if(!/^\/api\/config\/chatgpt-plan\/authorize\/[A-Za-z0-9_-]{43}$/.test(data.launchPath))throw new Error('invalid_launch_path');
          preparedLink=data.launchPath;
          window.open(preparedLink,'_blank','noopener,noreferrer');
          result.textContent='请在浏览器中完成授权，完成后会自动更新。';
          await render();
        })).classList.add('btn-primary');
      }
      if(data.account||['connected','permission_required','reauthorize'].includes(data.status)) {
        button(actions,'退出 ChatGPT',run(async()=>{
          const {data: signedOut}=await context.request(base+'/signout',send('POST',{}));
          result.textContent=signedOut.revoked?'已退出。可在「模型连接」中选择 API 连接。':
            '本机已退出。远程撤销未确认，可在 ChatGPT 设置中断开连接。';
          await render();
        }));
      }
      if(data.status==='connected') {
        if(data.active && context.onPlanReady)button(actions,'使用当前套餐并下一步',context.onPlanReady).classList.add('btn-primary');
        const catalog=await context.request(base+'/models').catch(error=>{
          if(current===context) result.textContent=errors[error.message]||'未能加载当前账号的模型目录。';
          return null;
        });
        if(!catalog)return;
        if(current!==context)return;
        const models=catalog.data.map(row=>[row.id,row.label]);
        const select=field(actions,'套餐模型',models.find(row=>row[0]===data.model)?.[0]??models[0]?.[0],models);
        if(!models.length){result.textContent='该账号暂未返回可用模型，未更改当前连接。';return;}
        button(actions,data.active?'应用所选模型':'启用套餐调用',run(async()=>{
          await context.request(base+'/activate',send('POST',{model:select.value}));
          result.textContent='已设为当前模型连接。';await render();
        })).disabled=!models.length;
      }
    }
    await render();
  }

  async function activityForm(context) {
    const { data } = await context.request(activityUrl);
    if (current !== context) return;
    const config = data.activity;
    const controls = grid(root);
    const enabled = field(controls, '启用状态联动', config.enabled, null, 'checkbox');
    const muted = field(controls, '静音（关闭气泡）', config.muted, null, 'checkbox');
    const dnd = field(controls, '勿扰', config.doNotDisturb, null, 'checkbox');
    const cooldown = field(controls, '通知间隔（秒）', config.cooldownMs / 1000, null, 'number');
    cooldown.min = 2; cooldown.max = 300; cooldown.step = 'any';
    const sourceFields = entries(sources).map(([id, label]) => [id, field(controls, label, config.sources.includes(id), null, 'checkbox')]);
    const session = field(controls, '关注会话', '', []);
    const summary = build('p', root);
    build('p', root, '外部 Agent 当前仅显示最近活动，具体实时状态未知。外部来源须由 Gateway 启用。保存后重启桌宠生效。');
    function update(snapshot) {
      const selected = session.options.length ? session.value : config.sessionId;
      const rows = snapshot.sessions;
      const items = [...new Set(rows.map(row => row.sessionId))].map(id => [id, id]);
      if (selected && !items.some(([id]) => id === selected)) items.push([selected, selected + '（近期暂无活动）']);
      choices(session, [['', '自动选择'], ...items], selected);
      session.onchange = () => update(snapshot);
      const visible = rows.filter(row => !session.value || row.sessionId === session.value);
      const confidence = { confirmed:'已确认', inferred:'推断', unknown:'未知' };
      const availability = { connected:'已连接', recent_only:'仅最近活动', disabled:'未启用', disconnected:'断开', unknown:'未知' };
      summary.textContent = [...snapshot.sources.map(row => sources[row.source] + ' · ' + (availability[row.status] || '未知')),
        ...visible.slice(0, 8).map(row => [sources[row.source], row.sessionId, states[row.state], confidence[row.confidence]].join(' · '))].join(' / ');
    }
    update(data);
    const socketUrl = new URL('/ws?activity=1', location.href);
    socketUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(socketUrl);
    context.socket = socket;
    socket.onmessage = event => {
      try {
        const message = JSON.parse(event.data);
        if (current === context && message.params?.name === 'activity.snapshot') update(message.params.data);
      } catch { /* Ignore unrelated notifications. */ }
    };
    socket.onclose = () => { if (current === context) summary.textContent = '活动推送已断开。请重新加载。'; };
    const map = grid(root);
    const mappings = entries(states).map(([id, label]) => {
      const old = config.map[id];
      const options = (names, previous) => [['', '无'], ...names.map(name => [name, name]),
        ...(previous && !names.includes(previous) ? [[previous, previous + '（不可用，仅保留）']] : [])];
      const motion = field(map, label + '动作', old?.motion, options(data.motions, old?.motion));
      const expression = field(map, label + '表情', old?.expression, options(data.expressions, old?.expression));
      for (const [select, names] of [[motion, data.motions], [expression, data.expressions]]) {
        for (const option of select.options) if (option.value && !names.includes(option.value)) option.disabled = true;
      }
      return [id, old, motion, expression];
    });
    context.save = async () => {
      if (!cooldown.value || !cooldown.checkValidity()) throw new Error('invalid_activity_config');
      const map = Object.fromEntries(mappings.filter(([, old, motion, expression]) => old || motion.value || expression.value)
        .map(([id, , motion, expression]) => [id, { motion:motion.value || null, expression:expression.value || null }]));
      await context.request(activityUrl, send('PUT', { revision:data.revision, activity:{
        enabled:enabled.checked, muted:muted.checked, doNotDisturb:dnd.checked, cooldownMs:Number(cooldown.value) * 1000,
        sources:sourceFields.filter(([, input]) => input.checked).map(([id]) => id), sessionId:session.value || null, map
      } }));
    };
  }

  async function asrForm(context) {
    const endpoint = '/api/config/asr';
    const { data } = await context.request(endpoint);
    if (current !== context) return;
    const controls = grid(root);
    const { config } = data;
    const enabled = field(controls, '启用语音输入', config.enabled, null, 'checkbox');
    const backend = field(controls, '识别后端', config.backend, [['whisper','Whisper（whisper.cpp）'], ['funasr','FunASR（SenseVoice / sherpa-onnx）'], ['aliyun','Aliyun（现有 CLI）'], ['openai','OpenAI / 兼容端点']]);
    const model = field(controls, '模型文件绝对路径', config.modelPath);
    const language = field(controls, '识别语言', config.language, [['auto','自动'],['zh','中文'],['ja','日语'],['en','英语']]);
    const device = field(controls, '设备', config.device, [['cpu','CPU'],['gpu','GPU（需要兼容构建）']]);
    const base = field(controls, '云端 Base URL', config.baseUrl);
    const cloudModel = field(controls, '云端模型（OpenAI）', config.model);
    const timeout = field(controls, '云端请求超时（秒）', config.cloudTimeoutMs / 1000, null, 'number');
    timeout.min = 1; timeout.max = 45; timeout.step = 'any';
    const key = field(controls, '新云端 API Key', '', null, 'password');
    const mic = field(controls, '麦克风设备', config.deviceId, [['', '系统默认'],
      ...(config.deviceId ? [[config.deviceId, '已保存设备']] : [])]);
    const shortcut = field(controls, '按键说话（仅聊天窗口）', config.shortcut,
      [['', '关闭'], ['Alt+KeyV', 'Alt+V'], ['Alt+KeyM', 'Alt+M'], ['Control+KeyV', 'Ctrl+V'], ['Shift+KeyV', 'Shift+V']]);
    if (config.shortcut && !shortcut.value) shortcut.add(new Option(config.shortcut, config.shortcut, true, true));
    const autoSend = field(controls, '识别后自动发送', config.autoSend, null, 'checkbox');
    const info = build('p', root);
    info.setAttribute('role', 'status');
    const describe = status => info.textContent = (status.installed ? '已找到后端' : '未找到后端') + ' · ' +
      (status.modelAvailable == null ? '服务尚未验证' : status.modelAvailable ? '模型文件齐全' : '模型缺失') +
      (status.config.backend === 'openai' ? ' · 密钥：' + ({ encrypted:'已加密', environment:'环境变量', missing:'未配置' })[status.credentialStorage] : '');
    describe(data);
    function showBackend() {
      for (const input of [base, cloudModel, key]) input.disabled = backend.value !== 'openai';
      timeout.disabled = !['openai','aliyun'].includes(backend.value);
      model.disabled = device.disabled = !timeout.disabled;
      for (const input of [model, device, base, cloudModel, key, timeout]) input.parentElement.hidden = input.disabled;
      if (key.disabled) key.value = '';
    }
    backend.onchange = showBackend;
    showBackend();
    build('p', root, 'Whisper 使用 GGML 模型。FunASR 使用 SenseVoice ONNX 模型，同目录需有 tokens.txt。请先保存，再选择最长 30 秒的 WAV 测试。');
    build('p', root, '选择云端后端后，执行识别会将音频发送给所选服务商。桌面聊天可单独选择 Electron 的麦克风设备。');
    const draft = () => ({ enabled:enabled.checked, backend:backend.value, modelPath:model.value.trim(), language:language.value, device:device.value,
      baseUrl:base.value.trim(), model:cloudModel.value.trim(), deviceId:mic.value, shortcut:shortcut.value, autoSend:autoSend.checked, cloudTimeoutMs:Math.round(Number(timeout.value) * 1000) });
    button(controls, '检测麦克风（浏览器）', async () => {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio:true });
        if (current !== context) return;
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter(item => item.kind === 'audioinput' && item.deviceId && item.deviceId !== 'default');
        const selected = mic.value;
        choices(mic, [['', '系统默认'], ...devices.map((item, i) => [item.deviceId, item.label || '麦克风 ' + (i + 1)]),
          ...(selected && !devices.some(item => item.deviceId === selected) ? [[selected, '已保存设备']] : [])], selected);
        info.textContent = '麦克风可用。';
      } catch { context.status('麦克风不可用或权限被拒绝。', true); }
      finally { stream?.getTracks().forEach(track => track.stop()); }
    });
    const actions = grid(root);
    button(actions, '检查后端与模型', async () => {
      try { describe((await context.request(endpoint + '/status', send('POST', { config:draft() }))).data); }
      catch (error) { feedback(context, error); }
    });
    const file = field(actions, 'WAV 测试文件', '', null, 'file');
    file.accept = '.wav,audio/wav';
    const transcript = build('p', root);
    transcript.setAttribute('role', 'status');
    let pending;
    const test = button(actions, '开始识别', async () => {
      const audio = file.files[0];
      if (!audio) { context.status('请先选择 WAV 文件。', true); return; }
      if (audio.size > 8 * 1024 * 1024) { feedback(context, new Error('audio_too_large')); return; }
      if (JSON.stringify(draft()) !== JSON.stringify(config) || !config.enabled) {
        context.status('请先启用并保存 ASR 配置。', true); return;
      }
      pending = new AbortController();
      test.disabled = true;
      cancel.disabled = false;
      transcript.textContent = '正在识别…';
      try {
        const { data: result } = await context.request(endpoint + '/test', { method:'POST',
          headers:{ 'Content-Type':'application/octet-stream', 'X-Yachiyo-ASR-Revision':data.revision }, body:audio, signal:pending.signal });
        transcript.textContent = result.text || '未检测到语音。';
      } catch (error) {
        transcript.textContent = pending.signal.aborted ? '已取消。' : '';
        if (!pending.signal.aborted) feedback(context, error);
      } finally { pending = null; test.disabled = false; cancel.disabled = true; }
    });
    const cancel = button(actions, '取消', () => pending?.abort());
    cancel.disabled = true;
    context.save = () => context.request(endpoint, send('PUT', { config:{ ...draft(), ...(key.value ? { apiKey:key.value } : {}) } }));
  }

  async function controlForm(context) {
    const url = '/api/config/desktop-live2d/model-control';
    const { data: { config, revision } } = await context.request(url);
    if (context !== current) return;
    const controls = grid(root);
    const labels = { enabled: '允许模型控制 VRM 3D 角色', motion: '允许动作', expression: '允许表情', autonomous: '允许模型根据对话自主调用' };
    const toggles = Object.entries(labels).map(([key, label]) => [key, field(controls, label, config[key], null, 'checkbox')]);
    const cooldown = field(controls, '同类动作冷却（毫秒）', config.cooldownMs, null, 'number');
    cooldown.min = '0';
    cooldown.max = '60000';
    build('p', root, '关闭自主调用后，可用 /live2d 加上要求，或直接说“给我打个招呼”“换个表情”。');
    context.save = () => context.request(url, send('PUT', { revision, config: {
      ...Object.fromEntries(toggles.map(([key, node]) => [key, node.checked])), cooldownMs: cooldown.valueAsNumber
    } }));
  }

  async function behaviorForm(context) {
    const url = '/api/config/desktop-live2d/behavior';
    const { data:{ config, revision } } = await context.request(url);
    if (current !== context) return;
    const controls = grid(root);
    const flags = { enabled:'启用自主行为', emotion:'启用情绪状态', llmMood:'允许模型建议情绪',
      motions:'允许自主动作', expressions:'允许自主表情', idle:'启用自主待机' };
    const timings = { motionCooldownMs:'动作冷却', expressionCooldownMs:'表情冷却',
      idleIntervalMs:'最短待机间隔', idleCooldownMs:'待机动作冷却' };
    const toggles = entries(flags).map(([key,label]) => [key,field(controls,label,config[key],null,'checkbox')]);
    const delays = entries(timings).map(([key,label]) => {
      const input = field(controls,label + '（毫秒）',config[key],null,'number');
      input.min = '1000'; input.max = '3600000';
      return [key,input];
    });
    const mapping = build('textarea',build('label',root,'按模型配置行为映射（JSON）'));
    mapping.rows = 8;
    mapping.value = JSON.stringify(config.models,null,2);
    const actions = build('div',root);
    const diagnostics = build('pre',root);
    diagnostics.style.whiteSpace = 'pre-wrap';
    const inspect = async (route, options) => {
      try {
        if (route) await context.request(url + '/' + route, options);
        const { data } = await context.request(url + '/status');
        if (current === context) diagnostics.textContent = JSON.stringify({
          loadedModel:data.catalog?.model, motions:data.catalog?.motions, expressions:data.catalog?.expressions,
          current:data.state, reasons:data.counts, recent:data.history?.slice(-12)
        },null,2);
      } catch (error) { if (current === context) diagnostics.textContent = '可在桌宠启动后刷新行为诊断。'; }
    };
    button(actions,'刷新行为诊断', () => inspect());
    button(actions,'重置行为状态', () => inspect('reset',send('POST',{})));
    button(actions,'清空行为历史', () => inspect('clear-history',send('POST',{})));
    context.save = () => {
      let models;
      try { models = JSON.parse(mapping.value); } catch { throw new Error('invalid_behavior_config'); }
      return context.request(url,send('PUT',{ revision, config:{
        ...Object.fromEntries(toggles.map(([key,input]) => [key,input.checked])),
        ...Object.fromEntries(delays.map(([key,input]) => [key,input.valueAsNumber])), models
      } }));
    };
    void inspect();
  }

  async function memoryForm(context) {
    const api = '/api/memory';
    const { data } = await context.request(api + '/status');
    if (current !== context) return;
    const { config } = data;
    const categoryNames = { preferences:'偏好',facts:'事实',projects:'项目',decisions:'决策',episodes:'事件',temporary:'临时' };
    const options = entries(categoryNames);
    if (data.cleanup_candidates) build('p',root,`可检查 ${data.cleanup_candidates} 条过期或低重要性的待审记忆。`);
    if (!data.encrypted) build('p',root,'系统加密不可用。请通过支持安全存储的 Electron Gateway 启用记忆。');
    const prefs = grid(root);
    const toggles = entries({ enabled:'启用记忆',extraction:'提取候选',retrieval:'检索',injection:'向授权 LLM 发送相关记忆' })
      .map(([key,label]) => [key,field(prefs,label,config[key],null,'checkbox')]);
    const mode = field(prefs,'保存模式',config.mode,[['manual','手动'],['confirm','确认后保存'],['auto','低风险自动保存']]);
    const origins = field(prefs,'授权 LLM Origin（逗号分隔）',config.allowedOrigins.join(', '));
    origins.placeholder = 'https://api.example.com';
    const allowed = grid(root);
    const categoryToggles = options.map(([key,label]) => [key,field(allowed,label,config.categories.includes(key),null,'checkbox')]);
    context.save = () => context.request(api+'/settings',send('PUT',{ config:{
      ...Object.fromEntries(toggles.map(([key,node])=>[key,node.checked])), mode:mode.value,
      allowedOrigins:origins.value.split(',').map(value=>value.trim()).filter(Boolean),
      categories:categoryToggles.filter(([,node])=>node.checked).map(([key])=>key)
    } }));
    build('p',root,'仅向你授权的模型端点发送相关记忆。候选确认时可选择跨会话、项目或单会话范围。');
    const actions = build('div',root);
    const criteria = grid(root);
    criteria.dataset.transient = '';
    const query = field(criteria,'搜索记忆','');
    const categoryFilter = field(criteria,'类别','',[['','全部'],...options]);
    const sort = field(criteria,'更新时间','desc',[['desc','最新优先'],['asc','最早优先']]);
    const items = build('div',root);
    items.dataset.transient = '';
    const editor = build('div',root);
    const results = build('div',root);
    const selected = new Set();
    let offset = 0;
    let generation = 0;
    const action = task => async () => {
      try { await task(); } catch (error) { if (current === context) feedback(context,error); }
    };
    function editItem(item) {
      editor.replaceChildren();
      const controls = grid(editor);
      const contentLabel = build('label',controls,'内容');
      const content = build('textarea',contentLabel);
      content.value = item?.content ?? '';
      content.maxLength = 480;
      const category = field(controls,'类别',item?.category ?? 'facts',options);
      const scope = field(controls,'范围',item?.scope ?? 'global',[['global','跨会话'],['project','指定项目'],['session','指定会话']]);
      const owner = field(controls,'项目或会话 ID',item?.owner ?? '');
      const key = field(controls,'冲突主题标识（可选）',item?.key ?? '');
      const importance = field(controls,'重要性（0–3）',item?.importance ?? 1,null,'number');
      const expiry = field(controls,'过期日（UTC，可选）',item?.expires_at ? new Date(item.expires_at).toISOString().slice(0,10) : '',null,'date');
      if (item?.versions?.length) {
        const prior = build('details',editor);
        build('summary',prior,'修改历史');
        for (const version of item.versions) build('p',prior,new Date(version.replaced_at).toLocaleString()+' · '+version.content);
      }
      button(editor,item ? '保存编辑' : '新增记忆',action(async () => {
        const draft = { content:content.value,summary:content.value,category:category.value,scope:scope.value,
          owner:owner.value,key:key.value || null,importance:importance.valueAsNumber,
          expires_at:expiry.value ? Date.parse(expiry.value+'T23:59:59Z') : null };
        if (item) await context.request(api+'/'+item.id,send('PATCH',{ revision:item.revision,draft }));
        else await context.request(api,send('POST',draft));
        editor.replaceChildren();
        await refresh();
      }));
      button(editor,'关闭',() => editor.replaceChildren());
    }
    async function refresh() {
      const request = ++generation;
      const params = new URLSearchParams({ q:query.value,sort:sort.value,offset:String(offset),limit:'25' });
      if (categoryFilter.value) params.set('category',categoryFilter.value);
      const { data:{ items:rows } } = await context.request(api+'/list?'+params);
      if (current !== context || generation !== request) return;
      items.replaceChildren();
      results.replaceChildren();
      selected.clear();
      if (!rows.length) build('p',items,'没有匹配记忆。');
      for (const item of rows) {
        const row = build('div',items);
        row.className = 'cv2-form-grid';
        const checked = field(row,'选择',false,null,'checkbox');
        checked.onchange = () => checked.checked ? selected.add(item.id) : selected.delete(item.id);
        build('p',row,item.summary);
        build('small',row,[categoryNames[item.category],item.scope,item.status,item.source_type,item.source_session_id ?? '',
          item.confidence,new Date(item.created_at).toLocaleString(),new Date(item.updated_at).toLocaleString()].join(' · '));
        button(row,'查看／编辑',action(async () => editItem((await context.request(api+'/'+item.id)).data)));
        if (item.status === 'pending') button(row,'确认保存',action(async () => {
          const body = { id:item.id,revision:item.revision };
          const result = (await context.request(api+'/confirm',send('POST',body))).data;
          if (result.conflict) {
            const old = (await context.request(api+'/'+result.conflict)).data;
            if (!window.confirm('将现有记忆标记为已替代？\n'+old.summary)) return;
            await context.request(api+'/confirm',send('POST',{ ...body,supersede:old.id }));
          }
          await refresh();
        }));
        button(row,'删除',action(async () => {
          if (!window.confirm('删除这条记忆及其修改历史？')) return;
          await context.request(api+'/'+item.id,{ method:'DELETE' });
          await refresh();
        }));
      }
      if (offset > 0) button(results,'上一页',action(async () => { offset=Math.max(0,offset-25); await refresh(); }));
      if (rows.length === 25) button(results,'下一页',action(async () => { offset+=25; await refresh(); }));
    }
    button(criteria,'筛选',action(async () => { offset=0; await refresh(); }));
    button(actions,'手动新增',() => editItem(null));
    button(actions,'删除所选',action(async () => {
      if (!selected.size || !window.confirm('删除所选记忆及其修改历史？')) return;
      await context.request(api+'/delete',send('POST',{ ids:[...selected],confirm:true }));
      await refresh();
    }));
    button(actions,'清空全部',action(async () => {
      if (!window.confirm('清空全部记忆、索引和版本历史？')) return;
      await context.request(api+'/all',send('DELETE',{ confirm:'DELETE ALL MEMORIES' }));
      offset=0;
      await refresh();
    }));
    button(actions,'暂停记忆',action(async () => {
      await context.request(api+'/settings',send('PUT',{ config:{ ...config,enabled:false } }));
      await open('memory',context.rawRequest,context.status);
    }));
    button(actions,'重置设置',action(async () => {
      await context.request(api+'/reset-settings',send('POST',{}));
      await open('memory',context.rawRequest,context.status);
    }));
    button(actions,'导出',action(async () => {
      if (!window.confirm('将当前有效记忆导出为可阅读的 JSON 文件？')) return;
      const { data } = await context.request(api+'/export',send('POST',{ confirm:true }));
      const url = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{ type:'application/json' }));
      const link = document.createElement('a');
      link.href=url; link.download='yachiyo-memory.json'; link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }));
    const upload = field(actions,'导入待审查的 JSON','',null,'file');
    upload.accept='.json,application/json';
    upload.onchange = action(async () => {
      const file = upload.files?.[0];
      if (!file) return;
      if (file.size > 1000000) throw new Error('invalid_memory_import');
      await context.request(api+'/import',send('POST',JSON.parse(await file.text())));
      await refresh();
    });
    const projectControls = grid(root);
    const session = field(projectControls,'会话 ID','');
    const project = field(projectControls,'关联项目 ID（空值清除）','');
    button(projectControls,'保存项目关联',action(async () => {
      await context.request(api+'/session-project',send('PUT',{ sessionId:session.value,project:project.value || null }));
      context.status('项目关联已保存');
    }));
    await refresh();
  }

  function close() {
    const previous = current;
    current = null;
    previous?.controller.abort();
    previous?.cleanup?.();
    previous?.socket?.close();
    root.replaceChildren();
  }
  async function open(form, request, status, onPlanReady) {
    close();
    const controller = new AbortController();
    const context = { form, controller, request:(url, options) => request(url, { ...options, signal:options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal }), rawRequest:request, status };
    context.onPlanReady=onPlanReady;
    current = context;
    status('加载中…');
    try {
      await ({ providers:providerForm, plan:planForm, activity:activityForm, asr:asrForm, modelControl:controlForm, behavior:behaviorForm, memory:memoryForm })[form](context);
      if (current === context) status('已加载');
      return current === context && Boolean(context.save);
    } catch (error) { feedback(context, error); }
  }
  async function save() {
    const context = current;
    if (!context?.save || context.saving) return;
    context.saving = true;
    context.status('保存中…');
    try {
      await context.save();
      if (current !== context) return;
      await open(context.form, context.rawRequest, context.status);
      if (current?.form === context.form && current?.save) context.status(context.form === 'activity' ? '已保存。重启桌宠后生效。' : context.form === 'memory' ? '记忆设置已保存。' : context.form === 'behavior' ? '自主行为配置已保存。' : context.form === 'modelControl' ? 'VRM 3D 控制已保存。' : context.form === 'asr' ? 'ASR 配置已保存。' : '模型连接已保存。');
      return true;
    } catch (error) { feedback(context, error); }
    finally { context.saving = false; }
  }
  window.addEventListener('pagehide', close);
  window.ConfigSettings = { open, save, close };
})();
