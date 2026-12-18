const {createHash,createPublicKey,randomBytes,randomUUID,timingSafeEqual,verify}=require('node:crypto');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');

const ISSUER='https://auth.openai.com';
const RESOURCE='https://api.openai.com/v1';
const SCOPE='chatgpt.tokens.use.direct';
const PROVIDER='chatgpt-plan';
const CALLBACK='/auth/callback';
const token=()=>randomBytes(32).toString('base64url');
const fail=code=>new Error(code);
const clientId=value=>typeof value==='string' && /^oaiapp_[a-zA-Z0-9_-]{4,256}$/.test(value);
const isToken=value=>typeof value==='string'&&value.length>0&&value.length<=24000&&/^[\x21-\x7e]+$/.test(value);
function equal(a,b) {
  if(typeof a!=='string'||typeof b!=='string') return false;
  const x=Buffer.from(a),y=Buffer.from(b);
  return x.length===y.length&&timingSafeEqual(x,y);
}
async function atomic(file, data, valid) {
  const temp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(temp,data,{flag:'wx',mode:0o600});if(!valid())throw fail('chatgpt_cancelled');await fs.rename(temp,file);}
  finally{await fs.unlink(temp).catch(()=>{});}
}
function jwtPart(value) {
  return JSON.parse(Buffer.from(value,'base64url').toString('utf8'));
}
async function checkedIdentity(jwt,client,nonce,discovery,request,now) {
  if(!isToken(jwt)||jwt.split('.').length!==3)throw fail('chatgpt_identity_invalid');
  try {
    const [rawHeader,rawPayload,rawSignature]=jwt.split('.');
    const header=jwtPart(rawHeader),claim=jwtPart(rawPayload);
    const algorithm={RS256:'RSA-SHA256',RS384:'RSA-SHA384',RS512:'RSA-SHA512'}[header.alg];
    if(!Object.hasOwn({RS256:1,RS384:1,RS512:1},header.alg)||typeof header.kid!=='string')throw Error();
    const jwks=await request(discovery.jwks_uri);
    const key=jwks.keys?.find(jwk=>jwk.kid===header.kid&&jwk.kty==='RSA'&&(!jwk.use||jwk.use==='sig')&&(!jwk.alg||jwk.alg===header.alg));
    const aud=Array.isArray(claim.aud)?claim.aud:[claim.aud];
    if(!key||!verify(algorithm,Buffer.from(rawHeader+'.'+rawPayload),createPublicKey({key,format:'jwk'}),Buffer.from(rawSignature,'base64url'))||
        claim.iss!==ISSUER||!aud.includes(client)||((aud.length>1||claim.azp!==undefined)&&claim.azp!==client)||
        !Number.isFinite(claim.exp)||claim.exp*1000<=now||!equal(claim.nonce,nonce)||typeof claim.sub!=='string'||!claim.sub) throw Error();
    return {subject:claim.sub,email:claim.email_verified===true&&typeof claim.email==='string'?claim.email.slice(0,254):null};
  } catch(error) {
    if (error.message?.startsWith('chatgpt_')) throw error;
    throw fail('chatgpt_identity_invalid');
  }
}

class ChatGptPlan {
  constructor({dir,codec,fetcher=fetch,clock=Date.now}) {
    Object.assign(this,{dir,codec,fetcher,clock,pending:null,session:null,loaded:null,refreshing:null,lastError:null});
  }
  async request(url,options={}) {
    let response;
    try {response=await this.fetcher(url,{...options,redirect:'error',signal:options.signal?
      AbortSignal.any([options.signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)});}
    catch(error) {throw fail(error.message==='chatgpt_proxy_error'?'chatgpt_proxy_error':'chatgpt_network_error');}
    if(!response.ok) {
      const detail=await response.json().catch(()=>({}));
      const code=typeof detail?.error==='string'?detail.error:detail?.error?.code;
      if (response.status===403) {
        if (code==='unsupported_country_region_territory') throw fail('chatgpt_region_unavailable');
        const metadata = url.startsWith(ISSUER+'/.well-known/');
        throw fail(metadata || !code ? 'chatgpt_network_denied' : 'chatgpt_access_denied');
      }
      throw fail(code==='invalid_grant'||response.status===401?'chatgpt_reauthorize':
        response.status===429?'chatgpt_rate_limited':'chatgpt_request_failed');
    }
    if(response.status===204)return null;
    return response.json().catch(()=>null);
  }
  async discovery() {
    const data=await this.request(ISSUER+'/.well-known/openid-configuration');
    const safe=value=>{
      try {const url=new URL(value);return url.origin===ISSUER&&!url.username&&!url.password&&!url.hash&&!url.search;}
      catch{return false;}
    };
    if(data?.issuer!==ISSUER||!safe(data.jwks_uri)||!safe(data.revocation_endpoint))throw fail('chatgpt_metadata_invalid');
    return data;
  }
  load() {
    return this.loaded ??= (async()=>{
      const raw=await fs.readFile(path.join(this.dir,'chatgpt-plan.enc'),'utf8').catch(error=>{
        if(error.code==='ENOENT')return null;
        throw fail('chatgpt_storage_failed');
      });
      if(!raw)return;
      try {this.session=JSON.parse(await this.codec.decrypt(raw));}
      catch {throw fail('chatgpt_storage_failed');}
    })().catch(error=>{this.loaded=null;throw error;});
  }
  async save(session, valid=()=>true) {
    try {await atomic(path.join(this.dir,'chatgpt-plan.enc'),await this.codec.encrypt(JSON.stringify(session)),valid);}
    catch {throw fail('chatgpt_storage_failed');}
    this.session=session;
  }
  async host() {
    const file=path.join(this.dir,'chatgpt-host-id');
    const id='urn:uuid:'+randomUUID();
    await fs.writeFile(file,id,{mode:0o600,flag:'wx'}).catch(error=>{if(error.code!=='EEXIST')throw error;});
    const saved=(await fs.readFile(file,'utf8')).trim();
    if(!/^urn:uuid:[a-f0-9-]{36}$/.test(saved))throw fail('chatgpt_storage_failed');
    return saved;
  }
  async status() {
    await this.load();
    const session=this.session;
    return {launchAvailable:Boolean(this.pending?.url),status:this.pending?'authorizing':this.lastError==='chatgpt_reauthorize'?'reauthorize':
      session?.scopes?.includes(SCOPE)?'connected':session?.access?'permission_required':this.codec?'disconnected':'unavailable',
      registered:Boolean(session?.client),account:session?.access?session.email:null,error:this.lastError};
  }
  async start(onConnected) {
    if(!this.codec)throw fail('chatgpt_storage_unavailable');
    await this.load();
    if(this.pending||this.signingOut||this.refreshing)throw fail('chatgpt_authorization_pending');
    // Fail early if the desktop codec cannot encrypt on this machine.
    try {await this.codec.encrypt('chatgpt-plan-storage-check');}
    catch {throw fail('chatgpt_storage_unavailable');}
    if(this.pending||this.signingOut||this.refreshing)throw fail('chatgpt_authorization_pending');
    const attempt={state:token(),nonce:token(),verifier:token(),ticket:token(),prior:this.session,controller:new AbortController(),onConnected};
    this.pending=attempt;
    this.lastError=null;
    try {
      const host=await this.host();
      if(this.pending!==attempt)throw fail('chatgpt_cancelled');
      const server=http.createServer((req,res)=>void this.callback(attempt,req,res));
      attempt.server=server;
      await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
      server.requestTimeout=15000;
      server.headersTimeout=10000;
      const port=server.address().port;
      attempt.redirect='http://127.0.0.1:'+port+CALLBACK;
      const parameters=new URLSearchParams({
        client_id:attempt.prior?.client??'dynamic_agent_client',response_type:'code',resource:RESOURCE,
        ext_agent_host_id:host,redirect_uri:attempt.redirect,scope:'openid profile email offline_access resource.invoke '+SCOPE,
        state:attempt.state,nonce:attempt.nonce,code_challenge_method:'S256',
        code_challenge:createHash('sha256').update(attempt.verifier).digest('base64url')
      });
      if(!attempt.prior?.client)parameters.set('agent_name_hint','Yachiyo Luna');
      if(attempt.prior?.idToken)parameters.set('id_token_hint',attempt.prior.idToken);
      attempt.url=ISSUER+'/api/accounts/authorize?'+parameters;
      attempt.timer=setTimeout(()=>this.finish(attempt,'chatgpt_authorization_expired'),5*60000);
      attempt.timer.unref();
      return {launchPath:'/api/config/chatgpt-plan/authorize/'+attempt.ticket};
    } catch(error) {this.finish(attempt,'chatgpt_authorization_failed');throw fail(error.message?.startsWith('chatgpt_')?error.message:'chatgpt_authorization_failed');}
  }
  launch(ticket) {
    const attempt=this.pending;
    if(!attempt?.url||!equal(ticket,attempt.ticket))throw fail('chatgpt_authorization_expired');
    const url=attempt.url;
    attempt.url=null;
    return url;
  }
  finish(attempt,error=null) {
    if(this.pending===attempt){this.pending=null;this.lastError=error;}
    clearTimeout(attempt.timer);
    attempt.controller.abort();
    attempt.server?.close();
  }
  async callback(attempt,req,res) {
    const respond=(status,body)=>{
      const nonce=token();
      res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; script-src 'nonce-"+nonce+"'",
        'X-Content-Type-Options':'nosniff','Connection':'close'});
      // Remove the one-time code and state from the address bar and history.
      res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="color-scheme" content="light dark">
        <title>Yachiyo Luna · ChatGPT</title><script nonce="${nonce}">history.replaceState(null,'',location.pathname)</script>
        <main><h2>Yachiyo Luna</h2><p>${body}</p></main></html>`);
    };
    try{
      const url=new URL(req.url,attempt.redirect);
      if(req.method!=='GET'||req.headers.host!==new URL(attempt.redirect).host||url.pathname!==CALLBACK||
        url.origin!==new URL(attempt.redirect).origin||!equal(url.searchParams.get('state'),attempt.state)||
        this.pending!==attempt||attempt.used||attempt.url)return respond(400,'无效或过期的登录请求。');
      attempt.used=true;
      if(url.searchParams.has('error'))throw fail('chatgpt_authorization_declined');
      const code=url.searchParams.get('code');
      const issued=url.searchParams.get('client_id'),client=attempt.prior?.client??issued;
      if(!isToken(code)||!clientId(client)||(issued&&issued!==client))throw fail('chatgpt_authorization_failed');
      const data=await this.exchange({grant_type:'authorization_code',client_id:client,code,
        redirect_uri:attempt.redirect,code_verifier:attempt.verifier,resource:RESOURCE},attempt.controller.signal);
      const discovery=await this.discovery();
      const identity=await checkedIdentity(data.id_token,client,attempt.nonce,discovery,
        target=>this.request(target,{signal:attempt.controller.signal}),this.clock());
      if(attempt.prior?.subject&&attempt.prior.subject!==identity.subject)throw fail('chatgpt_account_mismatch');
      if(this.pending!==attempt)throw fail('chatgpt_cancelled');
      await this.save(this.record(data,{client,...identity,idToken:data.id_token}),()=>this.pending===attempt);
      let activationError=null;
      if(attempt.onConnected && this.session.scopes.includes(SCOPE) && this.pending===attempt) {
        try {await attempt.onConnected(attempt.controller.signal);}
        catch {activationError='chatgpt_activation_failed';}
      }
      respond(200,activationError?'登录成功，未切换模型。请返回八千代手动启用套餐。':'ChatGPT 登录完成。可以关闭本页并返回八千代。');
      this.finish(attempt,activationError);
    } catch(error) {
      const reason=error.message?.startsWith('chatgpt_')?error.message:'chatgpt_authorization_failed';
      const hints={
        chatgpt_network_denied:'登录服务拒绝了网络请求（403）。请检查系统网络设置后重新授权。',
        chatgpt_access_denied:'OpenAI 拒绝了授权请求（403）。请检查账号和工作区权限。',
        chatgpt_region_unavailable:'OpenAI 提示当前地区不支持此服务。',
        chatgpt_network_error:'连接 OpenAI 登录服务失败，请检查网络后重试。',
        chatgpt_proxy_error:'无法使用系统网络代理，请检查系统代理设置。',
        chatgpt_authorization_declined:'未同意本次授权。',
        chatgpt_reauthorize:'授权已失效，请重新登录。'
      };
      respond(400,(hints[reason]||'ChatGPT 登录未完成。')+'请返回八千代的「设置 → 套餐与余额」。');
      this.finish(attempt,reason);
    }
  }
  exchange(form,signal) {
    return this.request(ISSUER+'/api/accounts/oauth/token',{method:'POST',body:new URLSearchParams(form),signal}).then(data=>{
      if(!isToken(data?.access_token)||!isToken(data?.refresh_token)||!Number.isFinite(data.expires_in)||
          data.expires_in<=0||String(data.token_type).toLowerCase()!=='bearer')throw fail('chatgpt_token_invalid');
      return data;
    });
  }
  record(data,prior) {
    const scopes=typeof data.scope==='string'?data.scope.trim().split(/\s+/):prior.scopes??[];
    return {...prior,scopes,access:data.access_token,refresh:data.refresh_token,expires:this.clock()+data.expires_in*1000};
  }
  async credential() {
    await this.load();
    if(this.signingOut||!this.session?.scopes?.includes(SCOPE)||!this.session.access)throw fail('chatgpt_plan_unavailable');
    if(this.session.expires>this.clock()+60000)return this.session.access;
    if(this.pending)throw fail('chatgpt_authorization_pending');
    if(!this.refreshing) {
      const prior=this.session;
      this.refreshing=this.exchange({grant_type:'refresh_token',client_id:prior.client,refresh_token:prior.refresh,resource:RESOURCE})
        .then(async data=>{
          const next=this.record(data,prior);
          await this.save(next);
          if(!next.scopes.includes(SCOPE))throw fail('chatgpt_plan_unavailable');
          this.lastError=null;
          return next.access;
        }).catch(error=>{this.lastError=error.message;throw error;}).finally(()=>{this.refreshing=null;});
    }
    return this.refreshing;
  }
  async models(signal) {
    const access=await this.credential();
    const result=await this.request(RESOURCE+'/models',{headers:{Authorization:'Bearer '+access},signal});
    if(!Array.isArray(result?.models))throw fail('chatgpt_catalog_unavailable');
    return result.models.filter(row=>row?.visibility==='list'&&typeof row.slug==='string'&&/^[a-zA-Z0-9_.-]{1,160}$/.test(row.slug))
      .map(row=>({id:row.slug,label:typeof row.display_name==='string'?row.display_name.slice(0,120):row.slug})).slice(0,200);
  }
  async signOut() {
    await this.load();
    if(this.pending||this.signingOut)throw fail('chatgpt_authorization_pending');
    this.signingOut=true;
    try {
      await this.refreshing?.catch(()=>{});
      const prior=this.session;
      if(!prior)return {revoked:true};
      let revoked=!prior.refresh;
      if(prior.refresh){
        try{
          const metadata=await this.discovery();
          await this.request(metadata.revocation_endpoint,{method:'POST',
            body:new URLSearchParams({token:prior.refresh,token_type_hint:'refresh_token',client_id:prior.client})});
          revoked=true;
        }catch{/* Clear local session even if remote revocation cannot be confirmed. */}
      }
      await this.save({client:prior.client,subject:prior.subject,email:prior.email});
      this.lastError=null;
      return {revoked};
    }finally{this.signingOut=false;}
  }
  close(){if(this.pending)this.finish(this.pending);}
}
module.exports={ChatGptPlan,RESOURCE,PROVIDER};
