const test = require('node:test');
const assert = require('node:assert/strict');
const { panelBounds, readPanel } = require('../../apps/desktop-live2d/main/rolePanel');
const { quotaView, countdown, duration, sum, series } = require('../../apps/desktop-live2d/renderer/rolePanel');
const { normalizeQuota } = require('../../apps/runtime/quota/quotaSnapshot');

test('panel stays on the clicked display even next to edges and taskbars', () => {
  const work = { x:-1920, y:40, width:1920, height:1040 };
  for (const point of [{x:-1,y:1079},{x:-1920,y:40},{x:-440,y:120}]) {
    const b = panelBounds(point,work);
    assert.ok(b.x >= work.x && b.x+b.width <= 0 && b.y >= work.y && b.y+b.height <= 1080);
  }
});

test('prefers Codex subscription, respects actual window lengths and unknown values', () => {
  const snapshot = normalizeQuota({ rateLimitsByLimitId:{
    other:{ primary:{usedPercent:98,windowDurationMins:300} },
    codex:{ primary:{usedPercent:13,windowDurationMins:10080}, secondary:{windowDurationMins:90} }
  } },{planType:'plus'},0);
  const view = quotaView({status:'available',snapshot});
  assert.equal(view.plan,'plus');
  assert.deepEqual(view.windows.map(w=>w.remainingPercent),[87,null]);
  assert.deepEqual(view.windows.map(w=>duration(w.windowDurationMins)),['每周','90分钟']);
  assert.match(quotaView({status:'stale',snapshot}).message,/过期/);
  for (const status of ['unavailable','unsupported_auth','error']) assert.deepEqual(quotaView({status,snapshot}).windows,[]);
  assert.equal(countdown(null,0),'时间未知');
  assert.equal(countdown('1970-01-01T02:30:00Z',0),'2时30分');
  assert.equal(countdown('1970-01-01T00:00:00Z',1),'待刷新');
});

test('token graph keeps missing dates empty, respects UTC ranges and bounds long histories', () => {
  const day=86400000;
  const rows = [0,4,10].map(i=>({bucket_start:i*day,total_tokens:i,total_tokens_samples:1,codex_usage_records:1}));
  assert.deepEqual(series(rows,7,10*day).map(p=>p.value),[4,null,null,null,null,null,10]);
  assert.equal(series(rows,0,10*day)[0].value,0);
  assert.ok(series(rows,0,1000*day).length <= 32);
  assert.equal(sum(rows,'total_tokens'),14);
  assert.equal(sum([],'total_tokens'),null);
  assert.equal(sum([{...rows[1],codex_usage_records:2}],'total_tokens'),null);
});

test('quota failures leave local metrics available, only manual refresh issues POST', async () => {
  const requests = [];
  const fetcher = async (url, options) => {
    requests.push([url,options.method]);
    if (url.pathname.includes('/quota/')) throw new Error('offline');
    return {ok:true,json:async()=>({ok:true,data:[{total_tokens:15}]})};
  };
  const now = Date.now();
  for (const refresh of [false,true]) {
    const result=await readPanel('http://localhost:3000/',refresh,new AbortController().signal,now,fetcher);
    assert.equal(result.quota,null);
    assert.equal(result.rolling[0].total_tokens,15);
  }
  assert.deepEqual(requests.filter(([,method])=>method==='POST').map(([url])=>url.pathname),['/api/usage/codex/import','/api/quota/codex/refresh']);
  const queries=requests.filter(([url])=>url.pathname.endsWith('/aggregate')).map(([url])=>url.searchParams);
  assert.ok(queries.every(q=>q.get('source')==='codex' && Number(q.get('to'))===now+1));
  assert.ok(queries.some(q=>Number(q.get('from'))===now-60000));
});
