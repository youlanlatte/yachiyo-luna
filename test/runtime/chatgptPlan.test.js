const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {ChatGptPlan,RESOURCE,PROVIDER}=require('../../apps/runtime/config/chatgptPlan');
const {LlmProviderManager}=require('../../apps/runtime/config/llmProviderManager');
const {validateConfig}=require('../../apps/runtime/config/providerConfigStore');

const issuer='https://auth.openai.com', client='oaiapp_fixture_1234';
const pair=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
function signed(nonce,clock,override={},key=pair.privateKey) {
  const header=Buffer.from(JSON.stringify({alg:'RS256',kid:'fixture'})).toString('base64url');
  const claims=Buffer.from(JSON.stringify({iss:issuer,aud:client,sub:'fixture-account',nonce,email:'fixture@example.com',
    email_verified:true,exp:Math.floor(clock()/1000)+3600,...override})).toString('base64url');
  const signature=crypto.sign('RSA-SHA256',Buffer.from(header+'.'+claims),key).toString('base64url');
  return [header,claims,signature].join('.');
}
const json=(value,status=200)=>new Response(JSON.stringify(value),{status});
const scope='openid offline_access resource.invoke chatgpt.tokens.use.direct';
const codec={encrypt:async text=>Buffer.from(text).toString('base64url'),decrypt:async text=>Buffer.from(text,'base64url').toString('utf8')};

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yachiyo-plan-'));
  let now=Date.now(), auth, calls=[], access='initial-token', signedJwt;
  const clock=()=>now;
  const fetcher=async (url,options)=>{
    calls.push({url,options});
    assert.equal(options.redirect,'error');
    if(url===issuer+'/.well-known/openid-configuration')return json({issuer,jwks_uri:issuer+'/jwks',revocation_endpoint:issuer+'/revoke'});
    if(url===issuer+'/jwks')return json({keys:[{...pair.publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256'}]});
    if(url===issuer+'/api/accounts/oauth/token'){
      if(options.body.get('grant_type')==='refresh_token') {
        assert.equal(options.body.get('refresh_token'),'refresh-fixture');
        assert.equal(options.body.get('resource'),RESOURCE);
        access='refreshed-token';
        return json({access_token:access,refresh_token:'rotated-fixture',expires_in:3600,token_type:'Bearer'});
      }
      assert.ok(auth);
      assert.equal(options.body.get('client_id'),client);
      assert.equal(options.body.get('redirect_uri'),auth.searchParams.get('redirect_uri'));
      assert.equal(crypto.createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),auth.searchParams.get('code_challenge'));
      return json({access_token:access,refresh_token:'refresh-fixture',expires_in:3600,token_type:'Bearer',id_token:signedJwt(),scope});
    }
    if(url===RESOURCE+'/models') {
      assert.equal(options.headers.Authorization,'Bearer '+access);
      return json({models:[{visibility:'list',slug:'gpt-fixture',display_name:'Fixture model'},{visibility:'hidden',slug:'hidden'}]});
    }
    if(url===issuer+'/revoke'){
      assert.equal(options.body.get('token'),'rotated-fixture');
      return new Response(null,{status:200});
    }
    throw Error('unexpected endpoint');
  };
  const open=()=>new ChatGptPlan({dir,codec,clock,fetcher});
  const plan=open();
  t.after(async()=>{plan.close();await fs.rm(dir,{recursive:true,force:true});});
  async function launch(overrides={},start=undefined) {
    start??=await plan.start();
    const status=await plan.status();
    assert.equal(status.launchAvailable,true);
    assert.ok(!JSON.stringify(status).includes(start.launchPath));
    assert.match(start.launchPath,/^\/api\/config\/chatgpt-plan\/authorize\/[\w-]{43}$/);
    const ticket=start.launchPath.split('/').at(-1);
    auth=new URL(plan.launch(ticket));
    assert.equal((await plan.status()).launchAvailable,false);
    assert.throws(()=>plan.launch(ticket),/chatgpt_authorization_expired/);
    const callback=new URL(auth.searchParams.get('redirect_uri'));
    callback.searchParams.set('state',auth.searchParams.get('state'));
    callback.searchParams.set('code','authorization-fixture');
    callback.searchParams.set('client_id',client);
    signedJwt=()=>signed(auth.searchParams.get('nonce'),clock,overrides);
    return {auth,callback};
  }
  return {dir,plan,open,launch,calls,advance:()=>{now+=3600000;}};
}
test('Gateway activates the visible plan model by default after verified authorization, never on status alone',async t=>{
  const {plan,launch,dir,calls}=await fixture(t);
  const {ProviderConfigStore}=require('../../apps/runtime/config/providerConfigStore');
  const {registerChatGptPlanApi}=require('../../apps/gateway/chatgptPlanApi');
  const store=new ProviderConfigStore({configPath:path.join(dir,'providers.yaml'),credentialCodec:codec});
  const original=store.load();
  const routes=new Map();
  const bind=(route,handler)=>routes.set(route,handler);
  registerChatGptPlanApi({get:bind,post:bind},plan,store);
  async function invoke(route,body={}) {
    let response;
    await routes.get('/api/config/chatgpt-plan'+route)({body,is:()=>true},{
      set(){},status(){return this;},json(result){response=result;}
    });
    assert.equal(response.ok,true,response.error);
    return response.data;
  }
  async function signIn(params,beforeCallback) {
    const {callback}=await launch({},await invoke('/start',params));
    beforeCallback?.();
    assert.equal((await fetch(callback)).status,200);
    return invoke('/status');
  }
  assert.equal((await signIn({activate:false})).active,false);
  assert.deepEqual(store.load(),original);
  assert.equal(calls.some(call=>call.url===RESOURCE+'/models'),false);
  const switched=await signIn();
  assert.equal(switched.active,true);
  assert.equal(switched.model,'gpt-fixture');
  assert.deepEqual(store.load().providers.openai,original.providers.openai);
  const config=store.load();
  config.active_provider='openai';
  config.providers[PROVIDER].model='saved';
  store.saveRawYaml(JSON.stringify(config));
  assert.equal((await invoke('/status')).active,false);
  plan.models=async()=>[{id:'first'},{id:'saved'}];
  assert.equal((await signIn()).model,'saved');
  const conflict=await signIn({},()=>store.saveRawYaml(JSON.stringify(config)));
  assert.equal(conflict.active,false);
  assert.equal(conflict.error,'chatgpt_activation_failed');
  plan.models=async()=>[];
  assert.equal((await signIn()).status,'connected');
  assert.deepEqual(store.load(),config);
  assert.equal(calls.some(call=>call.url===RESOURCE+'/responses'),false);
});

test('local OAuth validates callback state, PKCE, signed identity, encrypted restart and rotating refresh',async t=>{
  const {plan,open,launch,dir,calls,advance}=await fixture(t);
  const {auth,callback}=await launch();
  assert.equal(auth.origin,issuer);
  assert.equal(auth.searchParams.get('client_id'),'dynamic_agent_client');
  assert.equal(auth.searchParams.get('agent_name_hint'),'Yachiyo Luna');
  assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
  const wrong=new URL(callback);wrong.searchParams.set('state','invalid');
  assert.equal((await fetch(wrong)).status,400);
  assert.equal(calls.length,0);
  assert.equal((await fetch(callback)).status,200);
  const status=await plan.status();
  assert.equal(status.status,'connected');
  assert.equal(status.account,'fixture@example.com');
  assert.doesNotMatch(JSON.stringify(status),/initial-token|refresh-fixture|idToken/);
  const fresh=open();
  assert.equal(await fresh.credential(),'initial-token');
  assert.equal((await fresh.models())[0].id,'gpt-fixture');
  assert.equal((await fresh.models()).length,1);
  assert.doesNotMatch(await fs.readFile(path.join(dir,'chatgpt-plan.enc'),'utf8'),/initial-token|fixture@example/);
  advance();
  assert.deepEqual(await Promise.all([fresh.credential(),fresh.credential()]),['refreshed-token','refreshed-token']);
  assert.equal(calls.filter(item=>item.options.body?.get('grant_type')==='refresh_token').length,1);
  assert.equal((await fresh.signOut()).revoked,true);
  assert.equal((await open().status()).status,'disconnected');
});

test('login separates network 403, key lookup errors and explicit authorization refusal without exposing callback values',async t=>{
  const {plan,launch}=await fixture(t);
  const standard=plan.fetcher;
  for (const [where,body,reason] of [
    ['/oauth/token','<html>blocked</html>','chatgpt_network_denied'],
    ['/oauth/token','{"error":"access_denied"}','chatgpt_access_denied'],
    ['/oauth/token','{"error":{"code":"unsupported_country_region_territory"}}','chatgpt_region_unavailable'],
    ['/openid-configuration','{"error":"blocked"}','chatgpt_network_denied'],
    ['/jwks','<html>blocked</html>','chatgpt_network_denied']
  ]) {
    plan.fetcher=(url,options)=>url.endsWith(where)?new Response(body,{status:403}):standard(url,options);
    const {callback}=await launch();
    const response=await fetch(callback);
    const page=await response.text();
    assert.equal(response.status,400);
    assert.match(page,/history\.replaceState/);
    assert.match(response.headers.get('content-security-policy'),/default-src 'none'/);
    assert.equal((await plan.status()).error,reason);
    assert.doesNotMatch(page,/authorization-fixture|initial-token|blocked/);
    assert.ok(!page.includes(callback.searchParams.get('state')));
    assert.equal((await plan.status()).registered,false);
  }
});

test('rejects invalid token identity and preserves account binding on reauthorization',async t=>{
  const {plan,launch}=await fixture(t);
  const invalid=await launch({aud:'oaiapp_wrong_client'});
  assert.equal((await fetch(invalid.callback)).status,400);
  assert.equal((await plan.status()).error,'chatgpt_identity_invalid');
  const valid=await launch();
  assert.equal((await fetch(valid.callback)).status,200);
  const conflict=await launch({sub:'different-account'});
  assert.equal(conflict.auth.searchParams.get('client_id'),client);
  assert.equal((await fetch(conflict.callback)).status,400);
  assert.equal((await plan.status()).error,'chatgpt_account_mismatch');
  assert.equal(await plan.credential(),'initial-token');
});

test('subscription configuration rejects custom endpoints and always streams without API keys or API billing',async()=>{
  const settings={active_provider:PROVIDER,providers:{[PROVIDER]:{type:'openai_compatible',auth_mode:'chatgpt_plan',
    protocol:'responses',base_url:RESOURCE,model:'gpt-fixture'}}};
  validateConfig(settings);
  assert.throws(()=>validateConfig({...settings,providers:{[PROVIDER]:{...settings.providers[PROVIDER],base_url:'https://other.test/v1'}}}),/invalid_chatgpt_plan_config/);
  const events=[];
  const manager=new LlmProviderManager({store:{load:()=>settings},bus:{publish:(_topic,row)=>events.push(row)},
    chatgptPlan:{credential:async()=> 'oauth-fixture'}});
  const reasoner=await manager.getReasoner();
  const tools=[{name:'desktop.inspect',input_schema:{type:'object',properties:{},additionalProperties:false}}];
  const messages=[{role:'system',content:'system context'},{role:'user',content:'check'}];
  const payload=reasoner.buildPayload({messages,tools,stream:true});
  assert.equal(payload.store,false);
  assert.equal(payload.input[0].role,'developer');
  assert.equal(payload.tools[0].type,'namespace');
  const alias=payload.tools[0].tools[0].name;
  const decision=reasoner.buildDecision({status:'completed',output:[{type:'function_call',namespace:'yachiyo',
    name:alias,call_id:'call_1',arguments:'{}'}]},payload);
  assert.equal(decision.assistantMessage.tool_calls[0].function.name,'desktop.inspect');
  const savedFetch=global.fetch;
  global.fetch=async (url,options)=>{
    assert.equal(url,RESOURCE+'/responses');
    assert.equal(options.redirect,'manual');
    assert.equal(options.headers.Authorization,'Bearer oauth-fixture');
    assert.equal(JSON.parse(options.body).stream,true);
    const event={type:'response.completed',response:{status:'completed',output:[{type:'message',content:[{type:'output_text',text:'ok'}]}]}};
    return new Response('data: '+JSON.stringify(event)+'\n\n');
  };
  try {assert.equal((await reasoner.decide({messages,tools})).output,'ok');}
  finally {global.fetch=savedFetch;}
  assert.ok(events.length>0&&events.every(row=>row.source==='chatgpt_plan'));
});
