const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { localRoots } = require('../../runtime/usage/codexUsageAdapter');

// Only public phase names leave this module. Do not forward prompts, tool
// arguments, command lines, model output or the names of local files.
const phases = new Map(Object.entries({
  task_started:'开始工作', turn_started:'开始工作', task_complete:'已完成', turn_complete:'已完成',
  turn_aborted:'已停止', exec_command_begin:'执行命令', exec_command_end:'处理中',
  patch_apply_begin:'编辑文件', patch_apply_end:'处理中', web_search_begin:'搜索网页',
  web_search_end:'处理中', agent_message:'生成回复', error:'遇到错误'
}));
const tools = new Map(Object.entries({
  exec_command:'执行命令', shell_command:'执行命令', shell:'执行命令', apply_patch:'编辑文件',
  wait_agent:'等待子任务', spawn_agent:'分派任务', view_image:'查看图片', update_plan:'更新计划',
  request_user_input:'等待确认', write_stdin:'等待命令'
}));

function phaseOf(row) {
  const p = row?.payload;
  if (!p) return;
  if (row.type === 'event_msg') return phases.get(p.type);
  if (row.type !== 'response_item') return;
  if (p.type === 'web_search_call') return '搜索网页';
  if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') return '处理中';
  if (p.type === 'message' && p.role === 'assistant') return '生成回复';
  if (!['function_call','custom_tool_call'].includes(p.type)) return;
  if (p.name === 'update_plan' && typeof p.arguments === 'string') {
    try {
      const plan = JSON.parse(p.arguments).plan;
      if (Array.isArray(plan)) {
        const i = plan.findIndex(step => step?.status === 'in_progress');
        if (i !== -1) return '执行计划 '+(i+1)+'/'+plan.length;
      }
    } catch { /* Partial plan: retain the public action name. */ }
  }
  return tools.get(p.name) || '调用工具';
}

function quotaSummary(quota) {
  const buckets = quota?.snapshot?.buckets?.filter(b => b.kind === 'subscription') || [];
  const bucket = buckets.find(b => (b.bucketKey || b.limitId)?.toLowerCase() === 'codex') || buckets[0];
  const windows = [bucket?.primary,bucket?.secondary].filter(Boolean);
  const window = windows.find(w => w.windowDurationMins === 300) || windows[0];
  if (!['available','stale'].includes(quota?.status) || !Number.isFinite(window?.remainingPercent)) return null;
  return { percent: Math.min(100,Math.max(0,window.remainingPercent)), minutes:window.windowDurationMins,
    stale:quota.status === 'stale', resetsAt:window.resetsAt };
}

// Read only the most recent complete lines of the changed rollout, never crawl history.
function watchCodex(onPhase, { root=localRoots()[0], now=Date.now } = {}) {
  const dir = path.basename(root).toLowerCase()==='sessions' ? root : path.join(root,'sessions');
  const jobs = new Map();
  const sessions = new Map();
  let watcher, retry, closed=false, last;
  function publish() {
    const clock=now();
    for (const [file,item] of sessions) if (clock-item.at > item.ttl) sessions.delete(file);
    const rows = [...sessions.values()].sort((a,b)=>b.at-a.at);
    const value = (rows.find(row=>!row.ended) || rows[0])?.label || '待命';
    if (last !== value && !closed) { last=value; onPhase(value); }
  }
  async function read(file) {
    let handle;
    try {
      if (!(await fs.promises.lstat(file)).isFile() || closed) return;
      handle=await fs.promises.open(file,'r');
      const {size,mtimeMs}=await handle.stat();
      if (!size || now()-mtimeMs>180000 || closed) return;
      const bytes=Buffer.alloc(Math.min(size,128*1024));
      const result=await handle.read(bytes,0,bytes.length,size-bytes.length);
      const lines=bytes.toString('utf8',0,result.bytesRead).split('\n');
      lines.pop();
      for(let i=lines.length-1;i>=0;i--) {
        if (!/"type"\s*:\s*"(event_msg|response_item)"/.test(lines[i])) continue;
        let row;
        try {row=JSON.parse(lines[i]);} catch {continue;}
        const at=Date.parse(row.timestamp);
        if (!Number.isFinite(at) || at>now()+5000 || now()-at>180000) continue;
        const label=phaseOf(row);
        if (!label) continue;
        const ended=['已停止','已完成','遇到错误'].includes(label);
        if (!closed && !(sessions.get(file)?.at>at)) {
          sessions.set(file,{at,label,ended,ttl:ended?9000:180000});
          publish();
        }
        break;
      }
    } catch { /* Rollouts may move while a session is archived. */ }
    finally { await handle?.close().catch(()=>{}); }
  }
  function schedule(relative) {
    if (closed || typeof relative!=='string' || !/^(?:\d{4}[\\/]\d{2}[\\/]\d{2}[\\/])?rollout-[\w.-]+\.jsonl$/i.test(relative)) return;
    const file=path.join(dir,relative);
    if(jobs.has(file) || jobs.size>=32)return;
    jobs.set(file,setTimeout(()=>{jobs.delete(file);void read(file);},240));
  }
  function reconnect() {
    watcher?.close();
    if(!closed && !retry) retry=setTimeout(()=>{retry=null;connect();},30000);
  }
  function connect() {
    try {
      if(!fs.lstatSync(dir).isDirectory()) return;
      watcher=fs.watch(dir,{recursive:true,persistent:false},(_,file)=>schedule(file));
      watcher.on('error',reconnect);
      const date=new Date(now());
      const today=path.join(String(date.getFullYear()), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0'));
      fs.promises.readdir(path.join(dir,today)).then(files=>{
        for(const name of files.sort().slice(-6))schedule(path.join(today,name));
      }).catch(()=>{});
    } catch { reconnect(); }
  }
  connect();
  const timer=setInterval(publish,3000);
  timer.unref();
  return ()=>{
    closed=true;
    clearInterval(timer);
    clearTimeout(retry);
    watcher?.close();
    for(const job of jobs.values())clearTimeout(job);
  };
}

async function openChatGPT() {
  if (process.platform !== 'win32') return false;
  // The current Windows ChatGPT application also ships under the OpenAI.Codex identity.
  const system = process.env.SystemRoot;
  const args = [
    '-NoLogo','-NoProfile','-NonInteractive','-Command',
    "Get-StartApps | Where-Object { $_.Name -eq 'ChatGPT' } | Select-Object -ExpandProperty AppID"
  ];
  try {
    const {stdout}=await promisify(execFile)(path.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe'),args,
      {windowsHide:true,timeout:8000});
    const id=stdout.split(/\r?\n/).find(key=>/^OpenAI\.(?:ChatGPT-Desktop|Codex)_2p2nqsd0c76g0![\w.-]+$/.test(key));
    if (!id) return false;
    const child=execFile(path.join(system,'explorer.exe'),['shell:AppsFolder\\'+id],{windowsHide:true});
    return await new Promise(resolve=>{
      child.once('spawn',()=>resolve(true));
      child.once('error',()=>resolve(false));
    });
  } catch { return false; }
}
module.exports={phaseOf,quotaSummary,watchCodex,openChatGPT};
