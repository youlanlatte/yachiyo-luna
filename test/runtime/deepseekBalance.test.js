const test = require('node:test');
const assert = require('node:assert/strict');
const {connections,readBalance} = require('../../apps/runtime/quota/deepseekBalance');

const manager = {getConfig:()=>({providers:{
  home:{preset:'deepseek',api_key:'fixture-secret'},
  mirror:{preset:'deepseek',base_url:'https://api.deepseek.com.invalid',api_key:'never'},
  other:{preset:'anthropic',api_key:'never'},
  blank:{preset:'deepseek',api_key_env:'YACHIYO_TEST_NO_KEY_EXPECTED'}
}})};
const {signal} = new AbortController();

test('DeepSeek balance uses only saved official connections and strips arbitrary response fields',async()=>{
  assert.deepEqual(connections(manager).map(([id])=>id),['home','blank']);
  const value = await readBalance(manager,'home',signal,async(url,options)=>{
    assert.equal(url,'https://api.deepseek.com/user/balance');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer fixture-secret');
    return Response.json({is_available:false,balance_infos:[
      {currency:'CNY',total_balance:'0.00',granted_balance:'0',secret:'fixture-secret'},
      {currency:'USD',total_balance:'2.003',topped_up_balance:'fixture-secret'}
    ]});
  });
  assert.equal(value.available,false);
  assert.deepEqual(value.balances,[{currency:'CNY',total:'0.00',granted:'0',toppedUp:null},
    {currency:'USD',total:'2.003',granted:null,toppedUp:null}]);
  assert.doesNotMatch(JSON.stringify(value),/fixture-secret/);
});

test('no fallback connection, no leaking remote error messages or guessing zero on failure',async()=>{
  let calls=0;
  for(const name of ['mirror','other','blank','unknown']) {
    const result=await readBalance(manager,name,signal,async()=>{calls++;});
    assert.ok(result.error);
  }
  assert.equal(calls,0);
  for(const [status,error] of [[401,'invalid_key'],[429,'rate_limited'],[500,'unavailable']]){
    const result=await readBalance(manager,'home',signal,async()=>new Response('fixture-secret',{status}));
    assert.deepEqual(result,{error});
  }
});
