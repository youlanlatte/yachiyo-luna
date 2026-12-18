const { fail } = require('../runtime/agent/files');
const { toolRegistry } = require('../runtime/agent/registry');
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function registerAgentApi(app,local,runtime,scheduler) {
  const handler = (method,route,run) => app[method]('/api/agent'+route,local,async (req,res)=>{
    res.set('Cache-Control','no-store');
    try {
      if (!runtime) throw fail('agent_unavailable');
      const id = req.params.id;
      if (id && !validId.test(id)) throw fail('invalid_id');
      res.json({ ok:true,data:await run(req,id) });
    } catch (error) {
      const code = typeof error.code==='string' && /^[a-z_]+$/.test(error.code) ? error.code : 'agent_operation_failed';
      res.status(['task_missing','schedule_missing'].includes(code) ? 404 : ['task_changed','task_busy','approval_invalid'].includes(code) ? 409
        : code==='agent_unavailable' ? 503 : 400).json({ ok:false,error:code });
    }
  });
  handler('get','/status',()=>({ config:runtime.store.config(), counts:runtime.store.counts(), active:runtime.running.size, tools:toolRegistry.list() }));
  handler('put','/settings',req=>runtime.configure(req.body?.config));
  handler('get','/tasks',()=>runtime.store.list());
  handler('post','/tasks',req=>runtime.create(req.body ?? {},req.get('Idempotency-Key')));
  handler('get','/tasks/:id',async (_,id)=>({ ...await runtime.store.get(id),history:runtime.store.history(id) }));
  handler('delete','/tasks/:id',(req,id)=>{ if(req.body?.confirm!==true)throw fail('confirmation_required'); return {removed:runtime.store.remove(id)}; });
  handler('get','/approvals',()=>runtime.store.list().filter(task=>task.status==='awaiting_approval'));
  handler('post','/tasks/:id/approve',(req,id)=>runtime.approve(id,req.body ?? {}));
  for (const action of ['plan','pause','resume','retry','cancel','deny','revoke'])
    handler('post','/tasks/:id/'+action,(_,id)=>runtime.command(id,action));
  handler('post','/tasks/:id/suggest-memory',(_,id)=>runtime.suggest(id));
  handler('get','/schedules',()=>scheduler.list());
  handler('get','/schedules/:id',(_,id)=>scheduler.get(id) ? { ...scheduler.get(id),history:scheduler.history(id) } : null);
  handler('post','/schedules',req=>scheduler.save(req.body ?? {}));
  handler('patch','/schedules/:id',(req,id)=>scheduler.save(req.body ?? {},id));
  handler('delete','/schedules/:id',(_,id)=>({ removed:scheduler.remove(id) }));
}
module.exports = { registerAgentApi };
