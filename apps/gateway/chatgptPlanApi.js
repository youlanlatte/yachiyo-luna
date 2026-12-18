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
  action('post','/start',()=>plan.start());
  action('post','/cancel',()=>{plan.close();return null;});
  action('get','/authorize/:ticket',(req,res)=>{
    const url=plan.launch(req.params.ticket);
    res.redirect(303,url);
  });
  action('get','/models',()=>plan.models());
  action('post','/activate',async req=>{
    const model=req.body?.model;
    if(typeof model!=='string'||!/^[a-zA-Z0-9_.-]{1,160}$/.test(model))throw new Error('chatgpt_invalid_model');
    const models=await plan.models();
    if(!models.some(row=>row.id===model))throw new Error('chatgpt_invalid_model');
    if((await plan.status()).status!=='connected')throw new Error('chatgpt_plan_unavailable');
    const expected=store.loadRawYaml(), config=store.load();
    if(config.providers[PROVIDER]&&config.providers[PROVIDER].auth_mode!=='chatgpt_plan')throw new Error('chatgpt_provider_name_conflict');
    config.providers[PROVIDER]={type:'openai_compatible',auth_mode:'chatgpt_plan',protocol:'responses',base_url:RESOURCE,model};
    config.active_provider=PROVIDER;
    await store.saveSecure(config,store.credentialCodec,expected);
    return {active:true,model};
  });
  action('post','/signout',()=>plan.signOut());
}
module.exports={registerChatGptPlanApi};
