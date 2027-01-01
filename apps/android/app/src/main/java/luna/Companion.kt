package luna

import android.app.Application
import android.net.Uri
import androidx.compose.runtime.*
import androidx.lifecycle.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.*
import java.util.UUID
import java.time.ZonedDateTime
import android.os.SystemClock

/** State of the on-device LLM loading panel (top-right corner). */
data class LlmLoadInfo(
    val visible:Boolean=false,
    val step:Int=0,
    val frac:Float=0f,
    val etaSec:Int=-1,
    val done:Boolean=false,
    val failed:Boolean=false
)

class Companion(app:Application):AndroidViewModel(app){
    private val vault=Vault(app)
    private val deviceChat=DeviceStore(app)
    private val plan=PlanClient({vault.read("openai","{}")},{vault.save("openai",it)})
    var account by mutableStateOf(plan.state())
        private set
    internal var available by mutableStateOf(emptyList<PlanModel>())
        private set
    var accountBusy by mutableStateOf(false)
        private set
    var accountMessage by mutableStateOf("")
        private set
    private var authJob:Job?=null
    private var llmLoadJob:Job?=null
    private var primeJob:Job?=null
    private fun primeWhenIdle(){
        primeJob?.cancel()
        if(history.isEmpty() || !c.canWarm(BuildConfig.BUNDLED_LLM,panel=="wizard") || temporary)return
        val snapshot=history
        primeJob=viewModelScope.launch{
            delay(550)
            if(foreground && mode=="idle" && history===snapshot && deviceChat.ready)
                deviceChat.prime(snapshot)
        }
    }
    fun resumeModel(){
        if(llmLoad.failed)stopLoading()
        if(c.on("device") && !deviceChat.ready && llmLoadJob?.isActive!=true)loadDeviceModel()
    }
    private fun stopLoading(){
        primeJob?.cancel()
        llmLoadJob?.cancel()
        llmLoad=LlmLoadInfo()
    }
    var llmLoad by mutableStateOf(LlmLoadInfo())
        private set

    // Pre-load the on-device model in the background and feed the top-right loading panel.
    // Steps: 0 checking files, 1 writing model file (first run), 2 loading weights, 3 creating context, 4 ready
    private fun loadDeviceModel(){
        if(!c.canWarm(BuildConfig.BUNDLED_LLM,panel=="wizard") || deviceChat.ready || llmLoadJob?.isActive==true)return
        llmLoadJob?.cancel()
        llmLoad=LlmLoadInfo(visible=true,step=0,frac=0f,etaSec=-1)
        llmLoadJob=viewModelScope.launch{
            try{
                val active=coroutineContext.job
                deviceChat.warm{step,frac,eta->
                    if(!active.isActive)return@warm
                    llmLoad=LlmLoadInfo(visible=true,step=step.coerceIn(0,4),frac=frac.coerceIn(0f,1f),etaSec=eta,done=step>=4)
                }
                llmLoad=LlmLoadInfo(visible=true,step=4,frac=1f,etaSec=0,done=true)
                delay(900)
                llmLoad=LlmLoadInfo()
                primeWhenIdle()
            }catch(e:CancellationException){throw e}
            catch(e:Exception){
                llmLoad=LlmLoadInfo(visible=true,step=llmLoad.step,frac=llmLoad.frac,etaSec=-1,failed=true)
                delay(3200)
                llmLoad=LlmLoadInfo()
            }
        }
    }

    fun selectTier(tier:String){
        if(accountBusy || tier !in listOf("high","low"))return
        val previous=c.v("tier")
        set("tier",tier)
        val options=c.agents(BuildConfig.BUNDLED_LLM)
        when {
            c.agent() !in options->selectProvider(options.first())
            tier=="high" && "device" in options && previous!="high" && !c.on("ready")->selectProvider("device")
        }
        save()
    }
    fun openGuide(){
        stopMic();stop();stopLoading()
        panel="wizard";step=0;status=""
    }
    fun guideStep(to:Int){
        stopMic();stop();status=""
        step=to.coerceIn(0,setupPages.lastIndex)
        set("setupPage",step.toString())
        save()
    }
    fun selectProvider(value:String){
        if(accountBusy || value !in c.agents(BuildConfig.BUNDLED_LLM))return
        stop()
        status="";accountMessage="";dbMessage=""
        set("device",if(value=="device" && BuildConfig.BUNDLED_LLM)"1" else "0")
        if(value!="device"){stopLoading();viewModelScope.launch{deviceChat.unload()}}
        else if(BuildConfig.BUNDLED_LLM)loadDeviceModel()
        set("plan",if(value=="plan")"1" else "0")
        set("gateway",if(value=="gateway")"1" else "0")
        set("db",if(value=="doubao")"1" else "0")
        if(value=="doubao" && dbModels.isEmpty())dbModels=DoubaoApi.models()
        save()
    }
    private fun planText(kind:String)=when(kind){
        "reauthorize"->t("请重新登录 ChatGPT","ChatGPT に再ログインしてください","Sign in to ChatGPT again")
        "declined"->t("授权已取消","承認がキャンセルされました","Authorization declined")
        "timeout"->t("登录超时，请重试","ログインがタイムアウトしました","Sign-in timed out")
        "identity","registration"->t("账号验证失败，请使用原账号重试","元のアカウントで再試行してください","Verification failed. Retry with the original account.")
        "limit","unavailable"->t("套餐额度不足或不可用，请查看用量","プランの利用状況をご確認ください","Plan unavailable or exhausted. Review usage.")
        "rate"->t("请求受限，请稍后再试","時間をおいて再試行してください","Rate limited. Try again later.")
        "models"->t("请刷新套餐可用模型","プランのモデルを更新してください","Refresh the model list")
        "permission","forbidden"->t("请在 ChatGPT 确认允许使用套餐","ChatGPT でプラン利用を許可してください","Check plan permission in ChatGPT")
        "incomplete"->t("回复中断，未完整收到","応答が中断されました","The reply ended early")
        else->t("ChatGPT 连接失败，请检查网络或重新登录","ChatGPT 接続失敗。再ログインしてください","ChatGPT connection failed. Check network or sign in again.")
    }
    // This job must survive the activity being paused by the system browser.
    private fun accountAction(action:suspend ()->Unit){
        if(accountBusy)return
        stopMic();stop()
        status="";accountMessage="";accountBusy=true
        authJob=viewModelScope.launch{
            try{ action() }
            catch(e:CancellationException){accountMessage=planText("declined");throw e}
            catch(e:Exception){accountMessage=planText((e as? PlanError)?.kind.orEmpty())}
            finally {account=plan.state();accountBusy=false}
        }
    }
    fun cancelLogin(){authJob?.cancel()}
    private suspend fun refreshModels(){
        available=plan.models()
        val selected=available.firstOrNull{it.slug==c.v("planModel")}?:available.first()
        set("planModel",selected.slug)
        save()
        accountMessage=t("已获取套餐模型","モデルを取得しました","Model list refreshed")
    }
    private var attempt by mutableStateOf<BrowserLogin?>(null)
    val waitingForBrowser get()=attempt!=null
    fun finishBrowserLogin(value:String){
        if(attempt?.resumeFromBrowser(value)!=true)
            accountMessage=t("地址不属于这次登录，请检查或重新授权","今回の認証 URL を確認してください","Check the URL from this sign-in or start again.")
    }

    fun login()=accountAction {
        val app=getApplication<Application>()
        val service=android.content.Intent(app,SignInService::class.java)
        accountMessage=t("正在准备登录…","認証を準備中…","Starting sign-in…")
        val started=runCatching{app.startForegroundService(service)!=null}.getOrDefault(false)
        try{
            plan.login(onAttempt={active->
                withContext(Dispatchers.Main){
                    attempt=active
                    accountMessage=if(active!=null)t("等待浏览器授权，完成后返回这里","ブラウザで認証して戻ってください","Waiting for browser approval")
                        else t("已收到授权，正在验证账号…","アカウントを確認中…","Verifying account…")
                }
            }){url->
                withContext(Dispatchers.Main){
                    app.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW,Uri.parse(url))
                        .addCategory(android.content.Intent.CATEGORY_BROWSABLE)
                        .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }
        }finally{
            attempt=null
            if(started)app.stopService(service)
        }
        available=emptyList()
        account=plan.state()
        if(account=="ready"){
            accountMessage=t("已连接，正在获取模型…","接続しました。モデルを取得中…","Connected. Loading models…")
            try{refreshModels()}
            catch(e:CancellationException){throw e}
            catch(e:Exception){
                if(e is PlanError && e.kind!="request")throw e
                accountMessage=t("已连接，模型加载失败，请刷新模型","接続済み。モデルを更新してください","Connected. Refresh the model list.")
            }
        }else accountMessage=planText("permission")
    }
    fun reloadPlan()=accountAction{refreshModels()}
    fun logout()=accountAction {
        val revoked=plan.signOut()
        available=emptyList()
        set("planModel","");save()
        accountMessage=if(revoked)t("已退出","ログアウトしました","Signed out")
            else t("已在本机退出，远程撤销未确认，请检查 ChatGPT 设置","端末でログアウトしました。ChatGPT 設定で確認してください","Signed out locally. Check revocation in ChatGPT settings.")
    }
    private val persona by lazy{app.assets.open("persona.txt").bufferedReader().use{it.readText()}}
    private val local=LocalVoice(app)
    val audio=Audio(app,local)
    var senseReady by mutableStateOf(local.hasSense())
        private set
    fun install(uri:Uri)=task{
        local.install(uri)
        senseReady=local.hasSense();set("asrLang","auto")
        set("asr","local")
        save()
        status="✓"
    }
    private fun Config.speed(lang:String)=if(lang=="ja")v("rate").toFloat()/100f else 1f
    private val haya=HayaStore(app)
    val voiceProgress=haya.progress
    var voiceReady by mutableStateOf(haya.ready())
        private set
    private suspend fun speech(text:String,lang:String,speed:Float=c.speed(lang)):ByteArray{
        require(lang=="ja"){"HayaKoe · Japanese only"}
        try{return haya.synth(text,speed)}
        catch(e:LinkageError){throw IllegalStateException("HayaKoe · ARM64 / Open JTalk / ONNX Runtime",e)}
    }

    var c by mutableStateOf(vault.load())
    var dbModels by mutableStateOf(emptyList<ApiModel>())
        private set
    var dbBusy by mutableStateOf(false)
        private set
    var dbMessage by mutableStateOf("")
        private set
    var avatarBusy by mutableStateOf(false)
        private set
    private val avatarDir=app.noBackupFilesDir
    val savedAvatar get()=AvatarFile.model(avatarDir).isFile
    var customAvatar by mutableStateOf(savedAvatar && (!BuildConfig.BUNDLED_AVATAR || c.on("useImportedVrmFt")))
        private set
    var hasAvatar by mutableStateOf(customAvatar || BuildConfig.BUNDLED_AVATAR)
        private set
    var avatarRevision by mutableStateOf(0)
        private set
    var stageState by mutableStateOf(if(hasAvatar)"loading" else "empty")
        private set
    private var candidate:String?=null
    val previewingModel get()=candidate!=null

    init {
        // A process interrupted during a preview must keep the last good model.
        AvatarFile.pending(avatarDir).delete()
        c=c-"avatar"
        if(c.on("db"))dbModels=DoubaoApi.models()
    }
    fun retryStage(){
        stageState=if(hasAvatar)"loading" else "empty"
        avatarRevision++
    }
    fun stageResult(code:String){
        val name=candidate
        if(name!=null && code!="loading"){
            if(code=="ready" && runCatching{AvatarFile.commit(avatarDir)}.isSuccess){
                customAvatar=true
                set("useImportedVrmFt","1")
                set("avatarTitle",name)
                save()
            }else{
                AvatarFile.pending(avatarDir).delete()
                status=t("模型未能显示，已保留原设置","読み込みに失敗しました。設定は変わりません","Could not render this model. Previous settings kept.")
                candidate=null
                avatarBusy=false
                hasAvatar=customAvatar || BuildConfig.BUNDLED_AVATAR
                if(hasAvatar)retryStage() else stageState=if(code=="ready")"failed" else code
                return
            }
            candidate=null
            avatarBusy=false
        }
        stageState=code
    }

    fun switchAvatar(imported:Boolean){
        if(avatarBusy || !BuildConfig.BUNDLED_AVATAR || (imported && !savedAvatar))return
        customAvatar=imported
        set("useImportedVrmFt",if(imported)"1" else "0")
        save()
        retryStage()
    }
    fun removeAvatar(){
        if(avatarBusy)return
        val file=AvatarFile.model(avatarDir)
        if(file.delete() || !file.exists()){
            customAvatar=false
            hasAvatar=BuildConfig.BUNDLED_AVATAR
            retryStage()
            set("avatarTitle","")
            save()
        }else status=t("移除失败","削除できません","Could not remove model")
    }
    fun importAvatar(uri:Uri){
        if(avatarBusy)return
        avatarBusy=true
        status=""
        viewModelScope.launch{
            try{
                val name=withContext(Dispatchers.IO){
                    requireNotNull(getApplication<Application>().contentResolver.openInputStream(uri)).use{
                        AvatarFile.install(avatarDir,it,preview=true)
                    }
                }
                candidate=name
                hasAvatar=true
                retryStage()
            }catch(e:CancellationException){throw e}
            catch(_:Exception){
                status=t("请选择 VRM 文件或包含一个 VRM 的 ZIP（最多 128 MiB）","VRM または ZIP を選択してください","Choose a VRM file or ZIP with one model (128 MiB maximum)")
            }finally{if(candidate==null)avatarBusy=false}
        }
    }

    var temporary by mutableStateOf(false)
        private set
    var history by mutableStateOf(vault.history(c.v("session")))
    var caption by mutableStateOf("")
    var pair by mutableStateOf<Line?>(null)
    private fun clearCaption(){caption="";pair=null;streaming=""}
    private var usageError by mutableStateOf(false)
    private var statusText by mutableStateOf("")
    val showUsage get()=c.on("plan") && usageError
    var status:String
        get()=statusText
        set(value){statusText=value;usageError=false}
    var mode by mutableStateOf("idle")
    var gesture by mutableStateOf("")
        private set
    var gestureSerial by mutableIntStateOf(0)
        private set
    private fun cue(name:String){
        gesture=name
        gestureSerial++
    }
    var emotion by mutableStateOf("neutral")
    var listening by mutableStateOf(false)
    var panel by mutableStateOf(if(c.setupStart()<0)"home" else "wizard")
    var step by mutableIntStateOf(c.setupStart().coerceAtLeast(0))
    var controls by mutableStateOf(false)
    var draft by mutableStateOf("")
    private var mic:Job?=null
    private var answer:Job?=null
    var streaming by mutableStateOf("")
        private set
    private var hide:Job?=null
    private var reset:Job?=null
    private val greetingGate=GreetingGate()
    private val greetings=GreetingPicker()
    private var greetingActive=false
    private var recentGreeting:String?=null
    var launchId by mutableIntStateOf(1)
        private set
    fun launchFromIcon(){launchId++}

    // Rotation, permissions and returning from OAuth reuse this ViewModel and launch id.
    fun greetWhenReady(){
        if(panel=="wizard")return
        if(greetingGate.consumeLaunch(launchId,foreground,panel=="home",stageState=="loading"))
            greet(GreetingEvent.LAUNCH)
    }

    fun stageTapped(){
        if(stageState=="loading")return
        // A tap right as the model finished loading can win the race with the launch effect.
        if(greet(GreetingEvent.TAP))greetingGate.tapHandled(launchId)
    }

    private fun greet(event:GreetingEvent):Boolean {
        val occupied=temporary || listening || mode!="idle" || accountBusy || dataBusy || avatarBusy ||
            photoBusy || photo!=null || draft.isNotBlank() || status.isNotBlank()
        if(!greetingGate.accept(event,c,SystemClock.elapsedRealtime(),foreground && panel=="home",occupied))return false
        val now=ZonedDateTime.now()
        val part=DayPart.at(now.hour)
        val (index,baseLine)=greetings.pick(c,event,part)
        val line=if(event==GreetingEvent.LAUNCH)baseLine.addressed(c.v("title")) else baseLine
        set("greeting_${part.name}",index.toString())
        save()
        return send(if(c.on("device"))line.zh else line.inspiration(event,part),automatic=true,greeting=line,now=now)
    }

    private val openings=Openings(previous=c.v("lastTopic").toIntOrNull()?:-1)
    var foreground by mutableStateOf(false)
    var unanswered by mutableStateOf(false)
        private set
    private var lastTouch=android.os.SystemClock.elapsedRealtime()
    fun touched(){lastTouch=android.os.SystemClock.elapsedRealtime()}
    val canInitiate get()=stageState=="ready" && c.allowTopic(foreground && panel=="home",controls,listening,
        mode!="idle" || accountBusy,temporary,unanswered,
        draft.isNotBlank() || photo!=null || status.isNotBlank(),account=="ready")
    suspend fun waitForOpening(interval:Long){
        if(!canInitiate)return
        if(interval<=0)return
        touched()
        while(canInitiate){
            val remaining=interval-(android.os.SystemClock.elapsedRealtime()-lastTouch)
            if(remaining<=0){startTopic();return}
            delay(remaining)
        }
    }
    private fun startTopic(){
        if(!canInitiate)return
        val now=ZonedDateTime.now()
        if(c.on("idleLines")){
            val part=DayPart.at(now.hour)
            val (index,line)=idleLine(c,part)
            c=c.afterIdle(part,index)
            save()
            unanswered=true
            send(line.zh,automatic=true,greeting=line,now=now,idle=true)
            return
        }
        val topic=openings.next(now.hour,false)
        set("lastTopic",openings.last.toString())
        save()
        unanswered=true
        send(topic,automatic=true,now=now)
    }
    var photo by mutableStateOf<Photo?>(null)
        private set
    var photoBusy by mutableStateOf(false)
        private set
    private var photoJob:Job?=null
    fun clearPhoto(){photoJob?.cancel();photoBusy=false;photo=null}
    fun attach(uri:Uri){
        clearPhoto()
        photoBusy=true
        status=""
        photoJob=viewModelScope.launch {
            try{photo=withContext(Dispatchers.IO){Photo.read(getApplication(),uri)}}
            catch(e:CancellationException){throw e}
            catch(e:Exception){status=t("无法打开图片，请选择 20 MiB 内的图片","画像を開けません。20 MiB 以内の画像を選択してください","Choose a readable image up to 20 MiB")}
            finally{if(isActive)photoBusy=false}
        }
    }
    fun sendDraft(){
        if(photoBusy || (draft.isBlank() && photo==null))return
        if(photo==null)actionTag(draft)?.let{
            draft="";panel="home";controls=false;cue(it);return
        }
        val text=draft.ifBlank{t("请看看这张图片。","この画像を見てね。","What do you see in this image?")}
        if(send(text,jpeg=photo?.jpeg)){
            clearPhoto();draft="";panel="home";controls=false
        }
    }
    internal var proposed by mutableStateOf<Snapshot?>(null)
    var dataBusy by mutableStateOf(false)
        private set
    private fun transfer(password:String,reading:Boolean,block:suspend (CharArray)->Unit){
        if(dataBusy)return
        dataBusy=true;status=""
        val secret=password.toCharArray()
        viewModelScope.launch{
            try{block(secret)}
            catch(e:CancellationException){throw e}
            catch(e:Exception){
                status=if(reading)t("密码错误、备份损坏或文件超出限制。原数据未更改。","パスワードまたはファイルを確認してください","Check the password and backup file. No changes made.")
                    else t("未能导出，请检查存储空间及 8 MiB 限制","書き出せません。容量と 8 MiB 制限を確認してください","Export failed. Check storage and the 8 MiB limit.")
            }finally{secret.fill(' ');dataBusy=false}
        }
    }
    fun exportData(uri:Uri,password:String)=transfer(password,false){secret->
        val config=c
        withContext(Dispatchers.IO){
            val ids=(listOf(config.v("session"))+sessions+vault.chatKeys()).distinct()
            val snapshot=Snapshot(config,ids.map{vault.history(it)}.filter{it.isNotEmpty()})
            val bytes=Backup.encode(snapshot,secret)
            requireNotNull(getApplication<Application>().contentResolver.openOutputStream(uri,"wt")).use{it.write(bytes)}
        }
        status=t("已导出加密备份","暗号化して保存しました","Encrypted backup saved")
    }
    fun readData(uri:Uri,password:String)=transfer(password,true){secret->
        proposed=withContext(Dispatchers.IO){
            requireNotNull(getApplication<Application>().contentResolver.openInputStream(uri)).use{Backup.decode(it,secret)}
        }
    }
    fun restoreData(applySettings:Boolean){
        val data=proposed?:return
        proposed=null
        transfer("",true){
            val original=c
            val updated=withContext(Dispatchers.IO){
                val ids=(listOf(original.v("session"))+sessions+vault.chatKeys()).distinct()
                val add=mergeChats(ids.map{vault.history(it)},data.chats)
                val archived=(add.keys+ids.filter{it!=original.v("session")}).distinct()
                val config=original+(if(applySettings)data.settings else emptyMap())+("archive" to archived.joinToString(","))
                vault.change(config,emptySet(),add)
                config to add.size
            }
            c=updated.first
            status=t("已合并 "+updated.second+" 个会话，保留现有记录","追加した会話数 "+updated.second,"Conversations added · "+updated.second)
        }
    }
    fun deleteLine(index:Int){
        if(index !in history.indices || dataBusy)return
        stopMic();stop()
        val rows=withoutLine(history,index)
        if(!temporary)vault.change(c,emptySet(),mapOf(c.v("session") to rows))
        recentGreeting=null
        history=rows
    }
    fun deleteChat(all:Boolean=false){
        if(dataBusy)return
        stopMic();stop()
        if(!temporary || all){
            val (cfg,deleted)=deleteSessions(c,vault.chatKeys(),all)
            vault.change(cfg,deleted,emptyMap())
            c=cfg
        }
        recentGreeting=null
        history=emptyList()
        draft="";clearPhoto()
    }
    fun sessionHint(id:String)=vault.history(id).firstOrNull()?.optString("content")?.take(18)?.replace("\n"," ")
        ?.takeIf{it.isNotBlank()}?:id.takeLast(6)
    init {
        if(c.v("tier")=="low" && c.on("device"))c=c+("device" to "0")
    }
    val sessions get()=c.v("archive").split(",").filter{it.isNotEmpty()}
    fun t(zh:String,ja:String,en:String)=when(c.v("ui")){"ja"->ja;"en"->en;else->zh}
    fun set(key:String,value:String){
        if(key=="asr" || key=="asrLang") {
            stopMic()
            status=""
        }
        val old=c.v(key)
        if(key=="base" && value!=old)c=c+("schema" to "0")
        c=c+(key to value)
        if(key=="base" || key=="voice" || key=="gw") {
            val secret=mapOf("base" to "key","voice" to "token","gw" to "gwKey").getValue(key)
            c=c+(secret to "")
        }
    }
    fun save(){if(!dataBusy)vault.save("config",JSONObject(c).toString())}
    fun session(id:String?=null,temp:Boolean=false){
        stopMic();stop()
        if(!temp){
            val old=c.v("session")
            val selected=id?:"mobile-"+UUID.randomUUID()
            val keepOld=if((!temporary && history.isNotEmpty()) || old in vault.chatKeys())listOf(old) else emptyList()
            set("archive",((keepOld+sessions).distinct()-selected).joinToString(","))
            set("session",selected)
            save()
        }
        recentGreeting=null
        temporary=temp
        history=if(temp)emptyList() else vault.history(c.v("session"))
        caption="";draft="";clearPhoto()
    }
    fun reveal(){
        controls=true
        hide?.cancel()
        hide=viewModelScope.launch{delay(5000);controls=false}
    }
    fun stop(){
        if(answer?.isActive==true && c.on("device"))status=""
        greetingActive=false
        cue("")
        answer?.cancel()
        primeJob?.cancel()
        clearCaption()
        reset?.cancel()
        audio.interrupt()
        mode=if(listening)"listen" else "idle"
        emotion="neutral"
    }
    fun stopMic(){
        mic?.cancel();listening=false
        if(mode=="listen")mode="idle"
    }
    override fun onCleared(){
        answer?.cancel()
        CoroutineScope(Dispatchers.IO).launch {deviceChat.unload();local.unload();haya.unload()}
        super.onCleared()
    }
    fun releaseEngines(){
        if(foreground && mode!="idle")return
        stopLoading()
        viewModelScope.launch(Dispatchers.IO){deviceChat.unload();local.unload();haya.unload()}
    }
    // Keep the loaded model resident when the activity goes to the background:
    // reloading them for every question was the main source of the multi-minute wait.
    fun pause(){primeJob?.cancel();foreground=false;stopMic();stop();save()}
    private fun report(e:Throwable){
        status=when{
            e is PlanError->planText(e.kind)
            e.message=="Expected Japanese in ja"->t("模型未生成日语原文，请重试或更换模型","日本語の応答がありません。モデルを変更してください","Japanese reply missing. Try another model.")
            e.message in listOf("Expected JSON segments","Missing ja / zh","Incomplete bilingual reply","Invalid segment boundary")->
                t("双语格式不完整，请更换模型或启用 JSON Schema","日中の形式が不完全です。モデルを変更してください","Invalid bilingual JSON. Try another model or JSON Schema.")
            else->(e.message?:e.javaClass.simpleName).take(130)
        }
        usageError=e is PlanError && (e.kind=="limit" || e.kind=="unavailable")
        reveal()
    }
    fun microphone(test:Boolean){
        if(listening){stopMic();return}
        if(c.v("asr")=="local" && !senseReady){
            status=t("请先导入 SenseVoice ZIP，或选预装中文","SenseVoice ZIP を読み込んでください","Import SenseVoice ZIP or select built-in Chinese")
            reveal()
            return
        }
        if(greetingActive)stop()
        listening=true;status=""
        if(mode=="idle")mode="listen"
        mic=viewModelScope.launch{
            try{
                audio.listen(c,{stop();caption=""}){ text->
                    if(test){status=text;stopMic()} else send(text)
                }
            } catch(e:CancellationException){throw e}
            catch(e:Exception){stopMic();report(e)}
        }
    }
    private fun task(greeting:Boolean=false,block:suspend ()->Unit){
        stop()
        greetingActive=greeting
        status=""
        mode="think"
        answer=viewModelScope.launch {
            try { block() }
            catch(e:TimeoutCancellationException){report(e)}
            catch(e:CancellationException){throw e}
            catch(e:Throwable){report(e)}
            finally {
                if(isActive) {
                    greetingActive=false
                    streaming=""
                    mode=if(listening)"listen" else "idle"
                    primeWhenIdle()
                    reset=viewModelScope.launch {delay(2000);emotion="neutral";clearCaption()}
                }
            }
        }
    }
    fun saveDoubaoCookie(cookie:String){
        val incoming=cookie.trim()
        val missing=DoubaoApi.missingCookies(incoming)
        if(missing.isNotEmpty()){
            dbMessage=t("登录 Cookie 不完整，缺少：","ログイン Cookie が不足：","Login cookies missing: ")+missing.joinToString(", ")
            return
        }
        val merged=LinkedHashMap<String,String>()
        for(part in c.v("dbCookie").split(';')+incoming.split(';')){
            val p=part.trim();val i=p.indexOf('=');if(i<=0)continue
            val k=p.substring(0,i).trim();val v=p.substring(i+1).trim()
            if(k.isNotEmpty() && v.isNotEmpty())merged[k]=v
        }
        set("dbCookie",merged.entries.joinToString("; "){it.key+"="+it.value})
        if(c.v("dbDevice").isBlank())set("dbDevice",DoubaoApi.newDeviceId())
        if(c.v("dbWeb").isBlank())set("dbWeb",DoubaoApi.newWebId())
        dbModels=DoubaoApi.models()
        if(dbModels.none{it.id==c.v("dbModel")})set("dbModel","deepseek-v4-flash")
        dbMessage=t("已登录豆包 · 仅应用打开时直接请求","豆包にログイン済み","Signed in to Doubao")
        save()
    }
    fun clearDoubaoLogin(){
        set("dbCookie","");set("dbDevice","");set("dbWeb","");dbModels=emptyList();dbMessage="";save()
    }
    fun refreshDoubaoModels(){
        if(!DoubaoApi.loggedIn(c.v("dbCookie"))){
            dbMessage=t("请先点「登录豆包」完成应用内登录","先に豆包へログインしてください","Sign in to Doubao first")
            return
        }
        dbModels=DoubaoApi.models()
        if(dbModels.none{it.id==c.v("dbModel")})set("dbModel","deepseek-v4-flash")
        dbMessage=t("已加载 ${dbModels.size} 个内置模型","${dbModels.size} 件の内蔵モデル","Loaded ${dbModels.size} built-in models")
        save()
    }
    fun test()=task {
        check(!c.on("plan"))
        check(!c.on("device") || c.canWarm(BuildConfig.BUNDLED_LLM,panel=="wizard"))
        if(c.on("device")){
            status="LiteV3B …"
            status=deviceChat.answer(emptyList(),"今天有什么好玩的？").reply.take(80)
            return@task
        }
        val test=c+("session" to "check-"+UUID.randomUUID())
        status=withTimeout(if(c.on("db"))90000 else 45000){Net.chat(test,"Reply OK.",emptyList(),"OK?").first{it.isNotBlank()}}.take(50)
    }
    fun importHaya(uri:Uri)=task{
        haya.install(uri)
        voiceReady=haya.ready()
        status="✓ HayaKoe · Yachiyo"
    }
    fun sampleIdle()=task{
        val line=idleExtras.getValue(DayPart.at(ZonedDateTime.now().hour)).random()
        val pcm=if(!BuildConfig.BUNDLED_AVATAR || c.speed("ja")!=1f)speech(line.ja,"ja") else withContext(Dispatchers.IO){
            getApplication<Application>().assets.open(idlePath(line.ja)).use{Signal.readWav(it.readBytes())}
        }
        audio.play(pcm){mode="speak";status=line.ja+"\n"+line.zh;cue(line.action)}
    }
    fun preview()=task{
        val text=c.v("sample").ifBlank{"こんにちは、今日はどうだった？"}
        val start=SystemClock.elapsedRealtime()
        val pcm=speech(text,"ja")
        val elapsed=SystemClock.elapsedRealtime()-start
        audio.play(pcm){mode="speak";emotion=mood(text)}
        status="✓ HayaKoe · "+(elapsed/1000.0)+" s"
    }
    private fun send(raw:String,jpeg:String?=null,automatic:Boolean=false,greeting:Greeting?=null,
                     now:ZonedDateTime=ZonedDateTime.now(),idle:Boolean=false):Boolean{
        val input=raw.trim()
        if(input.isEmpty())return false
        if(temporary && c.on("gateway")){
            status=t("Gateway 会保存对话，请切换直连","一時会話は直接接続のみ","Temporary chats require direct mode")
            reveal();return false
        }
        val cfg=c
        val device=cfg.on("device")
        if(device && jpeg!=null){
            status=t("端侧模型仅支持文字，请移除图片或切换模型","画像には別のモデルが必要です","On-device chat is text-only. Remove the image or switch models.")
            reveal()
            return false
        }
        if(cfg.on("db") && jpeg!=null){
            status=t("豆包 API 暂不支持图片输入，请移除图片或切换模型","豆包 API は画像に対応していません","Doubao API does not support images yet. Remove the image or switch models.")
            reveal()
            return false
        }
        val localGreeting=greeting!=null && (idle || device || !cfg.on("aiGreet") || !cfg.hasChatRoute(account=="ready"))
        if(!localGreeting && cfg.on("plan") && (account!="ready" || accountBusy || cfg.v("planModel").isBlank())){
            status=planText(when(account){"identity"->"permission";"ready"->"models";else->"reauthorize"})
            reveal();return false
        }
        val jp=cfg.on("bilingual")
        val spoken=if(jp)"ja" else cfg.v("spoken").takeUnless{it=="auto"}?:if(automatic)cfg.v("ui") else language(input)
        val sub=cfg.v("sub").takeUnless{it=="auto"}?:spoken
        val dual=sub!=spoken
        val prompt=if(device)"" else promptFor(cfg,persona,temporary,automatic,spoken,sub,now)
        // Only the last greeting is conversational context. Never persist the trigger as a user turn.
        val context=if(device)history else recentGreeting?.let{history+message("assistant",it)}?:history
        if(!automatic){
            recentGreeting=null
            unanswered=false
            history=history+message("user",if(jpeg==null)input else t("［图片］","［画像］","[Image]")+" "+input)
        }
        if(!temporary && !automatic)vault.save(cfg.v("session"),JSONArray(history).toString())
        caption=""
        task(greeting=greeting!=null) {
            val parser=Sentences(dual)
            val bilingual=Bilingual()
            fun parse(token:String,end:Boolean=false)=if(jp)bilingual.push(token,end) else parser.push(token,end)
            var full=""
            var shown=""
            var performed=false
            var canSpeak=voiceReady && !cfg.on("mute") && spoken=="ja"
            if(!canSpeak && !cfg.on("mute") && greeting==null){
                status=if(!voiceReady)t("请在发声设置导入 HayaKoe 包","音声設定で HayaKoe を読み込んでください","Import HayaKoe in Voice")
                    else t("HayaKoe 仅支持日语，其他语言只显示字幕","日本語以外は字幕のみです","HayaKoe speaks Japanese only. Other languages use captions.")
                reveal()
            }
            var completed=false
            val subLang=if(jp)"zh" else sub
            // Speech is already Japanese; the Chinese subtitle is the only part needing a
            // translation pass, so it must never block the voice (bilingual toggle or not).
            val jaPair=spoken=="ja" && subLang=="zh"
            val cards=java.util.concurrent.ConcurrentHashMap<String,String>()
            val presented=java.util.concurrent.atomic.AtomicBoolean(false)
            val answerScope=CoroutineScope(currentCoroutineContext())
            var subtitleWork:Job?=null
            try {
                val lines=if(localGreeting){
                    val line=requireNotNull(greeting).line(jp,spoken,sub)
                    full=line.speech
                    flowOf(line)
                }else if(device)channelFlow {
                    val loading=t("首次准备端侧模型…","端末モデルを準備中…","Preparing local model…")
                    if(!deviceChat.installed)status=loading
                    val start=SystemClock.elapsedRealtime()
                    val active=coroutineContext.job
                    val captionsOn=cfg.on("captions")
                    val needZh=captionsOn && (!jp || cfg.v("captionMode")!="ja")
                    val needJa=canSpeak || (captionsOn && (!jp || cfg.v("captionMode")!="zh"))
                    fun preview(text:String){
                        if(!captionsOn || presented.get())return
                        if(jp && cfg.v("captionMode") in listOf("ja","zh") && phraseLanguage(text)!=cfg.v("captionMode"))return
                        answerScope.launch(Dispatchers.Main.immediate){
                            if(active.isActive && !presented.get())streaming=text.takeLast(120)
                        }
                    }
                    // P1 does not rewrite Japanese replies. Send completed Japanese sentences
                    // to HayaKoe immediately. Other answers must pass the final fact check first.
                    val streamVoice=jaPair && canSpeak && input.any{it in 'ぁ'..'ヿ'}
                    var sent=0
                    var first=true
                    val result=try{
                        deviceChat.answer(context,input){partial->
                            if(first){
                                first=false
                                android.util.Log.i("LunaPerf","first token ms="+(SystemClock.elapsedRealtime()-start))
                            }
                            preview(partial)
                            if(streamVoice && partial.last() in "。！？!?"){
                                val ready=devicePhrases(partial)
                                while(sent<ready.size && phraseLanguage(ready[sent])=="ja"){
                                    if(!trySend(Line(ready[sent],"")).isSuccess)break
                                    sent++
                                }
                            }
                        }
                    }finally{if(status==loading && active.isActive)status=""}
                    full=result.reply
                    val phrases=devicePhrases(full)
                    if(jaPair && result.bilingual.isNotEmpty()){
                        for(b in result.bilingual)send(Line(b.ja,b.zh))
                    }else if(jaPair){
                        if(sent==0)preview(phrases.firstOrNull().orEmpty())
                        val japanese=phrases.filter{phraseLanguage(it)=="ja"}
                        if(needZh && japanese.isNotEmpty()){
                            subtitleWork=answerScope.launch{
                                for(p in japanese){
                                    ensureActive()
                                    val translated=deviceChat.caption(p,"zh")
                                    if(translated.isNotBlank()){
                                        cards[p]=translated
                                        pair?.let{if(it.speech==p)pair=it.copy(caption=translated)}
                                    }
                                }
                            }
                        }
                        for(phrase in phrases.drop(sent)){
                            if(phraseLanguage(phrase)=="ja")send(Line(phrase,cards[phrase].orEmpty()))
                            else{
                                val ja=if(needJa)deviceChat.caption(phrase,"ja") else ""
                                send(Line(ja,phrase))
                            }
                        }
                    }else for(phrase in phrases)send(deviceChat.line(phrase,spoken,subLang))
                }else flow {
                    withTimeout(if(greeting==null)180000L else 20000L){
                        val response=if(cfg.on("plan"))plan.chat(cfg.v("planModel"),prompt,context,input,jpeg)
                            else withContext(Dispatchers.Default){Net.chat(cfg,prompt,context,input,jpeg)}
                        response.flowOn(Dispatchers.IO).collect{ token->
                            full+=token
                            if(!jp && !dual && (mode!="speak" || !canSpeak))caption=full.takeLast(160)
                            for(line in parse(token)) emit(line)
                        }
                    }
                    for(line in parse("",true)) emit(line)
                }
                lines.buffer(if(device)4 else 32).map{line->
                    // Only fixed, authored idle lines use locally baked audio. Never substitute a chat reply.
                    val localPcm=if(canSpeak && idle && localGreeting && spoken=="ja" && !cfg.on("mute") &&
                        BuildConfig.BUNDLED_AVATAR && cfg.speed(spoken)==1f)withContext(Dispatchers.IO){
                        runCatching{getApplication<Application>().assets.open(idlePath(line.speech)).use{Signal.readWav(it.readBytes())}}.getOrNull()
                    } else null
                    val pcm=localPcm ?: if(!canSpeak || line.speech.isBlank())null else try {
                        speech(line.speech,spoken,cfg.speed(spoken))
                    }catch(e:CancellationException){throw e}
                    catch(e:Exception){canSpeak=false;report(e);null}
                    line to pcm
                }.buffer(1).collect{(queued,pcm)->
                    val line=cards[queued.speech]?.let{queued.copy(caption=it)}?:queued
                    shown+=if(jp || jaPair)line.display()+"\n" else line.caption
                    fun present(){
                        presented.set(true)
                        streaming=""
                        val visibleLine=cards[line.speech]?.let{line.copy(caption=it)}?:line
                        if(device && line.speech.isBlank()){
                            pair=null
                            caption=line.caption
                        }else if(jp || jaPair){caption="";pair=visibleLine} else caption=if(pcm==null)shown.takeLast(160) else line.caption
                        if(!performed && cfg.on("autoActions")){
                            val action=(if(localGreeting)greeting?.action else null) ?: gestureFor(if(automatic)"" else input,line.speech+" "+line.caption)
                            if(action.isNotEmpty()){
                                cue(action)
                                performed=true
                            }
                        }
                        if(greeting!=null)recentGreeting=if(jp)shown.trim() else line.speech
                        emotion=line.emotion.ifEmpty{mood(line.speech+line.caption)}
                    }
                    if(pcm!=null){
                        android.util.Log.i("LunaPerf","play queued bytes=${pcm.size}")
                        audio.play(pcm){mode="speak";present()}
                        mode="think"
                    }else{
                        present()
                        if(jp || jaPair || greeting!=null)delay((line.speech.ifBlank{line.caption}.length*115L).coerceIn(1200,3800))
                    }
                }
                check(full.isNotBlank()){"Empty response"}
                completed=true
            } catch(e:PlanError) {
                clearCaption()
                if(e.kind=="reauthorize" || e.kind=="permission")account=plan.state()
                throw e
            } finally {
                subtitleWork?.cancel()
                if(greeting==null && !temporary && c.v("session")==cfg.v("session") && currentCoroutineContext().isActive){
                    if(completed)history=history+message("assistant",(if(jp && !device)shown else full).trim())
                    vault.save(cfg.v("session"),JSONArray(history).toString())
                } else if(temporary && currentCoroutineContext().isActive && completed){
                    history=history+message("assistant",(if(jp && !device)shown else full).trim())
                }
            }
        }
        return true
    }
}
