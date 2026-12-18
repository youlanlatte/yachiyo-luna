const Ajv=require('ajv');
const { fail }=require('../agent/files');
const { definitions,validatePlan }=require('../agent/registry');
const { hash,schemaOf }=require('./catalog');

const ajv=new Ajv({strict:true});
const idPattern=/^[a-z0-9][a-z0-9_-]{0,47}$/;
const emptySchema={type:'object',properties:{},additionalProperties:false};
const toolPattern=/^(?:mcp\.[a-z0-9-]{1,18}\.[A-Za-z0-9_-]{1,40}|[a-z_]{1,40})$/;
function id(value) {
  if(typeof value!=='string'||!idPattern.test(value)) throw fail('invalid_ecosystem_id');
  return value;
}
function str(value,max,optional=false) {
  if(optional&&value===undefined) return '';
  if(typeof value!=='string'||(!optional&&!value.trim())||value.length>max||value.includes('\0')) throw fail('invalid_manifest');
  return value.trim();
}
function selection(list,pattern,max) {
  if(!Array.isArray(list)||list.length>max||new Set(list).size!==list.length||
    list.some(value=>typeof value!=='string'||!pattern.test(value))) throw fail('invalid_manifest');
  return list;
}
function schema(input=emptySchema) {
  if(input?.type!=='object'||Buffer.byteLength(JSON.stringify(input))>12000) throw fail('invalid_input_schema');
  try {const clean=schemaOf(input);ajv.compile(clean);return clean;}
  catch {throw fail('invalid_input_schema');}
}
function validateInputs(input,model) {
  if(!input||Array.isArray(input)||typeof input!=='object'||Buffer.byteLength(JSON.stringify(input))>16000||
    !ajv.validate(model,input)) throw fail('invalid_inputs');
  return input;
}
function manifest(input,previous) {
  if(!input||typeof input!=='object'||Array.isArray(input)) throw fail('invalid_manifest');
  if(previous&&input.expected_hash!==previous.content_hash) throw fail('manifest_changed');
  const version=str(input.version,40);
  if(!/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(version)) throw fail('invalid_manifest_version');
  return {id:id(input.id),version,name:str(input.name,80),description:str(input.description,500,true),
    source:str(input.source,160,true)||'local',created_at:previous?.created_at ?? Date.now(),updated_at:Date.now()};
}
function expand(steps,params,preview=false) {
  return steps.map(step=>{
    if(!step||typeof step!=='object'||Array.isArray(step)) throw fail('invalid_plan');
    return {...step,arguments:fill(step.arguments,params,preview)};
  });
}
function fill(value,params,preview=false) {
  if(Array.isArray(value)) return value.map(item=>fill(item,params,preview));
  if(value&&typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,fill(item,params,preview)]));
  const match=typeof value==='string' && /^\{\{([a-zA-Z0-9_-]{1,40})\}\}$/.exec(value);
  if(!match) return value;
  if(!Object.hasOwn(params,match[1])) throw fail(preview?'workflow_placeholder_unknown':'workflow_parameter_missing');
  return params[match[1]];
}

class Extensions {
  constructor(ecosystem,agent) {Object.assign(this,{ecosystem,agent});}
  skillSave(input) {
    const previous=this.ecosystem.get('skill',id(input?.id));
    const common=manifest(input,previous);
    if(Object.keys(input).some(key=>!['id','version','name','description','source','expected_hash','scenario','tools','input_schema','output',
      'instructions','external_dependencies','enabled','created_at','updated_at','content_hash'].includes(key))) throw fail('invalid_manifest');
    const spec={id:common.id,version:common.version,name:common.name,description:common.description,source:common.source,
      scenario:str(input.scenario,350,true),tools:selection(input.tools,toolPattern,16),
      input_schema:schema(input.input_schema),output:str(input.output,600,true),instructions:str(input.instructions,3600),
      external_dependencies:selection(input.external_dependencies ?? [],/^[\w .:/-]{1,120}$/,12)};
    const content_hash=hash(spec);
    return this.ecosystem.put('skill',common.id,{...common,...spec,content_hash,enabled:previous?.enabled===true&&previous.content_hash===content_hash});
  }
  skillStatus(row) {
    return {...row,active:row.enabled&&this.ecosystem.memberEnabled('skills',row.id), dependencies:row.tools.map(name=>({
      name,available:!!(definitions.get(name)||this.ecosystem.definition(name))
    }))};
  }
  enableSkill(key,enabled) {
    const row=this.ecosystem.get('skill',id(key));
    if(!row||typeof enabled!=='boolean') throw fail('skill_unavailable');
    if(enabled&&this.skillStatus(row).dependencies.some(item=>!item.available)) throw fail('skill_dependency_unavailable');
    return this.ecosystem.put('skill',key,{...row,enabled,updated_at:Date.now()});
  }
  recommendations(query) {
    const terms=new Set(str(query,500).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
    return this.ecosystem.list('skill').map(row=>this.skillStatus(row)).filter(row=>row.active&&row.dependencies.every(item=>item.available))
      .map(row=>({id:row.id,name:row.name,version:row.version,matches:[...terms].filter(term=>
        [row.name,row.scenario,row.description].some(value=>value.toLowerCase().includes(term)))}))
      .filter(row=>row.matches.length).sort((a,b)=>b.matches.length-a.matches.length).slice(0,5);
  }
  pluginStatus(row) {
    return {...row,servers:row.servers.map(key=>this.ecosystem.servers().find(server=>server.id===key)
      ? (({id,status,lastError})=>({id,status,lastError}))(this.ecosystem.servers().find(server=>server.id===key))
      : {id:key,status:'missing'}),skills:row.skills.map(key=>({id:key,enabled:this.ecosystem.get('skill',key)?.enabled ?? null})),
      permissions:this.ecosystem.tools().filter(tool=>row.servers.includes(tool.server_id)).map(({name,permission_level,enabled})=>({name,permission_level,enabled}))};
  }
  async pluginSave(input) {
    const previous=this.ecosystem.get('plugin',id(input?.id));
    const common=manifest(input,previous);
    const servers=selection(input.servers ?? [],/^[a-z0-9-]{1,18}$/,16);
    const skills=selection(input.skills ?? [],idPattern,16);
    if(!servers.length&&!skills.length) throw fail('invalid_manifest');
    if(this.ecosystem.list('plugin').some(other=>other.id!==common.id&&
      (other.servers.some(key=>servers.includes(key))||other.skills.some(key=>skills.includes(key))))) throw fail('plugin_dependency_claimed');
    if(servers.some(key=>!this.ecosystem.get('server',key))||skills.some(key=>!this.ecosystem.get('skill',key))) throw fail('plugin_dependency_unavailable');
    const row=this.ecosystem.put('plugin',common.id,{...common,servers,skills,enabled:false,content_hash:hash([common.version,servers,skills])});
    await Promise.all(servers.map(key=>this.ecosystem.stop(key)));
    return this.pluginStatus(row);
  }
  async pluginEnable(key,enabled) {
    const row=this.ecosystem.get('plugin',id(key));
    if(!row||typeof enabled!=='boolean') throw fail('plugin_unavailable');
    if(enabled&&(row.servers.some(key=>!this.ecosystem.get('server',key))||row.skills.some(key=>!this.ecosystem.get('skill',key))))
      throw fail('plugin_dependency_unavailable');
    const updated=this.ecosystem.put('plugin',key,{...row,enabled,updated_at:Date.now()});
    if(!enabled) await Promise.all(row.servers.map(server=>this.ecosystem.stop(server)));
    return this.pluginStatus(updated);
  }
  async pluginRemove(key) {
    const row=this.ecosystem.get('plugin',id(key));
    if(!row||row.enabled) throw fail('disable_plugin_first');
    // A disabled group must not implicitly activate former members on removal.
    for(const server of row.servers) {
      const entry=this.ecosystem.get('server',server);
      if(entry) this.ecosystem.put('server',server,{...entry,enabled:false,confirmed:null});
    }
    for(const skill of row.skills) if(this.ecosystem.get('skill',skill)) this.enableSkill(skill,false);
    return this.ecosystem.remove('plugin',key);
  }
  lookup(name) {return definitions.get(name)||this.ecosystem.definition(name);}
  async workflowSave(input) {
    const previous=this.ecosystem.get('workflow',id(input?.id));
    const common=manifest(input,previous), input_schema=schema(input.input_schema);
    let source=input.steps;
    if(input.from_task) {
      const task=await this.agent.store.get(input.from_task);
      if(task.status!=='completed'||input.steps!==undefined) throw fail('workflow_task_incomplete');
      source=task.plan.map(({risk_level,approval_required,...step})=>step);
    }
    if(!Array.isArray(source)||Buffer.byteLength(JSON.stringify(source))>60000) throw fail('invalid_plan');
    const example_inputs=validateInputs(input.example_inputs ?? {},input_schema);
    const preview=expand(source,example_inputs,true);
    const analyzed=validatePlan(preview,{maxSteps:20,maxCalls:20,writes:true,desktop:true},{shareFiles:true},name=>this.lookup(name));
    const tool_references=[...new Set(analyzed.map(step=>step.tool_name))].map(name=>{
      const tool=this.lookup(name);
      return {name,schema_hash:tool.schema_hash ?? hash(tool.input_schema),permission:tool.risk_level};
    });
    const sealed=await this.agent.store.seal({steps:source,example_inputs});
    if(this.ecosystem.get('workflow',common.id)?.content_hash!==previous?.content_hash) throw fail('manifest_changed');
    const row=this.ecosystem.put('workflow',common.id,{...common,input_schema,tool_references,sealed,
      required_permissions:[...new Set(tool_references.map(item=>item.permission))],content_hash:hash([common.version,source,input_schema,tool_references,example_inputs])});
    return this.workflowPublic(row);
  }
  workflowPublic(row) {const {sealed,...rest}=row;return rest;}
  async workflowExport(key) {
    const row=this.ecosystem.get('workflow',id(key));
    if(!row) throw fail('workflow_unavailable');
    return {...this.workflowPublic(row),...await this.agent.store.open(row.sealed)};
  }
  async workflowRun(key,input,requestKey,preview=false) {
    const row=this.ecosystem.get('workflow',id(key));
    if(!row) throw fail('workflow_unavailable');
    for(const ref of row.tool_references) {
      const tool=this.lookup(ref.name);
      if(!tool||(tool.schema_hash ?? hash(tool.input_schema))!==ref.schema_hash||tool.risk_level!==ref.permission)
        throw fail('workflow_tool_changed');
    }
    const config=this.agent.config();
    const {steps}=await this.agent.store.open(row.sealed);
    const plan=expand(steps,validateInputs(input.parameters ?? {},row.input_schema));
    const task={title:row.name,description:row.description||row.name,root:input.root,session_id:input.session_id ?? null,
      shareFiles:input.shareFiles===true,plan,
      mcpTools:row.tool_references.filter(ref=>ref.name.startsWith('mcp.')).map(ref=>ref.name)};
    if(preview) {
      if(!config.roots.some(root=>root.path===input.root)) throw fail('root_not_authorized');
      return validatePlan(plan,config,task,name=>{
        const tool=this.lookup(name),ref=row.tool_references.find(item=>item.name===name);
        return tool&&ref&&(tool.schema_hash ?? hash(tool.input_schema))===ref.schema_hash&&tool.risk_level===ref.permission ? tool : null;
      });
    }
    return this.agent.create(task,requestKey,{id:key,version:row.version,hash:row.content_hash,tools:row.tool_references});
  }
}
module.exports={Extensions,validateInputs,id};
