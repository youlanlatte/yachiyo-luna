const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { fail } = require('../agent/files');

const version = '2025-06-18';
const frameLimit = 128 * 1024;

class StdioTransport extends EventEmitter {
  constructor(config, environment) {
    super();
    this.closed = false;
    this.buffer = Buffer.alloc(0);
    this.child = spawn(config.command, config.args, { cwd:config.cwd, env:environment,
      shell:false, windowsHide:true, stdio:['pipe','pipe','pipe'] });
    this.exited = new Promise(resolve=>this.child.once('close',resolve));
    this.child.stderr.resume();
    this.child.stdin.on('error',()=>this.terminate('mcp_disconnected'));
    this.child.on('error',()=>this.terminate('mcp_spawn_failed'));
    this.child.on('exit',()=>this.terminate('mcp_disconnected'));
    this.child.stdout.on('data',data=>this.read(data));
  }
  read(data) {
    if (this.closed) return;
    let offset = 0;
    while (offset < data.length) {
      const newline = data.indexOf(10,offset);
      const stop = newline < 0 ? data.length : newline;
      if (this.buffer.length + stop-offset > frameLimit) return this.terminate('mcp_frame_too_large');
      this.buffer = Buffer.concat([this.buffer,data.subarray(offset,stop)]);
      if (newline < 0) break;
      try { this.emit('message',JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(this.buffer))); }
      catch { return this.terminate('mcp_invalid_frame'); }
      this.buffer = Buffer.alloc(0);
      offset = stop+1;
      if (this.closed) break;
    }
  }
  write(message) {
    if (this.closed) throw fail('mcp_disconnected');
    this.child.stdin.write(JSON.stringify(message)+'\n');
  }
  terminate(code) {
    if (this.closed) return;
    this.closed = true;
    this.child.stdin.end();
    if (this.child.exitCode===null) this.child.kill();
    this.emit('disconnect',code);
  }
  async close() {
    if (!this.closed) {
      this.closed = true;
      this.emit('disconnect','mcp_disconnected');
      this.child.stdin.end();
    }
    let timer;
    try {
      await Promise.race([this.exited,new Promise(resolve=>{
        timer=setTimeout(()=>{ this.child.kill('SIGKILL'); resolve(); },400);
      })]);
    } finally { clearTimeout(timer); }
  }
}

class McpClient extends EventEmitter {
  constructor(transport, timeout) {
    super();
    Object.assign(this,{ transport,timeout,sequence:0,pending:new Map(),disconnected:false });
    transport.on('message',message=>this.receive(message));
    transport.once('disconnect',code=>{
      this.disconnected=true;
      for (const item of this.pending.values()) item.finish(fail(code));
      this.emit('disconnect',code);
    });
  }
  async initialize() {
    const response=await this.request('initialize',{
      protocolVersion:version, capabilities:{}, clientInfo:{name:'yachiyo-luna',version:require('../../../package.json').version}
    });
    if (response?.protocolVersion!==version || typeof response.capabilities?.tools!=='object' ||
        response.capabilities.tools===null || typeof response.serverInfo?.name!=='string' ||
        typeof response.serverInfo?.version!=='string') throw fail('mcp_incompatible_server');
    this.serverInfo={name:response.serverInfo.name.slice(0,120),version:response.serverInfo.version.slice(0,60)};
    this.capabilities=response.capabilities.tools;
    this.transport.write({jsonrpc:'2.0',method:'notifications/initialized'});
  }
  receive(message) {
    if (!message || message.jsonrpc!=='2.0' || Array.isArray(message)) throw fail('mcp_invalid_frame');
    if (typeof message.method==='string') {
      if (Object.hasOwn(message,'id')) {
        const body=message.method==='ping' ? {result:{}} : {error:{code:-32601,message:'Method not supported'}};
        this.transport.write({jsonrpc:'2.0',id:message.id,...body});
      } else if (message.method==='notifications/tools/list_changed' && this.capabilities?.listChanged) {
        this.emit('toolsChanged');
      } else if (message.method==='notifications/progress' && Number.isFinite(message.params?.progress)) {
        const item=this.pending.get(message.params.progressToken),now=Date.now();
        if(item?.progress&&now-(item.lastProgress ?? -Infinity)>=250) {
          item.lastProgress=now;
          item.progress(message.params.progress,Number.isFinite(message.params.total) ? message.params.total : null);
        }
      }
      return;
    }
    const pending=this.pending.get(message.id);
    if (!pending) return;
    const error=Object.hasOwn(message,'error');
    if (Object.hasOwn(message,'result')===error || (error && (!Number.isInteger(message.error?.code)||typeof message.error?.message!=='string')))
      throw fail('mcp_invalid_frame');
    pending.finish(error ? fail('mcp_rpc_error') : null,message.result);
  }
  request(method,params={}, { signal,progress }={}) {
    if (this.disconnected || this.pending.size>=4 || signal?.aborted)
      return Promise.reject(fail(this.disconnected?'mcp_disconnected':signal?.aborted?'mcp_cancelled':'mcp_busy'));
    const id=++this.sequence;
    return new Promise((resolve,reject)=>{
      const finish=(error,result)=>{
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        if(error) reject(error);
        else resolve(result);
      };
      const cancel=code=>{
        finish(fail(code));
        if (method!=='initialize') {
          try { this.transport.write({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:id}}); }
          catch { /* Disconnected. */ }
        }
      };
      const abort=()=>cancel(signal.reason?.name==='TimeoutError'?'mcp_timeout':'mcp_cancelled');
      const timer=setTimeout(()=>cancel('mcp_timeout'),this.timeout);
      this.pending.set(id,{finish,progress});
      signal?.addEventListener('abort',abort,{once:true});
      try { this.transport.write({jsonrpc:'2.0',id,method,params:progress?{...params,_meta:{progressToken:id}}:params}); }
      catch(error) { finish(error); }
    });
  }
  async list() {
    const tools=[], seen=new Set();
    let cursor;
    for(let page=0;page<5;page++) {
      const response=await this.request('tools/list',cursor?{cursor}:{});
      if (!Array.isArray(response?.tools) || tools.length+response.tools.length>100) throw fail('mcp_catalog_limit');
      tools.push(...response.tools);
      cursor=response.nextCursor;
      if (cursor===undefined) return tools;
      if (typeof cursor!=='string' || !cursor || cursor.length>512 || seen.has(cursor)) throw fail('mcp_invalid_cursor');
      seen.add(cursor);
    }
    throw fail('mcp_catalog_limit');
  }
  async call(name,args,signal,progress) {
    const result=await this.request('tools/call',{name,arguments:args},{signal,progress});
    if (result?.isError===true) throw fail('mcp_tool_error');
    if ((result?.isError!==undefined&&typeof result.isError!=='boolean')||!Array.isArray(result?.content) || result.content.length>24 ||
        (result.structuredContent!==undefined && (!result.structuredContent || typeof result.structuredContent!=='object' ||
         Array.isArray(result.structuredContent)))) throw fail('mcp_invalid_result');
    const content=result.content.map(part=>{
      if (part?.type==='text' && typeof part.text==='string') return {type:'text',text:part.text};
      if (['image','audio','resource_link','resource'].includes(part?.type)) return {type:'unsupported',originalType:part.type};
      throw fail('mcp_invalid_result');
    });
    const safe={untrusted:true,content,structuredContent:result.structuredContent};
    if (Buffer.byteLength(JSON.stringify(safe))>24000) throw fail('mcp_result_too_large');
    return safe;
  }
  close() { return this.transport.close(); }
}
module.exports={McpClient,StdioTransport,version};
