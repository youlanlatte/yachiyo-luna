const Ajv = require('ajv');
const { ToolExecutor } = require('../executor/toolExecutor');
const files = require('./files');
const { hash }=require('../ecosystem/catalog');

const levels = Object.freeze({ read:'READ_ONLY',create:'REVERSIBLE_WRITE',modify:'MODIFY_EXISTING',
  remove:'DESTRUCTIVE',external:'EXTERNAL_SIDE_EFFECT' });
const name = { type:'string',minLength:1,maxLength:240 };
const content = { type:'string',maxLength:32768 };
const stepRef = { type:'string',pattern:'^[a-z][a-z0-9_-]{0,31}$' };
function schema(properties,required) { return { type:'object',additionalProperties:false,properties,required }; }

const entries = {
  fs_list_directory:['List one directory',levels.read,schema({ path:name },['path'])],
  fs_read_file:['Read an allowed UTF-8 file',levels.read,schema({ path:name },['path'])],
  fs_search_files:['Search names within one directory',levels.read,schema({ path:name,query:{type:'string',minLength:2,maxLength:60} },['path','query'])],
  fs_get_metadata:['Read size and modification time',levels.read,schema({ path:name },['path'])],
  compose_report:['Summarize completed file reads using the explicitly authorized local or remote LLM',levels.read,
    schema({ instruction:{ type:'string',minLength:1,maxLength:500 } },['instruction'])],
  fs_create_file:['Create a new UTF-8 file with an approved preview',levels.create,schema({ path:name,text:content,from_step:stepRef },['path'])],
  fs_write_file:['Replace a text file using an approved diff and encrypted backup',levels.modify,schema({ path:name,text:content,from_step:stepRef },['path'])],
  fs_copy_file:['Copy a text file to a new path',levels.create,schema({ path:name,destination:name },['path','destination'])],
  fs_move_file:['Move a text file to a new path',levels.remove,schema({ path:name,destination:name },['path','destination'])],
  fs_delete_file:['Delete one approved text file with an encrypted backup',levels.remove,schema({ path:name },['path'])],
  app_list_available:['List the curated Electron desktop application actions',levels.read,schema({},[])],
  app_open:['Open the Windows system text editor',levels.external,schema({ app:{enum:['notepad']} },['app'])],
  app_open_file:['Open an approved UTF-8 file through the OS association',levels.external,schema({ path:name },['path'])]
};
const ajv = new Ajv();
const definitions = new Map(Object.entries(entries).map(([name,[description,permission_level,input_schema]])=>[name,{
  name,description,permission_level,input_schema,timeout:10000,cancellable:true,
  idempotent:permission_level===levels.read,risk_level:permission_level,
  supported_platforms:name==='app_open' ? ['win32'] : ['win32','linux','darwin'],
  validate:ajv.compile(input_schema)
}]));
const toolRegistry = {
  get(name) {
    const def = definitions.get(name);
    return def && { ...def,run:async(args,context)=>JSON.stringify(await context.agentInvocation.run(name,args)) };
  },
  list() { return [...definitions.values()].map(({validate,...def})=>def); }
};
const executor = new ToolExecutor(toolRegistry,{ policy:{ allow:[...definitions.keys()],deny:[] } });

function validatePlan(plan,config,task,lookup=name=>definitions.get(name)) {
  if (!Array.isArray(plan) || !plan.length || plan.length>Math.min(config.maxSteps,config.maxCalls)) throw files.fail('invalid_plan');
  const found = new Set(), externalCalls=new Set();
  return plan.map(step => {
    if (!step || typeof step!=='object' || Object.keys(step).some(key=>!['step_id','description','tool_name','arguments','expected_result','dependencies','when'].includes(key)) ||
        typeof step.step_id!=='string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(step.step_id) || found.has(step.step_id) ||
        typeof step.description!=='string' || !step.description.trim() || step.description.length>180 ||
        typeof step.expected_result!=='string' || !step.expected_result.trim() || step.expected_result.length>180 ||
        !Array.isArray(step.dependencies) || step.dependencies.some(dep=>!found.has(dep)) ||
        new Set(step.dependencies).size!==step.dependencies.length) throw files.fail('invalid_plan');
    const tool = lookup(step.tool_name);
    if (!tool || !tool.supported_platforms.includes(process.platform) || !tool.validate(step.arguments)) throw files.fail('invalid_tool');
    const args = step.arguments;
    if(tool.binding) {
      const call=hash([tool.name,args]);
      if(externalCalls.has(call)) throw files.fail('mcp_duplicate_call');
      if(Buffer.byteLength(JSON.stringify(args))>16000) throw files.fail('mcp_arguments_too_large');
      externalCalls.add(call);
    }
    if (!tool.binding && Object.hasOwn(args,'path')) files.relative(args.path,['fs_list_directory','fs_search_files'].includes(step.tool_name));
    if (!tool.binding && args.destination) files.relative(args.destination);
    if (tool.binding ? tool.permission_level!==levels.read && !config.writes :
      tool.permission_level===levels.external ? !config.desktop : tool.permission_level!==levels.read && !config.writes)
      throw files.fail('tool_disabled');
    if (step.tool_name==='compose_report' && (!task.shareFiles || !step.dependencies.length)) throw files.fail('sharing_not_authorized');
    if (['fs_create_file','fs_write_file'].includes(step.tool_name) &&
        (Object.hasOwn(args,'text')===Object.hasOwn(args,'from_step') || (args.from_step && !step.dependencies.includes(args.from_step)))) throw files.fail('invalid_plan');
    if (step.when !== undefined && (!step.when || typeof step.when!=='object' ||
        Object.keys(step.when).some(key=>!['step','has_items'].includes(key)) ||
        !step.dependencies.includes(step.when.step) || typeof step.when.has_items!=='boolean')) throw files.fail('invalid_condition');
    found.add(step.step_id);
    return { ...step,risk_level:tool.risk_level,approval_required:!!tool.binding || tool.permission_level!==levels.read };
  });
}
module.exports = { toolRegistry, definitions, executor, levels, validatePlan };
