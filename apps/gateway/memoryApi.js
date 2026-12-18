const policy = require('../runtime/memory/policy');
const { maxRows } = require('../runtime/memory/store');
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const draftKeys = ['content','summary','category','scope','owner','key','expires_at','importance'];

function installMemoryApi(app, localOnly, engine) {
  const base = '/api/memory';
  const route = (method,url,handle) => app[method](base+url, localOnly, async (req,res) => {
    res.set('Cache-Control','no-store');
    if (!engine) return res.status(503).json({ ok:false,error:'memory_unavailable' });
    try {
      const data = await handle(req);
      if (data === null) return res.status(404).json({ ok:false,error:'memory_not_found' });
      res.json({ ok:true,data });
    } catch (error) {
      const code = /^[a-z_]+$/.test(error?.message ?? '') ? error.message : 'memory_unavailable';
      res.status(error instanceof TypeError ? (code === 'memory_changed' ? 409 : 400) : 503).json({ ok:false,error:code });
    }
  });
  const store = engine?.store;
  const requireId = value => {
    if (typeof value !== 'string' || !idPattern.test(value)) throw new TypeError('invalid_memory_id');
    return value;
  };
  function draft(value) {
    if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).some(key => !draftKeys.includes(key)))
      throw new TypeError('invalid_memory');
    return value;
  }
  const num = (value,fallback,max,min = 0) => {
    if (value === undefined) return fallback;
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('invalid_memory_query');
    return n;
  };
  async function list(req, requireQuery = false) {
    const query = req.query.q === undefined ? '' : req.query.q;
    const category = req.query.category;
    const sort = req.query.sort ?? 'desc';
    if (!['asc','desc'].includes(sort) || typeof query !== 'string' || query.length > 240 || (requireQuery && !query.trim()) ||
        (category !== undefined && !policy.categories.includes(category))) throw new TypeError('invalid_memory_query');
    return { items:await store.list({ query,category,sort,limit:num(req.query.limit,25,50,1),offset:num(req.query.offset,0,maxRows) }) };
  }

  route('get','/status',async () => {
    let encrypted = false;
    try { await store.key(); encrypted = true; } catch { /* Platform key unavailable. */ }
    return { config:store.getSettings(), encrypted, ...store.stats(), metrics:{ ...engine.metrics } };
  });
  route('put','/settings',req => store.setSettings(req.body?.config));
  route('post','/reset-settings',() => store.setSettings(policy.defaults));
  route('put','/session-project',req => { store.assignProject(req.body?.sessionId,req.body?.project ?? null); return { saved:true }; });
  route('get','',list);
  route('get','/list',list);
  route('get','/search',req => list(req,true));
  route('post','',req => store.add(draft(req.body),{ status:'active',user_confirmed:true }));
  route('post','/confirm',req => store.confirm(requireId(req.body?.id),req.body?.revision,
    req.body?.supersede == null ? null : requireId(req.body.supersede)));
  route('post','/export',async req => {
    if (req.body?.confirm !== true) throw new TypeError('confirmation_required');
    const records = [];
    for (let offset=0;offset<maxRows;offset+=50) {
      const rows = await store.list({ offset,limit:50 });
      records.push(...rows.filter(row => !['expired','superseded'].includes(row.status)).map(row =>
        Object.fromEntries(draftKeys.map(key => [key,row[key]]))));
      if (rows.length < 50) break;
    }
    return { version:1,records };
  });
  route('post','/import',async req => {
    const { version, records } = req.body ?? {};
    if (version !== 1 || !Array.isArray(records) || !records.length || records.length > maxRows) throw new TypeError('invalid_memory_import');
    return { items:await store.restore(records.map(draft)) };
  });
  route('post','/delete',req => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || req.body.confirm !== true) throw new TypeError('confirmation_required');
    return { removed:store.remove(ids.map(requireId)) };
  });
  route('delete','/all',req => {
    if (req.body?.confirm !== 'DELETE ALL MEMORIES') throw new TypeError('confirmation_required');
    return { removed:store.remove() };
  });
  route('get','/:id',req => store.details(requireId(req.params.id),true));
  route('patch','/:id',req => store.edit(requireId(req.params.id),req.body?.revision,draft(req.body?.draft)));
  route('delete','/:id',req => ({ removed:store.remove([requireId(req.params.id)]) }));
}
module.exports = { installMemoryApi };
