const {PROVIDER,RESOURCE}=require('../runtime/config/chatgptPlan');
const usageUrl='https://chatgpt.com/settings/usage';
const safe=/^(chatgpt_[a-z_]{1,48}|provider_config_changed)$/;

function registerChatGptPlanApi(app,plan,store) {
  const prefix='/api/config/chatgpt-plan';
  function action(method,route,operation) {
    app[method](prefix+route,async(req,res)=>{
      res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      try {
        if(method==='post'&&!req.is('application/json'))throw new Error('chatgpt_invalid_request');
        const data=await operation(req,res);
        if(!res.headersSent)res.json({ok:true,data});
      } catch(error) {
        if(!res.headersSent)res.status(400).json({ok:false,error:safe.test(error.message)?error.message:'chatgpt_request_failed'});
      }
    });
  }
  action('get','/status',async()=>{
    const settings=store.load();
    const active=settings.active_provider===PROVIDER&&settings.providers[PROVIDER]?.auth_mode==='chatgpt_plan';
    return {...await plan.status(),active,model:settings.providers[PROVIDER]?.auth_mode==='chatgpt_plan'?
      settings.providers[PROVIDER].model:null,usageUrl};
  });
  action('post','/start',req=>{
    if(req.body?.activate===false)return plan.start();
    // Never overwrite a provider change made while the browser was open.
    const expected=store.loadRawYaml();
    return plan.start(async signal=>{
      const models=await plan.models(signal);
      signal.throwIfAborted();
      const saved=store.load().providers[PROVIDER]?.model;
      const selected=models.find(row=>row.id===saved)??models[0];
      if(!selected)throw new Error('chatgpt_catalog_unavailable');
      await activate(selected.id,expected);
    });
  });
  action('post','/cancel',()=>{plan.close();return null;});
  action('get','/authorize/:ticket',(req,res)=>{
    const url=plan.launch(req.params.ticket);
    res.redirect(303,url);
  });
  action('get','/models',()=>plan.models());
  async function activate(model,expected) {
    if(store.loadRawYaml()!==expected)throw new Error('provider_config_changed');
    const config=store.load();
    if(config.providers[PROVIDER]&&config.providers[PROVIDER].auth_mode!=='chatgpt_plan')throw new Error('chatgpt_provider_name_conflict');
    config.providers[PROVIDER]={...config.providers[PROVIDER],type:'openai_compatible',auth_mode:'chatgpt_plan',protocol:'responses',base_url:RESOURCE,model};
    config.active_provider=PROVIDER;
    await store.saveSecure(config,store.credentialCodec,expected);
    return {active:true,model};
  }
  action('post','/activate',async req=>{
    const model=req.body?.model;
    if(typeof model!=='string'||!/^[a-zA-Z0-9_.-]{1,160}$/.test(model))throw new Error('chatgpt_invalid_model');
    const expected=store.loadRawYaml();
    const models=await plan.models();
    if(!models.some(row=>row.id===model))throw new Error('chatgpt_invalid_model');
    if((await plan.status()).status!=='connected')throw new Error('chatgpt_plan_unavailable');
    return activate(model,expected);
  });
  action('post','/signout',()=>plan.signOut());
}
module.exports={registerChatGptPlanApi};
