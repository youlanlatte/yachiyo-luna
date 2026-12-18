const { randomUUID,createHash } = require('node:crypto');
const fs=require('node:fs/promises');
const { createReadStream }=require('node:fs');
const path=require('node:path');
const { fail }=require('../agent/files');
const { catalog,hash,namePattern }=require('./catalog');
const { McpClient,StdioTransport }=require('./client');
const environmentName=/^[A-Z][A-Z0-9_]{0,63}$/;
const forbiddenEnvironment=/^(?:NODE_OPTIONS|ELECTRON_RUN_AS_NODE|PATH|PATHEXT|PYTHONPATH|LD_.+|DYLD_.+)$/;

function absolute(value) {
  return typeof value==='string' && value.length<=1024 && path.isAbsolute(value) && !/^[\\/]{2}|[\x00-\x1f]/.test(value);
}
async function fileHash(file) {
  const state=createHash('sha256');
  for await (const chunk of createReadStream(file)) state.update(chunk);
  return state.digest('hex');
}
function publicServer(row) {
  const { sealed,confirmed,...rest }=row;
  return {...rest,has_environment:!!sealed};
}

class Ecosystem {
  constructor(store,bus) { Object.assign(this,{store,bus,connections:new Map(),launches:new Map(),closing:false}); }
  get(kind,id) {
    const row=this.store.db.get('SELECT body FROM ecosystem_entries WHERE kind=? AND id=?',[kind,id]);
    return row && JSON.parse(row.body);
  }
  list(kind) { return this.store.db.all('SELECT body FROM ecosystem_entries WHERE kind=? ORDER BY id LIMIT 100',[kind]).map(row=>JSON.parse(row.body)); }
  put(kind,id,body) {
    this.store.assertOwner();
    if (!this.get(kind,id) && this.list(kind).length>=100) throw fail('ecosystem_capacity');
    this.store.db.run('INSERT OR REPLACE INTO ecosystem_entries VALUES(?,?,?,?)',[kind,id,JSON.stringify(body),Date.now()]);
    return body;
  }
  remove(kind,id) {
    this.store.assertOwner();
    return this.store.db.run('DELETE FROM ecosystem_entries WHERE kind=? AND id=?',[kind,id]).changes;
  }
  memberEnabled(kind,id) {return !this.list('plugin').some(plugin=>plugin[kind].includes(id)&&!plugin.enabled);}
  skill(reference) {
    if(!reference) return null;
    const row=this.get('skill',reference.id);
    return row?.enabled&&row.content_hash===reference.hash&&this.memberEnabled('skills',row.id)?row:null;
  }
  selectSkill(id,inputs) {
    const {validateInputs,id:checkId}=require('./extensions');
    const row=this.get('skill',checkId(id));
    if(!row?.enabled||!this.memberEnabled('skills',id)) throw fail('skill_unavailable');
    return {id,version:row.version,hash:row.content_hash,inputs:validateInputs(inputs,row.input_schema)};
  }
  servers() {
    return this.list('server').map(row=>({...publicServer(row),
      status:this.connections.get(row.id)?.status ?? 'stopped',
      lastError:this.connections.get(row.id)?.error ?? null,
      tools:this.connections.get(row.id)?.tools?.size ?? 0}));
  }

  async saveServer(id,input) {
    if(!/^[a-z0-9-]{1,18}$/.test(id)||!input || typeof input.name!=='string'||!input.name.trim()||input.name.length>80||
      !absolute(input.command)||!absolute(input.cwd)||!Array.isArray(input.args)||input.args.length>20||
      input.args.some(arg=>typeof arg!=='string'||arg.length>500||/[\x00-\x1f]/.test(arg))||
      typeof input.enabled!=='boolean'||typeof input.auto_start!=='boolean'||
      !Number.isInteger(input.timeout)||input.timeout<200||input.timeout>30000) throw fail('invalid_mcp_server');
    const existing=this.get('server',id);
    const command=await fs.realpath(input.command),cwd=await fs.realpath(input.cwd);
    if (!(await fs.stat(cwd)).isDirectory() || !(await fs.stat(command)).isFile() ||
        (process.platform==='win32'&&!/\.exe$/i.test(command)) ||
        /^(?:cmd|powershell|pwsh|bash|sh|zsh|wscript|cscript|mshta|rundll32|regsvr32|npm|npx|uvx)(?:\.exe)?$/i.test(path.basename(command)))
      throw fail('mcp_executable_forbidden');
    let sealed=existing?.sealed ?? null;
    let environment=existing?.environment ?? [];
    if(input.environment!==undefined) {
      if(!input.environment || typeof input.environment!=='object'||Array.isArray(input.environment)) throw fail('invalid_mcp_environment');
      const pairs=Object.entries(input.environment);
      if(pairs.length>24||pairs.some(([key,value])=>!environmentName.test(key)||forbiddenEnvironment.test(key)||
        typeof value!=='string'||value.length>4000||value.includes('\0'))) throw fail('invalid_mcp_environment');
      environment=pairs.map(([key])=>key).sort();
      sealed=pairs.length?await this.store.seal(input.environment):null;
    }
    if(this.get('server',id)?.revision!==existing?.revision) throw fail('mcp_launch_changed');
    // Publish the new revision before awaiting shutdown so old launches cannot race the edit.
    const row={id,name:input.name.trim(),transport:'stdio',command,cwd,args:input.args,enabled:input.enabled,
      auto_start:input.auto_start,timeout:input.timeout,restart_policy:'manual',environment,sealed,confirmed:null,
      revision:randomUUID(),created_at:existing?.created_at ?? Date.now(),updated_at:Date.now(),
      lastConnectedAt:existing?.lastConnectedAt ?? null};
    this.put('server',id,row);
    await this.stop(id);
    return publicServer(row);
  }

  async identity(row) {
    const entry = await fs.realpath(row.command);
    if (entry!==row.command || await fs.realpath(row.cwd)!==row.cwd) throw fail('mcp_launch_changed');
    const inputs=[];
    for (const arg of row.args.filter(value=>absolute(value))) {
      const stat=await fs.stat(arg).catch(()=>null);
      if (stat?.isFile()) {
        if(stat.size>512*1024*1024) throw fail('mcp_launcher_too_large');
        inputs.push([arg,await fileHash(arg)]);
      }
    }
    const stat=await fs.stat(entry);
    if(stat.size>512*1024*1024) throw fail('mcp_launcher_too_large');
    return hash([row.revision,entry,row.cwd,row.args,row.environment,await fileHash(entry),inputs]);
  }

  async preview(id) {
    const row=this.get('server',id);
    if(!row?.enabled||!this.memberEnabled('servers',id)) throw fail('mcp_server_disabled');
    const identity=await this.identity(row);
    if(this.get('server',id)?.revision!==row.revision) throw fail('mcp_launch_changed');
    const nonce=randomUUID();
    this.launches.set(id,{nonce,identity,expires:Date.now()+60000});
    return {...publicServer(row),nonce,identity};
  }

  async start(id,nonce,{automatic=false}={}) {
    if(this.closing) throw fail('mcp_disconnected');
    const row=this.get('server',id);
    if(!row?.enabled||!this.memberEnabled('servers',id)) throw fail('mcp_server_disabled');
    if(this.connections.get(id)?.client || ['starting','stopping'].includes(this.connections.get(id)?.status)) throw fail('mcp_already_running');
    if([...this.connections.values()].filter(state=>state.client||state.status==='starting').length>=8) throw fail('ecosystem_capacity');
    const launch=this.launches.get(id);
    if(!automatic && (!launch||launch.nonce!==nonce||launch.expires<Date.now())) throw fail('mcp_launch_not_confirmed');
    if(automatic && (!row.auto_start||!row.confirmed)) throw fail('mcp_launch_not_confirmed');
    this.launches.delete(id);
    const state={status:'starting',generation:randomUUID(),tools:new Map()};
    this.connections.set(id,state);
    try {
      const identity=await this.identity(row);
      if(identity!==(automatic?row.confirmed:launch.identity)||this.connections.get(id)!==state) throw fail('mcp_launch_changed');
      const values=row.sealed?await this.store.open(row.sealed):{};
      if(this.connections.get(id)!==state || this.get('server',id)?.revision!==row.revision || !this.memberEnabled('servers',id)) throw fail('mcp_launch_changed');
      const platformEnv=Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','LANG'].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
      const client=new McpClient(new StdioTransport(row,{...platformEnv,...values}),row.timeout);
      state.client=client;
      client.once('disconnect',code=>{
        if(this.connections.get(id)!==state)return;
        if(state.status==='stopping') return;
        state.status='disconnected';
        state.error=code;
        state.tools.clear();
        state.client=null;
        this.changed(id);
      });
      await client.initialize();
      state.identity=hash([identity,client.serverInfo]);
      client.on('toolsChanged',()=>{
        state.generation=randomUUID();
        state.tools.clear();
        if (!state.refresh) state.refresh=this.discover(id,state).catch(()=>void client.close()).finally(()=>{state.refresh=null;});
      });
      state.refresh=this.discover(id,state).finally(()=>{state.refresh=null;});
      await state.refresh;
      if(this.connections.get(id)!==state || state.status!=='connected') throw fail('mcp_disconnected');
      this.put('server',id,{...row,confirmed:identity,lastConnectedAt:Date.now()});
      return this.servers().find(item=>item.id===id);
    } catch(error) {
      await state.client?.close();
      if(this.connections.get(id)===state) {state.status='error';state.error=error.code || 'mcp_start_failed';}
      throw error;
    }
  }
  async discover(id,state) {
    let generation=state.generation;
    for(let attempts=0;attempts<3;attempts++) {
      const rows=await state.client.list();
      if(this.connections.get(id)!==state || state.status==='stopping' || !state.client) throw fail('mcp_disconnected');
      if(generation!==state.generation) {generation=state.generation;continue;}
      state.tools=catalog(rows,id);
      state.status='connected';
      this.changed(id);
      return;
    }
    throw fail('mcp_catalog_unstable');
  }
  changed(id) { this.bus?.publish('ecosystem.activity',{kind:'catalog_changed',server_id:id,at:Date.now()}); }
  async stop(id) {
    const state=this.connections.get(id);
    this.launches.delete(id);
    if(!state) return;
    state.tools.clear();
    state.generation=randomUUID();
    state.status='stopping';
    if(state.client) await state.client.close();
    if(this.connections.get(id)===state) this.connections.delete(id);
    this.changed(id);
  }
  async uninstall(id) {
    const row=this.get('server',id);
    if(!row) return;
    const revision=randomUUID();
    this.put('server',id,{...row,enabled:false,confirmed:null,revision});
    await this.stop(id);
    if(this.get('server',id)?.revision!==revision) throw fail('mcp_launch_changed');
    this.store.transaction(()=>{
      for(const item of this.list('permission')) if(item.name.startsWith('mcp.'+id+'.')) this.remove('permission',item.name);
      this.remove('server',id);
    });
  }
  tools() {
    return [...this.connections.entries()].flatMap(([id,state])=>[...state.tools.values()].map(({validate,validateOutput,...tool})=>{
      const policy=this.get('permission',tool.name);
      return {...tool,enabled:policy?.enabled===true && policy.schema_hash===tool.schema_hash && policy.identity===state.identity,
        permission_level:policy?.level ?? 'EXTERNAL_SIDE_EFFECT',category:policy?.category ?? null,connection_generation:state.generation,
        timeout:this.get('server',id)?.timeout};
    }));
  }
  permission(name,input) {
    const row=this.tools().find(tool=>tool.name===name&&tool.compatible);
    if(!row || typeof input?.enabled!=='boolean'||!['READ_ONLY','REVERSIBLE_WRITE','MODIFY_EXISTING','DESTRUCTIVE','EXTERNAL_SIDE_EFFECT'].includes(input.level))
      throw fail('mcp_tool_unavailable');
    const category=input.category===undefined?row.category:input.category;
    if(category!==null&&(typeof category!=='string'||!/^[-_ \p{L}\p{N}]{1,40}$/u.test(category))) throw fail('invalid_tool_category');
    const state=this.connections.get(row.server_id);
    this.put('permission',name,{name,enabled:input.enabled,level:input.level,category,schema_hash:row.schema_hash,
      identity:state.identity,revision:randomUUID()});
    return this.tools().find(tool=>tool.name===name);
  }
  definition(name) {
    const server_id=typeof name==='string'&&name.split('.')[1];
    const state=this.connections.get(server_id);
    const row=state?.tools.get(name);
    if(!row?.compatible||!this.memberEnabled('servers',server_id)) return null;
    const permit=this.get('permission',name);
    if(!permit?.enabled||permit.schema_hash!==row.schema_hash||permit.identity!==state.identity) return null;
    return {...row,description:'User-selected external MCP tool '+name, risk_level:permit.level,permission_level:permit.level,
      timeout:this.get('server',server_id).timeout,supported_platforms:['win32','linux','darwin'],approval_required:true,
      binding:{server_id,server_identity:state.identity,connection_generation:state.generation,
        schema_hash:row.schema_hash,permission_revision:permit.revision}};
  }
  async call({ taskId,name,args,binding,signal,check,progress }) {
    const definition=this.definition(name);
    if(!definition||hash(definition.binding)!==hash(binding)||!definition.validate(args)) throw fail('mcp_binding_changed');
    if(Buffer.byteLength(JSON.stringify(args))>16000) throw fail('mcp_arguments_too_large');
    check();
    const started=Date.now();
    let status='failed';
    try {
      const state=this.connections.get(definition.server_id);
      const result=await state.client.call(definition.original_tool_name,args,signal,progress);
      if(definition.validateOutput&&!definition.validateOutput(result.structuredContent)) throw fail('mcp_invalid_result');
      check();
      if(hash(this.definition(name)?.binding ?? null)!==hash(binding)) throw fail('mcp_binding_changed');
      status='completed';
      return result;
    } finally {
      this.store.transaction(()=>{
        this.store.db.run('INSERT INTO mcp_execution_events(task_id,tool,status,duration_ms,at,permission,argument_count) VALUES(?,?,?,?,?,?,?)',
          [taskId,name,status,Date.now()-started,Date.now(),definition.risk_level,Object.keys(args).length]);
        this.store.db.run('DELETE FROM mcp_execution_events WHERE seq<=(SELECT max(seq)-500 FROM mcp_execution_events)');
      });
    }
  }
  history() { return this.store.db.all('SELECT task_id,tool,status,duration_ms,at,permission,argument_count FROM mcp_execution_events ORDER BY seq DESC LIMIT 60'); }
  async autoStart() {
    for(const row of this.list('server').filter(item=>item.enabled&&item.auto_start&&item.confirmed).slice(0,8))
      if(!this.closing) await this.start(row.id,null,{automatic:true}).catch(()=>{});
  }
  async close() { this.closing=true;await Promise.allSettled([...this.connections.keys()].map(id=>this.stop(id))); }
}
module.exports={Ecosystem};
