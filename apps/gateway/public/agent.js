(() => {
  const $ = id => document.getElementById(id);
  const statusText = $('agent-status');
  let settings, selected, socket, reconnect, refreshTimer, stopped, generation = 0;
  const states = { draft:'草稿',planning:'规划中',awaiting_approval:'待审批',queued:'已排队',running:'执行中',
    paused:'已暂停',completed:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断' };
  const request = async (path,method='GET',body,headers={}) => {
    const response = await fetch('/api/agent'+path,{ method,headers:{ 'Content-Type':'application/json',...headers },
      ...(body===undefined ? {} : { body:JSON.stringify(body) }),signal:AbortSignal.timeout(10000) });
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || 'agent_unavailable');
    return data.data;
  };
  async function ecosystem(path) {
    const response=await fetch('/api/ecosystem'+path,{signal:AbortSignal.timeout(5000)});
    const data=await response.json();
    if(!data.ok) throw Error(data.error || 'ecosystem_unavailable');
    return data.data;
  }
  function add(parent,tag,content) {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent=content;
    parent.append(node);
    return node;
  }
  const button = (parent,label,click) => {
    const node = add(parent,'button',label);
    node.type='button';
    node.onclick = action(click);
    return node;
  };
  const action = click => async event => {
    try { await click(event); statusText.textContent=''; }
    catch(error) { statusText.textContent=error.message; }
  };
  function field(form,label,type,value) {
    const wrapper = add(form,'label',label);
    const input = add(wrapper,type==='textarea' || type==='select' ? type : 'input');
    if (input.tagName==='INPUT') input.type=type;
    if (type==='checkbox') input.checked=Boolean(value);
    else if (type!=='select') input.value=value ?? '';
    return input;
  }
  function submit(form,label,act) {
    const node = add(form,'button',label); node.type='submit';
    form.onsubmit = action(async event=>{ event.preventDefault(); await act(); });
  }
  function download(name,text) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
    link.download=name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }
  function detail(task) {
    const root=$('agent-detail');
    root.replaceChildren();
    add(root,'h3',task.title);
    add(root,'p',task.description);
    add(root,'p',task.root.path);
    if(task.skill)add(root,'p','技能 '+task.skill.id+' · '+task.skill.version);
    if(task.workflow)add(root,'p','工作流 '+task.workflow.id+' · '+task.workflow.version);
    const done=Object.values(task.steps).filter(row=>['done','skipped'].includes(row.status)).length;
    add(root,'p',states[task.status]+' · '+(task.current_step ?? '')+' · '+done+'/'+task.plan.length+
      ' 步 · 剩余 '+(task.plan.length-done)+' 步 · '+task.calls+' 次工具调用');
    if (task.error) add(root,'p',task.error);
    const controls = add(root,'div');
    controls.className='usage-actions';
    const mutate = async (key,body={}) => { await request('/tasks/'+task.id+'/'+key,'POST',body); await refresh(); };
    if (task.status==='draft') button(controls,'生成计划',()=>mutate('plan'));
    if (['planning','running','queued','awaiting_approval'].includes(task.status)) button(controls,'暂停',()=>mutate('pause'));
    if (task.status==='queued' && task.granted) button(controls,'撤销尚未执行的审批',()=>mutate('revoke'));
    if (['paused','interrupted','failed'].includes(task.status)) button(controls,'重新确认并恢复',()=>mutate(task.status==='failed'?'retry':'resume'));
    if (!['completed','cancelled'].includes(task.status)) button(controls,'取消',()=>mutate('cancel'));
    if (task.status==='completed' && task.session_id) button(controls,'建议保存项目记忆',()=>mutate('suggest-memory'));
    if (['completed','cancelled','failed'].includes(task.status)) button(controls,'清理记录',async()=>{
      if(!window.confirm('删除任务记录和这项任务的备份？'))return;
      await request('/tasks/'+task.id,'DELETE',{confirm:true});selected=null;location.hash='';root.replaceChildren();await refresh();
    });
    const plan=add(root,'ol');
    for (const step of task.plan) {
      const row=task.steps[step.step_id];
      const line=add(plan,'li',step.description+' · '+step.tool_name+' · '+step.risk_level+' · '+(row?.status ?? 'pending'));
      add(line,'p',step.expected_result+(row?.duration_ms!=null?' · '+row.duration_ms+' ms':''));
      if (row?.result?.path) add(line,'small',row.result.path);
      if (row?.result?.untrusted || row?.result?.text) {
        const result=add(line,'details');
        add(result,'summary',row.result.untrusted?'MCP 返回内容（外部数据）':'结果');
        add(result,'pre',row.result.untrusted?JSON.stringify(row.result,null,2):row.result.text).className='agent-preview';
      }
      if (row?.backup!=null) button(line,'下载原文备份',()=>download('yachiyo-backup.txt',row.backup));
    }
    const approval=task.approval;
    if (task.status==='awaiting_approval' && approval) {
      const review=add(root,'section');
      review.className='usage-card agent-box';
      add(review,'h3',approval.kind==='plan'?'确认计划':'确认操作');
      if (approval.kind==='plan') {
        add(review,'p',task.shareFiles?'分析步骤可向已授权的模型端点发送项目文件摘录。':'本任务仅将目标描述发送到已授权的规划端点。');
        const planDetails=add(review,'details');
        add(planDetails,'summary','操作参数');
        add(planDetails,'pre',JSON.stringify(task.plan,null,2)).className='agent-preview';
      } else {
        add(review,'p',approval.tool_name+' · '+approval.permission_scope);
        add(review,'p',[approval.preview.source,approval.preview.destination,approval.preview.path,approval.preview.app].filter(Boolean).join(' → '));
        if(approval.preview.binding) {
          add(review,'p','目标 '+approval.preview.target_resource+' · 一次性授权 · '+new Date(approval.expires_at).toLocaleTimeString()+' 到期');
          add(review,'p','参数字段 '+(approval.preview.argument_keys.join(', ')||'无'));
          const argumentsView=add(review,'details');add(argumentsView,'summary','查看实际参数');
          add(argumentsView,'pre',JSON.stringify(task.plan.find(step=>step.step_id===approval.step)?.arguments,null,2)).className='agent-preview';
        }
        const preview=add(review,'pre');
        preview.className='agent-preview';
        preview.textContent=(approval.preview.before!=null?'修改前\n'+approval.preview.before+'\n\n':'')+
          (approval.preview.after!=null?'修改后\n'+approval.preview.after:'');
      }
      button(review,'授权',()=>mutate('approve',{ id:approval.id,binding:approval.binding }));
      button(review,'拒绝',()=>mutate('deny'));
    }
    const logs=add(root,'details');
    add(logs,'summary','执行记录');
    for (const row of task.history) add(logs,'div',[new Date(row.at).toLocaleString(),row.kind,row.step,row.code].filter(Boolean).join(' · '));
  }
  async function refresh() {
    const seq=++generation;
    const [tasks,info,eco] = await Promise.all([request('/tasks'),request('/status'),ecosystem('/status').catch(()=>null)]);
    const current = selected ? await request('/tasks/'+selected) : null;
    if (seq!==generation || stopped) return;
    $('agent-counts').textContent=info.counts.map(row=>(states[row.status] ?? row.status)+' '+row.count).join(' · ') || '暂无任务';
    const summary=$('agent-ecosystem');summary.replaceChildren();
    if(eco) {
      add(summary,'p',eco.connected+' 个已连接服务 · '+eco.toolCount+' 个启用工具 · '+eco.skillCount+' 个启用技能 · '+eco.pending+' 个待审批任务');
      add(summary,'p',eco.successRate==null?'暂无 MCP 调用':'最近 '+eco.recent.length+' 次调用 · 成功率 '+Math.round(eco.successRate*100)+'%');
      for(const row of eco.errors)add(summary,'p',row.id+' · '+row.lastError);
      for(const row of eco.recent.slice(0,4))add(summary,'p',[row.tool,row.permission,row.status,row.duration_ms+' ms'].join(' · '));
    }
    const list=$('agent-tasks');
    list.replaceChildren();
    const filter=$('agent-filter').value;
    for (const row of tasks.filter(item=>!filter || item.status===filter)) {
      const node=button(list,(states[row.status] ?? row.status)+' · '+row.id.slice(0,8),async()=>{
        selected=row.id; location.hash=row.id; await refresh();
      });
      node.setAttribute('aria-pressed',String(row.id===selected));
    }
    if (current) detail(current);
  }
  function forms() {
    const config=$('agent-settings'), create=$('agent-create'), schedule=$('agent-schedule');
    for (const node of [config,create,schedule]) node.replaceChildren();
    const checks=add(config,'div');checks.className='agent-checks';
    const flags={enabled:'启用 Agent',autoPlan:'创建后自动规划',writes:'允许发起写入审批',desktop:'允许发起应用打开审批',scheduler:'启用计划',notifications:'接收提醒'};
    const switches=Object.entries(flags).map(([key,label])=>[key,field(checks,label,'checkbox',settings[key])]);
    const roots=field(config,'授权目录（每行一个绝对路径）','textarea',settings.roots.map(root=>root.path).join('\n'));
    const origins=field(config,'规划和报告的授权 Origin（每行一个）','textarea',settings.plannerOrigins.join('\n'));
    const limits=Object.entries({maxSteps:'最大步数',maxCalls:'工具调用上限',maxMs:'执行超时（毫秒）',concurrency:'并发任务数'})
      .map(([key,label])=>[key,field(config,label,'number',settings[key])]);
    const lines=value=>value.split('\n').map(row=>row.trim()).filter(Boolean);
    submit(config,'保存权限与预算',async()=>{
      settings=await request('/settings','PUT',{ config:{...Object.fromEntries(switches.map(([key,node])=>[key,node.checked])),
        ...Object.fromEntries(limits.map(([key,node])=>[key,node.valueAsNumber])), roots:lines(roots.value),plannerOrigins:lines(origins.value)} });
      forms(); await refresh();
    });
    const title=field(create,'标题','text'), description=field(create,'任务目标','textarea');
    const root=field(create,'工作目录','select');
    for (const entry of settings.roots) {const item=add(root,'option',entry.path); item.value=entry.path;}
    const session=field(create,'会话 ID（可选）','text');
    const shareFiles=field(create,'允许向授权模型发送所选文件摘录以生成报告','checkbox');
    const useMemory=field(create,'允许使用已授权的项目记忆','checkbox');
    const selection=field(create,'本次任务可用的 MCP 工具（最多 8 项）','select');
    selection.multiple=true;selection.size=4;
    const skill=field(create,'技能（可选）','select');add(skill,'option','无').value='';
    const skillInputs=field(create,'技能参数 JSON','textarea','{}');
    const recommend=field(create,'允许按任务目标推荐已启用的技能','checkbox',localStorage.getItem('yachiyo_skill_recommend')==='true');
    recommend.onchange=()=>localStorage.setItem('yachiyo_skill_recommend',String(recommend.checked));
    const suggestions=add(create,'p');
    button(create,'查找技能',async()=>{
      suggestions.textContent='';
      if(!recommend.checked||!description.value.trim())return;
      const matches=await ecosystem('/skills/recommend?q='+encodeURIComponent(description.value.slice(0,500)));
      suggestions.textContent=matches.map(row=>row.name+'（匹配 '+row.matches.join('、')+'）').join(' · ')||'未找到匹配的技能';
    });
    async function loadSelection(){
      const [tools,skills]=await Promise.all([ecosystem('/tools'),ecosystem('/skills')]);
      const selectedTools=[...selection.selectedOptions].map(row=>row.value), selectedSkill=skill.value;
      selection.replaceChildren();skill.replaceChildren();add(skill,'option','无').value='';
      for(const row of tools.filter(item=>item.enabled)){const option=add(selection,'option',row.name);option.value=row.name;option.selected=selectedTools.includes(row.name);}
      for(const row of skills.filter(item=>item.active&&item.dependencies.every(dep=>dep.available)))add(skill,'option',row.name+' · '+row.id).value=row.id;
      if([...skill.options].some(option=>option.value===selectedSkill))skill.value=selectedSkill;
    }
    button(create,'更新可用工具和技能',loadSelection);void loadSelection().catch(()=>{});
    const manual=field(create,'手动计划 JSON（可选）','textarea');
    submit(create,'创建任务',async()=>{
      const task=await request('/tasks','POST',{ title:title.value,description:description.value,root:root.value,
        session_id:session.value || null,shareFiles:shareFiles.checked,useMemory:useMemory.checked,
        mcpTools:[...selection.selectedOptions].map(option=>option.value),
        ...(skill.value?{skillId:skill.value,skillInputs:JSON.parse(skillInputs.value)}:{}),
        ...(manual.value.trim() ? {plan:JSON.parse(manual.value)}:{}) },{'Idempotency-Key':crypto.randomUUID()});
      selected=task.id; location.hash=task.id; await refresh();
    });
    const note=field(schedule,'提醒内容','text');
    const due=field(schedule,'首次触发（本地时间）','datetime-local');
    const minutes=field(schedule,'重复间隔（分钟，0 表示一次）','number',0);
    submit(schedule,'创建提醒',async()=>{
      await request('/schedules','POST',{ reminder:note.value,next_at:new Date(due.value).getTime(),interval_ms:minutes.valueAsNumber*60000 || null });
      await schedules();
    });
  }
  async function schedules() {
    const rows=await request('/schedules'), root=$('agent-schedules');root.replaceChildren();
    for (const row of rows) {
      const item=add(root,'div');
      add(item,'p',row.reminder+' · '+new Date(row.next_at).toLocaleString()+' · '+row.zone+' · '+row.state+' · '+row.count);
      if (row.last_at) add(item,'small','上次触发 '+new Date(row.last_at).toLocaleString());
      button(item,row.state==='enabled'?'暂停':'恢复',async()=>{
        await request('/schedules/'+row.id,'PATCH',{state:row.state==='enabled'?'paused':'enabled'}); await schedules();
      });
      button(item,'查看记录',async()=>{
        const view=await request('/schedules/'+row.id);
        let log=item.querySelector('pre');
        if(!log) log=add(item,'pre');
        log.textContent=view?.history?.map(event=>new Date(event.at).toLocaleString()+' · '+event.outcome).join('\n') || '没有触发记录';
      });
      button(item,'更改时间',async()=>{
        const when=window.prompt('输入 ISO 时间（含时区）',new Date(row.next_at).toISOString());
        if(!when)return;
        await request('/schedules/'+row.id,'PATCH',{next_at:Date.parse(when)});await schedules();
      });
      button(item,'删除计划',async()=>{
        if(!window.confirm('删除这条提醒计划？'))return;
        await request('/schedules/'+row.id,'DELETE'); await schedules();
      });
    }
  }
  function connect() {
    if(stopped)return;
    socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/ws?activity=1');
    socket.onmessage=event=>{
      const message=JSON.parse(event.data);
      if(message.params?.name==='ecosystem.activity'){clearTimeout(refreshTimer);refreshTimer=setTimeout(action(refresh),180);return;}
      if(message.params?.name!=='agent.activity')return;
      const data=message.params.data;
      if(['reminder_due','task_notice'].includes(data.kind)) {
        const card=$('agent-notice');card.hidden=false;card.replaceChildren();add(card,'p',data.text);
        button(card,'忽略',()=>{card.hidden=true;});
        if(data.kind==='task_notice') button(card,'查看任务',async()=>{selected=data.id;location.hash=data.id;card.hidden=true;await refresh();});
        if(data.kind==='reminder_due') button(card,'延后 15 分钟',async()=>{await request('/schedules/'+data.id,'PATCH',{next_at:Date.now()+900000});card.hidden=true;await schedules();});
        if(data.kind==='reminder_due') button(card,'暂停该计划',async()=>{await request('/schedules/'+data.id,'PATCH',{state:'paused'});card.hidden=true;await schedules();});
      }
      clearTimeout(refreshTimer);
      refreshTimer=setTimeout(action(refresh),180);
    };
    socket.onclose=()=>{if(!stopped)reconnect=setTimeout(connect,2000);};
  }
  $('agent-filter').onchange=action(refresh);
  window.addEventListener('pagehide',()=>{stopped=true;clearTimeout(refreshTimer);clearTimeout(reconnect);socket?.close();});
  void action(async()=>{
    selected=location.hash.slice(1)||null;
    const theme=localStorage.getItem('yachiyo_theme_v1');
    document.documentElement.dataset.theme=theme==='light'||(theme!=='dark'&&matchMedia('(prefers-color-scheme: light)').matches)?'light':'dark';
    settings=(await request('/status')).config;forms();await refresh();await schedules();connect();
  })();
})();
