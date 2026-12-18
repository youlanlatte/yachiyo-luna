const test = require('node:test');
const assert = require('node:assert/strict');
const { phaseOf, quotaSummary } = require('../../apps/desktop-live2d/main/codexCapsule');
const { normalizeQuota } = require('../../apps/runtime/quota/quotaSnapshot');

test('phase labels never expose commands, message text, unknown tool names or plan content', () => {
  const item = payload => phaseOf({type:'response_item', payload});
  assert.equal(item({type:'message',role:'user',content:'private'}), undefined);
  assert.equal(item({type:'message',role:'assistant',content:'private'}), '生成回复');
  assert.equal(item({type:'function_call',name:'exec_command',arguments:'private'}), '执行命令');
  assert.equal(item({type:'custom_tool_call',name:'apply_patch',input:'private'}), '编辑文件');
  assert.equal(item({type:'function_call',name:'private'}), '调用工具');
  const plan = {type:'function_call',name:'update_plan',arguments:'{'};
  assert.equal(item(plan), '更新计划');
  plan.arguments=JSON.stringify({plan:[{status:'completed'},{status:'in_progress',step:'private'}]});
  assert.equal(item(plan), '执行计划 2/2');
});

test('end and cancellation are explicit events, usage alone is not activity', () => {
  const event = type => phaseOf({type:'event_msg',payload:{type}});
  assert.equal(event('task_started'), '开始工作');
  assert.equal(event('token_count'), undefined);
  assert.equal(event('task_complete'), '已完成');
  assert.equal(event('turn_aborted'), '已停止');
  assert.equal(event('error'), '遇到错误');
});

test('quota ring picks the five-hour Codex window even when secondary and keeps stale data marked', () => {
  const snapshot=normalizeQuota({rateLimitsByLimitId:{
    other:{primary:{usedPercent:10,windowDurationMins:300}},
    codex:{primary:{usedPercent:17,windowDurationMins:10080},secondary:{usedPercent:74,windowDurationMins:300}}
  }},{},0);
  assert.deepEqual(quotaSummary({status:'available',snapshot}),{percent:26,minutes:300,stale:false,resetsAt:null});
  assert.equal(quotaSummary({status:'stale',snapshot}).stale,true);
  for(const status of ['unavailable','unsupported_auth','error']) assert.equal(quotaSummary({status,snapshot}),null);
});

test('quota ring distinguishes missing data and provider spending limits from a real zero', () => {
  const read = raw => quotaSummary({status:'available',snapshot:normalizeQuota({rateLimits:raw},{},0)});
  assert.equal(read({individualLimit:{unit:'usd',remainingPercent:18}}), null);
  assert.equal(read({primary:{windowDurationMins:300}}), null);
  assert.equal(read({primary:{windowDurationMins:90,usedPercent:100}}).percent, 0);
  assert.equal(read({primary:{windowDurationMins:90,usedPercent:0}}).percent, 100);
});
