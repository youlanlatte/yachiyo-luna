(() => {
  const $=id=>document.getElementById('eco-'+id);
  const levels=['READ_ONLY','REVERSIBLE_WRITE','MODIFY_EXISTING','DESTRUCTIVE','EXTERNAL_SIDE_EFFECT'];
  const labels={connected:'已连接',starting:'正在启动',stopped:'已停止',stopping:'正在停止',disconnected:'连接中断',error:'出错'};
  const request=async(route,method='GET',body={})=>{
    const response=await fetch('/api/ecosystem'+route,{method,signal:AbortSignal.timeout(35000),
      ...(method==='GET'?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    const result=await response.json();
    if(!result.ok) throw Error(result.error || 'ecosystem_unavailable');
    return result.data;
  };
  function add(parent,tag,value) {
    const node=document.createElement(tag);
    if(value!==undefined) node.textContent=value;
    parent.append(node);
    return node;
  }
  function action(fn) {
    return async event=>{
      event?.preventDefault();
      const button=event?.currentTarget instanceof HTMLButtonElement?event.currentTarget:null;
      if(button) button.disabled=true;
      $('status').textContent='';
      try {await fn(event);}
      catch(error) {$('status').textContent='操作未完成 · '+error.message;}
      finally {if(button) button.disabled=false;}
    };
  }
  function button(parent,label,fn) {
    const node=add(parent,'button',label);
    node.type='button';node.onclick=action(fn);
    return node;
  }
  function options(select,values,first) {
    const original=select.value;
    select.replaceChildren();
    if(first) add(select,'option',first).value='';
    for(const value of values) add(select,'option',value).value=value;
    if([...select.options].some(option=>option.value===original))select.value=original;
  }
  function details(parent,title,data) {
    const content=add(parent,'details');
    add(content,'summary',title);
    add(content,'pre',JSON.stringify(data,null,2));
  }
  function download(name,data) {
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download=name+'.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function loadServer(row) {
    $('server-id').value=row.id;$('server-name').value=row.name;$('command').value=row.command;
    $('cwd').value=row.cwd;$('args').value=JSON.stringify(row.args);$('timeout').value=row.timeout;
    $('env').value='';$('enabled').checked=row.enabled;$('auto').checked=row.auto_start;
  }
  async function connect(id,reconnect) {
    const route='/servers/'+id;
    const preview=await request(route+'/preview','POST');
    const text=['启动本地 MCP 服务？',preview.command,'参数 '+JSON.stringify(preview.args),'工作目录 '+preview.cwd,
      '环境变量 '+(preview.environment.join(', ')||'无'),reconnect?'当前连接会先断开。':''].filter(Boolean).join('\n');
    if(!window.confirm(text)) return;
    if(reconnect) {
      await request(route+'/stop','POST');
      // The stop invalidates the launch token. Confirm again only if the configuration changed.
      const next=await request(route+'/preview','POST');
      if(next.identity!==preview.identity) throw Error('mcp_launch_changed');
      preview.nonce=next.nonce;
    }
    await request(route+'/start','POST',{nonce:preview.nonce});
    await refresh();
  }
  function servers(rows) {
    const root=$('servers');root.replaceChildren();
    options($('server-filter'),rows.map(row=>row.id),'所有服务');
    if(!rows.length) add(root,'p','尚未配置服务');
    for(const row of rows) {
      const item=add(root,'article'), actions=add(item,'div');actions.className='usage-actions';
      add(actions,'strong',row.name+' · '+row.id);
      const text=[labels[row.status] ?? row.status,row.tools+' 个工具',row.has_environment?'环境变量已加密':'无已保存环境变量'];
      if(row.lastConnectedAt) text.push(new Date(row.lastConnectedAt).toLocaleString());
      if(row.lastError) text.push(row.lastError);
      add(item,'p',text.join(' · '));
      const route='/servers/'+row.id;
      button(actions,'编辑',()=>loadServer(row));
      if(row.status==='connected') {
        button(actions,'停止',async()=>{await request(route+'/stop','POST');await refresh();});
        button(actions,'重连并验证目录',()=>connect(row.id,true));
      } else if(row.enabled) button(actions,'确认并启动',()=>connect(row.id,false));
      button(actions,'移除',async()=>{if(!window.confirm('移除此 MCP 服务配置和工具权限？'))return;
        await request(route,'DELETE',{confirm:true});await refresh();});
    }
  }
  let currentTools=[];
  function tools() {
    const root=$('tools'), query=$('search').value.trim().toLowerCase();
    options($('category-filter'),[...new Set(currentTools.map(row=>row.category).filter(Boolean))].sort(),'所有类别');
    const rows=currentTools.filter(row=>(!$('server-filter').value||$('server-filter').value===row.server_id)&&
      (!$('level-filter').value||$('level-filter').value===row.permission_level)&&
      (!$('category-filter').value||$('category-filter').value===row.category)&&
      (!query||(row.name+' '+row.description).toLowerCase().includes(query)));
    root.replaceChildren();
    if(!rows.length) add(root,'p','没有匹配的工具');
    for(const row of rows) {
      const item=add(root,'article');add(item,'strong',row.name);
      if(row.description) add(item,'p',row.description);
      if(!row.compatible){add(item,'p','参数 Schema 不兼容');continue;}
      details(item,'参数 Schema',row.input_schema);
      if(row.output_schema)details(item,'结构化结果 Schema',row.output_schema);
      const actions=add(item,'div');actions.className='usage-actions';
      const level=add(add(actions,'label','权限'),'select');options(level,levels);level.value=row.permission_level;
      const category=add(add(actions,'label','类别（可选）'),'input');category.maxLength=40;category.value=row.category ?? '';
      button(actions,row.enabled?'更新权限':'启用',async()=>{await request('/tools/'+row.name,'PUT',
        {enabled:true,level:level.value,category:category.value.trim()||null});await refresh();});
      if(row.enabled)button(actions,'禁用',async()=>{await request('/tools/'+row.name,'PUT',{enabled:false,level:level.value});await refresh();});
      add(item,'p',row.enabled?'已启用 · 每次调用审批':'未启用');
    }
  }
  function example() {
    const kind=$('kind').value;
    if(kind==='workflows'&&$('examples').value!=='project') {
      const type=$('examples').value;
      const samples={markdown:['Markdown 整理',['sample.md'],'列出 Markdown 的标题及次序。'],
        csv:['CSV 汇总',['sample.csv'],'按 CSV 文件中的字段总结数据。'],
        git:['Git 状态分析',['git-status.txt'],'总结事先导出的 Git 状态。'],
        summary:['多文件摘要',['summary-a.txt','summary-b.txt'],'概括给定文件的内容。']};
      const [name,files,instruction]=samples[type];
      const steps=files.map((file,index)=>({step_id:'read'+index,description:'读取示例文件',
        tool_name:'fs_read_file',arguments:{path:file},expected_result:'示例文件内容',dependencies:[]}));
      steps.push({step_id:'report',description:'生成报告',tool_name:'compose_report',arguments:{instruction},
        expected_result:'报告',dependencies:steps.map(step=>step.step_id)});
      return {id:type+'-example',name,version:'1.0.0',steps};
    }
    return kind==='skills'?{id:'project-review',name:'项目文件分析',version:'1.0.0',description:'梳理项目文件',
      tools:['fs_list_directory','fs_read_file'],instructions:'先列出授权目录，按需读取用户指定的文件。'} :
      kind==='plugins'?{id:'local-fixture-pack',name:'本地工具组',version:'1.0.0',servers:['fixture'],skills:[]} :
      {id:'project-files',name:'项目文件列表',version:'1.0.0',input_schema:{type:'object',properties:{directory:{type:'string'}},required:['directory']},
        example_inputs:{directory:'.'},steps:[{step_id:'list',description:'列出授权目录',tool_name:'fs_list_directory',
          arguments:{path:'{{directory}}'},expected_result:'文件列表',dependencies:[]}]};
  }
  async function workflowControls(parent,row,route) {
    const body=add(parent,'details');add(body,'summary','参数、预览与运行');
    const config=await fetch('/api/agent/status',{signal:AbortSignal.timeout(5000)}).then(response=>response.json());
    const roots=(config.data?.config.roots ?? []).map(root=>root.path);
    const root=add(add(body,'label','授权目录'),'select');options(root,roots,'选择目录');
    const session=add(add(body,'label','会话 ID（可选）'),'input');
    const parameters=add(add(body,'label','参数 JSON'),'textarea');parameters.value='{}';
    const share=add(add(body,'label','允许发送选定的文件摘录到规划模型'),'input');share.type='checkbox';
    const out=add(body,'pre');
    const read=()=>({root:root.value,session_id:session.value||null,parameters:JSON.parse(parameters.value),shareFiles:share.checked});
    button(body,'预览计划',async()=>{out.textContent=JSON.stringify(await request(route+'/preview','POST',read()),null,2);});
    button(body,'创建待审批任务',async()=>{const task=await request(route+'/run','POST',read());location.href='/agent.html#'+task.id;});
    button(body,'查看执行历史',async()=>{out.textContent=JSON.stringify(await request(route+'/history'),null,2);});
  }
  function editor(kind,data) {
    $('kind').value=kind;$('manifest').value=JSON.stringify(data,null,2);manifests();
    $('manifest').focus();
  }
  let currentManifests={};
  function manifests() {
    const container=$('manifests'),kind=$('kind').value;
    $('examples-label').hidden=kind!=='workflows';
    container.replaceChildren();
    for(const row of currentManifests[kind] ?? []) {
      const item=add(container,'article');add(item,'strong',row.name+' · '+row.version);
      if(row.description) add(item,'p',row.description);
      details(item,'清单和依赖',row);
      const route='/'+kind+'/'+row.id;
      const exportable=kind!=='plugins';
      const editable=async()=>{
        if(kind==='workflows')return request(route+'/export');
        if(kind==='skills')return request(route+'/export');
        const {id,name,version,source,description,servers,skills}=row;
        return {id,name,version,source,description,servers:servers.map(x=>x.id),skills:skills.map(x=>x.id)};
      };
      button(item,'编辑',async()=>editor(kind,{...await editable(),expected_hash:row.content_hash}));
      if(exportable) button(item,'导出 JSON',async()=>{
        if(kind==='workflows'&&!window.confirm('导出会包含模板中保存的参数值。继续导出？'))return;
        download(row.id,await editable());
      });
      if(kind==='workflows') {
        button(item,'复制',async()=>{const data=await editable();delete data.content_hash;editor(kind,{...data,id:row.id.slice(0,42)+'-copy'});});
        const control=button(item,'执行设置',async()=>{await workflowControls(item,row,route);control.hidden=true;});
      } else button(item,row.enabled?'禁用':'启用',async()=>{await request(route+'/enabled','PUT',{enabled:!row.enabled});await refresh();});
      button(item,'删除',async()=>{if(window.confirm('删除 '+row.name+' 的清单？')){await request(route,'DELETE',{confirm:true});await refresh();}});
    }
    if(!container.childElementCount)add(container,'p','尚无清单');
  }
  function history(data) {
    const root=$('history');root.replaceChildren();
    $('limits').textContent='最多 '+data.limits.servers+' 个连接 · 每个服务 '+data.limits.requestsPerServer+
      ' 个并发请求 · 返回上限 '+data.limits.resultBytes+' 字节';
    if(!data.recent.length)add(root,'p','暂无 MCP 调用');
    else add(root,'p','最近 '+data.recent.length+' 次调用 · 成功率 '+Math.round(data.successRate*100)+'%');
    for(const row of data.recent) {
      const line=add(root,'p',[row.tool,row.permission,row.argument_count+' 项参数',row.status,row.duration_ms+' ms',
        new Date(row.at).toLocaleString()].join(' · '));
      add(line,'a',' 查看任务').href='/agent.html#'+row.task_id;
    }
  }
  let generation=0;
  async function refresh() {
    const run=++generation;
    const [s,t,skills,plugins,workflows,status]=await Promise.all(['/servers','/tools','/skills','/plugins','/workflows','/status'].map(route=>request(route)));
    if(run!==generation)return;
    currentTools=t;currentManifests={skills,plugins,workflows};
    servers(s);tools();manifests();history(status);
  }
  $('server-form').onsubmit=action(async()=>{
    await request('/servers/'+$('server-id').value,'PUT',{name:$('server-name').value,command:$('command').value,
      cwd:$('cwd').value,args:JSON.parse($('args').value),timeout:$('timeout').valueAsNumber,
      enabled:$('enabled').checked,auto_start:$('auto').checked,...($('env').value?{environment:JSON.parse($('env').value)}:{})});
    $('env').value='';await refresh();
  });
  $('new-server').onclick=()=>{$('server-form').reset();$('server-id').focus();};
  $('kind').onchange=manifests;
  $('example').onclick=()=>editor($('kind').value,example());
  $('import').onchange=action(async()=>{
    const file=$('import').files[0];if(!file)return;
    if(file.size>100000)throw Error('manifest_too_large');
    const {expected_hash:previous,...data}=JSON.parse(await file.text());
    editor($('kind').value,data);$('import').value='';
  });
  $('manifest-form').onsubmit=action(async()=>{
    await request('/'+$('kind').value,'POST',JSON.parse($('manifest').value));await refresh();
  });
  options($('level-filter'),levels,'所有权限');
  for(const name of ['search','server-filter','level-filter','category-filter'])$(name).oninput=tools;
  let socket,timer,retry,closed=false;
  function watch() {
    if(closed)return;
    socket=new WebSocket(location.origin.replace(/^http/,'ws')+'/ws?activity=1');
    socket.onmessage=event=>{
      const name=JSON.parse(event.data).params?.name;
      if(name!=='ecosystem.activity'&&name!=='agent.activity')return;
      clearTimeout(timer);timer=setTimeout(()=>name==='ecosystem.activity'?action(refresh)():action(async()=>history(await request('/status')))(),300);
    };
    socket.onclose=()=>{if(!closed)retry=setTimeout(watch,2500);};
  }
  window.addEventListener('pagehide',()=>{closed=true;clearTimeout(timer);clearTimeout(retry);socket?.close();},{once:true});
  const theme=localStorage.getItem('yachiyo_theme_v1');
  document.documentElement.dataset.theme=theme==='light'||(theme!=='dark'&&matchMedia('(prefers-color-scheme: light)').matches)?'light':'dark';
  action(refresh)();watch();
})();
