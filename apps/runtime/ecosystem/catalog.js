const Ajv = require('ajv');
const { digest, fail } = require('../agent/files');
const namePattern=/^[A-Za-z0-9_-]{1,40}$/;
const ajv=new Ajv({strict:true,allErrors:false});
function canonical(value) {
  return Array.isArray(value)?value.map(canonical):value && typeof value==='object'?
    Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
}
const hash=value=>digest(JSON.stringify(canonical(value)));

function schemaOf(schema,depth=0) {
  if (!schema || typeof schema!=='object' || Array.isArray(schema) || depth>4) throw fail('mcp_schema_unsupported');
  const common=['type','title','description','enum'];
  const types={object:['properties','required','additionalProperties'],array:['items','minItems','maxItems'],
    string:['minLength','maxLength'],integer:['minimum','maximum'],number:['minimum','maximum'],boolean:[]};
  if (!Object.hasOwn(types,schema.type) || Object.keys(schema).some(key=>!common.includes(key)&&!types[schema.type].includes(key)))
    throw fail('mcp_schema_unsupported');
  const result={type:schema.type};
  if (schema.enum!==undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length>40 || schema.enum.some(value=>
      !['string','number','boolean'].includes(typeof value) || (typeof value==='string' && value.length>1024)))
      throw fail('mcp_schema_unsupported');
    result.enum=schema.enum;
  }
  if (schema.type==='object') {
    if (schema.additionalProperties!==undefined && typeof schema.additionalProperties!=='boolean') throw fail('mcp_schema_unsupported');
    if (schema.properties!==undefined && (!schema.properties || typeof schema.properties!=='object' || Array.isArray(schema.properties)))
      throw fail('mcp_schema_unsupported');
    const props=Object.entries(schema.properties ?? {});
    if (props.length>24 || props.some(([key])=>!namePattern.test(key)||['__proto__','constructor','prototype'].includes(key)))
      throw fail('mcp_schema_unsupported');
    result.properties=Object.fromEntries(props.map(([key,value])=>[key,schemaOf(value,depth+1)]));
    result.additionalProperties=false;
    if (schema.required!==undefined) {
      if (!Array.isArray(schema.required)||schema.required.some(key=>!Object.hasOwn(result.properties,key))) throw fail('mcp_schema_unsupported');
      result.required=schema.required;
    }
  } else if (schema.type==='array') {
    result.items=schemaOf(schema.items,depth+1);
    result.minItems=schema.minItems ?? 0;
    result.maxItems=Math.min(schema.maxItems ?? 30,30);
  } else if (schema.type==='string') {
    result.minLength=schema.minLength ?? 0;
    result.maxLength=Math.min(schema.maxLength ?? 4000,4000);
  } else if (['integer','number'].includes(schema.type)) {
    result.minimum=schema.minimum ?? -1000000000000;
    result.maximum=schema.maximum ?? 1000000000000;
  }
  for (const key of ['minItems','maxItems','minLength','maxLength','minimum','maximum']) {
    if (schema[key]!==undefined && !Number.isFinite(schema[key])) throw fail('mcp_schema_unsupported');
  }
  if (result.minItems>result.maxItems || result.minLength>result.maxLength || result.minimum>result.maximum)
    throw fail('mcp_schema_unsupported');
  return result;
}

function catalog(rows, serverId) {
  const tools=new Map(), names=new Set();
  for (const row of rows) {
    if (typeof row?.name!=='string'||!namePattern.test(row.name)||names.has(row.name)) throw fail('mcp_invalid_tool_name');
    names.add(row.name);
    const name='mcp.'+serverId+'.'+row.name;
    const base={name,server_id:serverId,original_tool_name:row.name,
      description:typeof row.description==='string'?row.description.slice(0,1500):'',
      annotations:Object.fromEntries(['readOnlyHint','destructiveHint','idempotentHint','openWorldHint']
        .filter(key=>typeof row.annotations?.[key]==='boolean').map(key=>[key,row.annotations[key]]))};
    try {
      if (Buffer.byteLength(JSON.stringify(row.inputSchema) ?? '')>16000 || row.inputSchema?.type!=='object') throw fail('mcp_schema_unsupported');
      const input_schema=schemaOf(row.inputSchema);
      let output_schema,validateOutput;
      if(row.outputSchema!==undefined) {
        if(row.outputSchema?.type!=='object'||Buffer.byteLength(JSON.stringify(row.outputSchema))>16000) throw fail('mcp_schema_unsupported');
        output_schema=schemaOf(row.outputSchema);
        validateOutput=ajv.compile(output_schema);
      }
      const schema_hash=hash(output_schema ? [row.inputSchema,row.outputSchema] : row.inputSchema);
      tools.set(name,{...base,input_schema,output_schema,schema_hash,compatible:true,validate:ajv.compile(input_schema),validateOutput});
    } catch {
      tools.set(name,{...base,compatible:false,error:'mcp_schema_unsupported'});
    }
  }
  return tools;
}
module.exports={catalog,schemaOf,hash,namePattern};
