const { fail }=require('../runtime/agent/files');
const { id }=require('../runtime/ecosystem/extensions');

function registerEcosystemApi(app,local,ecosystem,extensions) {
  const register=(method,route,run)=>app[method]('/api/ecosystem'+route,local,async(req,res)=>{
    res.set('Cache-Control','no-store');
    try {
      if(!ecosystem) throw fail('ecosystem_unavailable');
      if(req.params.id) id(req.params.id);
      if(req.params.name && !/^mcp\.[a-z0-9-]{1,18}\.[A-Za-z0-9_-]{1,40}$/.test(req.params.name)) throw fail('invalid_ecosystem_id');
      if(!['GET','HEAD'].includes(req.method)&&!req.is('application/json')) throw fail('ecosystem_json_required');
      const value=await run(req,req.body ?? {});
      res.json({ok:true,data:value ?? null});
    } catch(error) {
      const code=typeof error.code==='string'&&/^[a-z_]{1,60}$/.test(error.code)?error.code:'ecosystem_request_failed';
      res.status(code==='ecosystem_unavailable'?503:code.includes('changed')?409:400).json({ok:false,error:code});
    }
  });
  register('get','/status',()=>{
    const servers=ecosystem.servers(), recent=ecosystem.history();
    return {connected:servers.filter(server=>server.status==='connected').length,
      toolCount:ecosystem.tools().filter(tool=>tool.enabled).length,
      skillCount:ecosystem.list('skill').filter(row=>extensions.skillStatus(row).active).length,
      pending:extensions.agent.store.list().filter(row=>row.status==='awaiting_approval').length,
      errors:servers.filter(server=>server.lastError).map(({id,lastError})=>({id,lastError})),
      recent,successRate:recent.length?recent.filter(row=>row.status==='completed').length/recent.length:null,
      limits:{servers:8,requestsPerServer:4,resultBytes:24000,restartPolicy:'manual'}};
  });
  register('get','/servers',()=>ecosystem.servers());
  register('put','/servers/:id',(req,body)=>ecosystem.saveServer(req.params.id,body));
  register('post','/servers/:id/preview',req=>ecosystem.preview(req.params.id));
  register('post','/servers/:id/start',(req,body)=>ecosystem.start(req.params.id,body.nonce));
  register('post','/servers/:id/stop',req=>ecosystem.stop(req.params.id));
  register('delete','/servers/:id',(req,body)=>{
    if(body.confirm!==true) throw fail('confirmation_required');
    return ecosystem.uninstall(req.params.id);
  });
  register('get','/tools',req=>ecosystem.tools().filter(tool=>
    (!req.query.server||tool.server_id===req.query.server)&&(!req.query.level||tool.permission_level===req.query.level)&&
    (!req.query.category||tool.category===req.query.category)&&
    (typeof req.query.q!=='string'||(tool.name+' '+tool.description).toLowerCase().includes(req.query.q.slice(0,100).toLowerCase()))));
  register('put','/tools/:name',(req,body)=>ecosystem.permission(req.params.name,body));
  register('get','/skills',()=>ecosystem.list('skill').map(row=>extensions.skillStatus(row)));
  register('get','/skills/recommend',req=>extensions.recommendations(req.query.q));
  register('get','/skills/:id/export',req=>ecosystem.get('skill',req.params.id));
  register('post','/skills',(_,body)=>extensions.skillSave(body));
  register('put','/skills/:id/enabled',(req,body)=>extensions.enableSkill(req.params.id,body.enabled));
  register('delete','/skills/:id',(req,body)=>{
    if(body.confirm!==true)throw fail('confirmation_required');
    return ecosystem.remove('skill',req.params.id);
  });
  register('get','/plugins',()=>ecosystem.list('plugin').map(row=>extensions.pluginStatus(row)));
  register('post','/plugins',(_,body)=>extensions.pluginSave(body));
  register('put','/plugins/:id/enabled',(req,body)=>extensions.pluginEnable(req.params.id,body.enabled));
  register('delete','/plugins/:id',(req,body)=>{
    if(body.confirm!==true) throw fail('confirmation_required');
    return extensions.pluginRemove(req.params.id);
  });
  register('get','/workflows',()=>ecosystem.list('workflow').map(row=>extensions.workflowPublic(row)));
  register('post','/workflows',(_,body)=>extensions.workflowSave(body));
  register('delete','/workflows/:id',(req,body)=>{
    if(body.confirm!==true)throw fail('confirmation_required');
    return ecosystem.remove('workflow',req.params.id);
  });
  register('get','/workflows/:id/export',req=>extensions.workflowExport(req.params.id));
  register('get','/workflows/:id/history',req=>ecosystem.store.db.all(
    'SELECT id,status,created_at,updated_at FROM agent_tasks WHERE workflow_id=? ORDER BY created_at DESC LIMIT 40',[req.params.id]));
  register('post','/workflows/:id/preview',(req,body)=>extensions.workflowRun(req.params.id,body,null,true));
  register('post','/workflows/:id/run',(req,body)=>extensions.workflowRun(req.params.id,body,req.get('Idempotency-Key')));
}
module.exports={registerEcosystemApi};
