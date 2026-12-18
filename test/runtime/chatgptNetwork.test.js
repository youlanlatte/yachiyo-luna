const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {createChatGptFetch,resolveDesktopRoute} = require('../../apps/runtime/config/chatgptNetwork');

test('desktop uses the system route only for the two OpenAI hosts and never downgrades errors to direct',async()=>{
  const hosts=[];
  let route='PROXY 127.0.0.1:7890; DIRECT';
  const session={async resolveProxy(url){ hosts.push(url);return route; }};
  assert.equal(await resolveDesktopRoute('identity',session),'http://127.0.0.1:7890');
  route='HTTPS example.test:443';
  assert.equal(await resolveDesktopRoute('api',session),'https://example.test:443');
  await assert.rejects(resolveDesktopRoute('unknown',session),/proxy_error/);
  assert.deepEqual(hosts,['https://auth.openai.com/','https://api.openai.com/']);
  route='DIRECT';
  assert.equal(await resolveDesktopRoute('api',session),null);
  for (route of ['PROXY a:b@host:8080','SOCKS5 localhost:1080; DIRECT','PROXY localhost:77777','']) {
    await assert.rejects(resolveDesktopRoute('api',session),/proxy_error/);
  }
});

test('proxy lookup is cancellable, does not contain credentials, and follows network changes',async()=>{
  const channel=Object.assign(new EventEmitter(),{connected:true});
  const calls=[];
  let route='http://localhost:7890';
  channel.send=msg=>{
    calls.push(msg);
    if(route!==undefined) channel.emit('message',{kind:'chatgpt-route-result',id:msg.id,route});
  };
  const transport=createChatGptFetch(channel,async(url,opts)=>opts);
  const url='https://auth.openai.com/api/accounts/oauth/token';
  const options={method:'POST',body:'fake-code',headers:{Authorization:'Bearer fake-token'}};
  const first=await transport(url,options);
  assert.ok(first.dispatcher);
  assert.equal(first.redirect,'error');
  assert.equal(first.dispatcher,(await transport(url,options)).dispatcher);
  route=null;
  assert.equal((await transport(url,options)).dispatcher,undefined);
  await transport('https://api.openai.com/v1/responses',options);
  await assert.rejects(transport('https://auth.openai.com.example.org/',options),/invalid_endpoint/);
  assert.deepEqual(calls.map(msg=>msg.target),['identity','identity','identity','api']);
  assert.doesNotMatch(JSON.stringify(calls),/fake-code|fake-token|oauth/);
  route=undefined;
  const controller=new AbortController();
  const job=transport(url,{signal:controller.signal});
  controller.abort();
  await assert.rejects(job,/proxy_error/);
  assert.equal(channel.listenerCount('message'),0);
});
