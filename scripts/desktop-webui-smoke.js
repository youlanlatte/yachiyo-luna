const {app,BrowserWindow,ipcMain,screen}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const http=require('node:http');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const {startDesktopSuite}=require('../apps/desktop-live2d/main/desktopSuite');

const home=process.env.YACHIYO_WEBUI_SMOKE_HOME;
if(!home)throw Error('An isolated WebUI test profile is required');
fs.mkdirSync(home,{recursive:true});
const trace=(kind,data={})=>fs.appendFileSync(path.join(home,'trace.jsonl'),JSON.stringify({at:Date.now(),kind,...data})+'\n');
Object.assign(process.env,{YACHIYO_HOME:home,CODEX_HOME:path.join(home,'codex'),YACHIYO_CODEX_DATA_DIR:path.join(home,'codex'),
  YACHIYO_CODEX_CLI:path.join(home,'disabled-codex.exe'),CLAUDE_CONFIG_DIR:path.join(home,'claude'),
  GEMINI_CLI_HOME:path.join(home,'gemini'),HOST:'127.0.0.1'});
app.setPath('userData',path.join(home,'electron'));
app.on('window-all-closed',()=>{});

async function port() {
  const listener=net.createServer();
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
  const selected=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  return selected;
}

async function run() {
  const gatewayPort=await port();
  Object.assign(process.env,{PORT:String(gatewayPort),DESKTOP_LIVE2D_RPC_PORT:String(await port()),
    DESKTOP_GATEWAY_URL:'http://127.0.0.1:'+gatewayPort});
  const testMode=process.env.YACHIYO_WEBUI_SMOKE_MODE;
  const base=process.env.DESKTOP_GATEWAY_URL;
  let child,exited,occupant,suite;
  async function stopFixture() {
    if (child?.connected) child.send({kind:'gateway-shutdown'});
    if (exited) await exited;
  }
  try {
    if(testMode==='port-conflict') {
      occupant=http.createServer((_req,res)=>res.writeHead(200,{'content-type':'application/json'}).end(
        JSON.stringify({ok:true,uptime_seconds:1,runtime:{}})));
      await new Promise((resolve,reject)=>occupant.once('error',reject).listen(gatewayPort,'127.0.0.1',resolve));
      await assert.rejects(startDesktopSuite({app,BrowserWindow,ipcMain,screen}),{code:'EADDRINUSE'});
      assert.equal((await fetch(base+'/health')).status,200);
      trace('port_conflict_rejected',{code:'EADDRINUSE',occupantStillListening:true});
      return;
    }
    if(testMode==='external-fault') {
      process.env.DESKTOP_EXTERNAL_GATEWAY='1';
      child=spawn(process.execPath,[path.resolve(__dirname,'../apps/gateway/server.js')],{
        env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,shell:false,stdio:['ignore','inherit','inherit','ipc']
      });
      exited=once(child,'exit');
    }
    const sessions=path.join(home,'codex','sessions');
    fs.mkdirSync(sessions,{recursive:true});
    let launches=0, launchStatus;
    if(testMode==='role-panel') {
      const shell=require('electron').shell;
      const capture=async url=>{
        launches++;
        const target=new URL(url);
        assert.equal(target.origin,base);
        assert.match(target.pathname,/^\/api\/config\/chatgpt-plan\/authorize\/[a-zA-Z0-9_-]{43}$/);
        launchStatus=(await fetch(url,{redirect:'manual'})).status;
      };
      shell.openExternal=capture;
      assert.equal(shell.openExternal,capture);
    }
    suite=await startDesktopSuite({app,BrowserWindow,ipcMain,screen});
    if (testMode === 'role-panel' || testMode === 'appearance') {
      const wait = async (probe, label) => {
        for (let i=0;i<100;i++) {
          const value = await probe();
          if (value) return value;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        throw Error('Timeout waiting for '+label);
      };
      const findWindow = text => BrowserWindow.getAllWindows().find(w=>w.isVisible() && w.webContents.getURL().includes(text));
      if (testMode === 'appearance') {
        const chat = suite.chatWindow;
        const desktop = source => chat.webContents.executeJavaScript(source);
        const capture = async (win,name) => {
          await new Promise(resolve=>setTimeout(resolve,350));
          fs.writeFileSync(path.join(home,name+'.png'),(await win.capturePage()).toPNG());
          assert.ok(await win.webContents.executeJavaScript('document.documentElement.scrollWidth <= innerWidth'),name+' overflow');
        };
        chat.show();
        chat.focus();
        chat.webContents.send('live2d:chat:state-sync',{messages:[{role:'user',text:'周末去公园怎样？'},{role:'assistant',text:'好呀！带上野餐垫，一起去看花吧。'}]});
        await wait(()=>desktop('document.querySelectorAll(".chat-message").length===2'),'desktop chat messages');
        assert.ok(await desktop('document.getElementById("generation-stop").hidden'));
        chat.webContents.send('live2d:chat:stream-sync',{type:'generating',active:true});
        await wait(()=>desktop('!document.getElementById("generation-stop").hidden'),'stop control');
        chat.webContents.send('live2d:chat:stream-sync',{type:'generating',active:false});
        await wait(()=>desktop('document.getElementById("generation-stop").hidden'),'stop reset');
        await capture(chat,'mini');
        assert.ok(await desktop('document.getElementById("chat-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",shiftKey:true,cancelable:true}))'));
        await desktop('document.getElementById("mic-choose").click()');
        assert.ok(await desktop('document.getElementById("mic-options").matches(":popover-open")'));
        await desktop('document.getElementById("mic-options").hidePopover();document.getElementById("open-webui").click()');
        const web = await wait(()=>findWindow(base+'/'),'web chat');
        const query = source => web.webContents.executeJavaScript(source);
        await wait(()=>query('typeof createNewSession==="function"'),'chat js');
        assert.equal(web.isMenuBarVisible(),false);
        assert.equal(web.getTitle(),'月见八千代  月見 るなみ ヤチヨ');
        assert.ok(await query('getComputedStyle(document.querySelector(".chat-main")).backgroundImage.includes("settings-background.jpg")'));
        assert.ok(await desktop('getComputedStyle(document.getElementById("chat-panel")).backgroundImage.includes("settings-background.jpg")'));
        await query('createNewSession();applyTheme("light")');
        await capture(web,'chat');
        await query('document.querySelector("[data-draft]").click()');
        assert.ok(await query('elements.chatInput.value.length>0 && !state.pending'));
        await query('elements.chatInput.value="";addMessage(getActiveSession(),"user","第一段");render()');
        await wait(()=>query('elements.messageList.textContent.includes("第一段")'),'session one');
        await query('createNewSession();addMessage(getActiveSession(),"user","第二段");render()');
        await wait(()=>query('elements.messageList.textContent.includes("第二段")'),'session two');
        await query('Array.from(document.querySelectorAll(".session-item")).find(node=>node.textContent.includes("第一段")).click()');
        await wait(()=>query('elements.messageList.textContent.includes("第一段") && !elements.messageList.textContent.includes("第二段")'),'same length switch');
        const activeId=await query('state.activeSessionId');
        const route=base+'/api/sessions/'+encodeURIComponent(activeId);
        assert.equal((await fetch(route+'/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({settings:{permission_level:'low'}})})).status,200);
        assert.equal((await fetch(route,{method:'DELETE',headers:{Origin:'https://example.org'}})).status,403);
        await query('document.querySelector(".session-item.active + .session-delete").click()');
        await capture(web,'delete');
        await query('document.querySelector("#delete-session-dialog button").click()');
        assert.equal((await fetch(route)).status,200);
        await query('document.querySelector(".session-item.active + .session-delete").click();document.querySelector("#delete-session-dialog .danger").click()');
        await wait(()=>query('!document.querySelector("#delete-session-dialog").open'),'delete confirmed');
        assert.equal((await fetch(route)).status,404);
        await query('syncSessionsFromServer()');
        assert.ok(await query('!localStorage.getItem(STORAGE_KEY).includes('+JSON.stringify(activeId)+') && getActiveSession().name==="第二段"'));
        assert.equal((await fetch(base+'/api/sessions/'+encodeURIComponent(suite.summary.currentSessionId),{method:'DELETE'})).status,200);
        await wait(()=>desktop('document.querySelectorAll(".chat-message").length===0'),'desktop history reset');
        trace('delete_pass');
        await query('document.querySelector("a[href*=config-v2]").click()');
        await wait(()=>findWindow('config-v2.html'),'configuration');
        await wait(()=>query('!!document.querySelector(".provider-fields")'),'edit model');
        assert.ok(await query('getComputedStyle(document.body,"::before").backgroundImage.includes("settings-background.jpg")'));
        assert.ok(await query('new Promise(resolve=>{ const image=new Image(); image.onload=()=>resolve(image.naturalWidth===1039); image.onerror=()=>resolve(false); image.src="/assets/settings-background.jpg"; })'));
        for (const theme of ['dark','light']) {
          await query('applyTheme("'+theme+'")');
          await capture(web,'settings-'+theme);
        }
        await query('document.getElementById("cv2-tab-activity").click()');
        await wait(()=>query('!!document.querySelector("input[role=switch]")'),'switch');
        assert.ok(await query('document.querySelector("input[role=switch]").offsetWidth > 35'));
        await capture(web,'switches');
        web.setContentSize(390,690);
        await capture(web,'settings-narrow');
        await query('document.querySelector(".cv2-back").click()');
        await wait(()=>query('!!document.querySelector(".chat-header")'),'return to chat');
        await capture(web,'chat-narrow');
        await web.loadURL(base+'/usage.html#quota');
        await wait(()=>query('document.querySelector("#deepseek-status")?.textContent.includes("保存 DeepSeek")'),'balance setup');
        assert.ok(await query('!!document.querySelector("a[href*=\'claude.ai\']")'));
        await capture(web,'quota-narrow');
        trace('appearance_pass');
        return;
      }
      const avatar=suite.avatarWindow;
      const inspectAvatar=source=>avatar.webContents.executeJavaScript(source);
      const click = async (id,button='left')=>{
        avatar.show();avatar.focus();
        const [x,y]=await inspectAvatar('(()=>{const r=document.getElementById("'+id+'").getBoundingClientRect();return [Math.floor(r.left+r.width/2),Math.floor(r.top+r.height/2)]})()');
        for(const type of ['mouseMove','mouseDown','mouseUp']) avatar.webContents.sendInputEvent({type,x,y,button,clickCount:1});
      };
      const openPanel=async()=>{
        await click('codex-progress');
        return wait(()=>findWindow('rolePanel.html'),'capsule panel');
      };
      await click('stage','right');
      await new Promise(resolve=>setTimeout(resolve,300));
      assert.ok(!findWindow('rolePanel.html'));
      const fixture={type:'response_item',timestamp:new Date().toISOString(),payload:{type:'custom_tool_call',name:'apply_patch'}};
      fs.writeFileSync(path.join(sessions,'rollout-stage.jsonl'),JSON.stringify(fixture)+'\n',{flag:'wx'});
      await wait(()=>inspectAvatar('document.querySelector("#codex-progress b").textContent==="编辑文件"'),'phase');
      await new Promise(resolve=>setTimeout(resolve,400));
      fs.writeFileSync(path.join(home,'avatar.png'),(await avatar.capturePage()).toPNG());
      trace('capsule_ready');
      if (process.env.YACHIYO_TEST_CHATGPT_LAUNCH==='1') {
        await click('launch-chatgpt');
        await wait(()=>inspectAvatar('!document.getElementById("launch-chatgpt").disabled'),'Windows app launch');
        assert.ok(await inspectAvatar('!document.querySelector("#codex-progress b").textContent.includes("未能")'));
        await new Promise(resolve=>setTimeout(resolve,1500));
        trace('chatgpt_launch_dispatched');
      }
      const panel = await openPanel();
      const read = code => panel.webContents.executeJavaScript(code);
      await wait(()=>read('!document.getElementById("refresh").disabled'),'quota read');
      trace('panel_ready', {message:await read('document.getElementById("message").textContent')});
      const records = Array.from({length:7},(_,i)=>({
        type:'token_usage_record',timestamp:new Date(Date.now()-(6-i)*86400000).toISOString(),
        payload:{thread_id:'test-panel',response_id:'response-'+i,usage:{input_tokens:100,output_tokens:60*(i+1),total_tokens:160+60*i}}
      }));
      fs.writeFileSync(path.join(sessions,'rollout-panel.jsonl'),records.map(row=>JSON.stringify(row)).join('\n')+'\n',{flag:'wx'});
      await read('document.getElementById("refresh").click()');
      await wait(()=>read('!document.getElementById("refresh").disabled'),'manual refresh');
      assert.equal(await read('document.querySelectorAll("rect.bar").length'),7);
      assert.equal(await read('document.getElementById("rate").textContent'),'7.0 tok/s');
      await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      fs.writeFileSync(path.join(home,'panel.png'),(await panel.capturePage()).toPNG());
      assert.ok(await read('document.documentElement.scrollHeight <= innerHeight'));
      assert.ok(await read('document.getElementById("reset").click(); document.getElementById("history").hidden'));
      await read('document.getElementById("settings").click()');
      const settings = await wait(()=>findWindow('config-v2.html'),'settings');
      const query = code => settings.webContents.executeJavaScript(code);
      await wait(()=>query('!document.getElementById("saveBtn").disabled && !!document.querySelector(".cv2-card")'),'provider form');
      await query('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      fs.writeFileSync(path.join(home,'settings.png'),(await settings.capturePage()).toPNG());
      await query('document.getElementById("saveBtn").click()');
      await wait(()=>query('document.getElementById("cv2-status").textContent.includes("模型连接已保存")'),'save settings');
      await query('document.getElementById("cv2-tab-chatgpt-plan").click()');
      await wait(()=>query('!!document.querySelector(".cv2-plan-card .btn-primary")'),'ChatGPT login');
      assert.equal(await query('document.querySelector(".cv2-plan-card input[type=checkbox]").checked'),true);
      await query('document.querySelector(".cv2-plan-card .btn-primary").click()');
      await wait(()=>launchStatus===303,'single click browser launch');
      assert.equal(launches,1);
      await wait(()=>query('!!document.querySelector(".cv2-plan-card button")'),'cancel authorization');
      await query('document.querySelector(".cv2-plan-card button").click()');
      await wait(()=>query('!!document.querySelector(".cv2-plan-card .btn-primary")'),'cancelled');
      trace('single_click_authorization_pass');
      const setup=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});
      await setup.loadURL(base+'/onboarding.html?force=1');
      await wait(()=>setup.webContents.executeJavaScript('!!document.querySelector(".cv2-plan-card .btn-primary")'),'onboarding ChatGPT');
      assert.ok(await setup.webContents.executeJavaScript('document.querySelector(".cv2-plan-card input").checked && !document.querySelector("details").open'));
      setup.destroy();
      trace('onboarding_plan_default_pass');
      await query('document.getElementById("cv2-tab-asr").click()');
      await wait(()=>query('!document.getElementById("saveBtn").disabled && !!document.querySelector("option[value=whisper]")'),'ASR');
      settings.setContentSize(410,680);
      await wait(()=>query('document.getElementById("cv2-picker").offsetWidth > 0'),'compact settings');
      assert.ok(await query('document.documentElement.scrollWidth <= innerWidth'));
      await query('document.getElementById("cv2-picker").value="tools";document.getElementById("cv2-picker").dispatchEvent(new Event("change"))');
      await wait(()=>query('!document.getElementById("editor").readOnly'),'advanced editor');
      trace('settings_ready');
      const second = await openPanel();
      await second.webContents.executeJavaScript('document.getElementById("usage").click()');
      assert.equal((await wait(()=>findWindow('usage.html#quota'),'quota dashboard')).id,settings.id);
      trace('role_panel_pass');
      return;
    }
    const chat=suite.chatWindow;
    chat.setTitle('Yachiyo Luna WebUI Smoke');
    const workArea=screen.getPrimaryDisplay().workArea;
    chat.setPosition(workArea.x+24,workArea.y+64);
    chat.setAlwaysOnTop(true);
    chat.show();chat.focus();
    chat.webContents.on('console-message',(_event,level,message)=>{
      if(message.includes('web ui')||message.includes('WebUI'))trace('renderer_console',{level,message});
    });
    const response=await fetch(process.env.DESKTOP_GATEWAY_URL+'/health');
    trace('ready',{gateway:process.env.DESKTOP_GATEWAY_URL,health:response.status,chat:chat.webContents.getURL()});
    let ticks=0,seen=0,lastCount=null;
    const visibleState=new Map();
    const last=new Map();
    while(ticks++<2400&&!fs.existsSync(path.join(home,'stop'))) {
      await new Promise(resolve=>setTimeout(resolve,125));
      if(fs.existsSync(path.join(home,'stop-gateway'))&&!seen++) {
        await stopFixture();
        trace('gateway_stopped');
      }
      const openWindows=BrowserWindow.getAllWindows().filter(window=>window.webContents.getURL().startsWith(base));
      if(openWindows.length!==lastCount) {lastCount=openWindows.length;trace('webui_count',{count:lastCount});}
      for(const window of openWindows) {
        const url=window.webContents.getURL();
        const visible=window.isVisible();
        if(visibleState.get(window.id)!==visible) {
          visibleState.set(window.id,visible);trace('window_visibility',{id:window.id,visible,title:window.getTitle(),bounds:window.getBounds()});
        }
        if(url.startsWith(process.env.DESKTOP_GATEWAY_URL)&&url!==last.get(window.id)) {
          last.set(window.id,url);
          void window.webContents.executeJavaScript('document.title').then(title=>trace('loaded_window',{id:window.id,url,title}))
            .catch(error=>trace('web_contents_error',{id:window.id,error:error.message}));
        }
      }
    }
  } finally { await suite?.stop(); await stopFixture(); if(occupant)await new Promise(resolve=>occupant.close(resolve)); }
}
app.whenReady().then(run).then(()=>app.exit(0),error=>{trace('failure',{error:error.stack});app.exit(1);});
