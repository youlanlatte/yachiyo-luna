package luna

import android.Manifest
import android.annotation.SuppressLint
import android.content.*
import android.content.pm.PackageManager
import android.graphics.PixelFormat
import android.net.Uri
import android.os.*
import android.provider.Settings
import android.view.*
import android.webkit.*
import androidx.activity.*
import androidx.activity.compose.*
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.zIndex
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.*
import android.widget.FrameLayout
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.JSONObject
import kotlin.math.roundToInt

private const val HOST="luna.invalid"
@SuppressLint("SetJavaScriptEnabled")
class Stage(context:Context,private val vm:Companion):WebView(context){
    private val staticAssets=setOf("index.html","stage.js","gestures.js","avatar.js","timing.js",
        "avatar-lib.js","avatar.vrm","rest.png")
    private var avatarKey=""
    private var latest=""
    @Volatile private var preview=false
    @Volatile private var imported=false
    private var paused=false
    private var floating=false

    fun showModel(){
        val custom=if(vm.customAvatar || vm.previewingModel)"&custom=1" else ""
        val key=if(vm.hasAvatar)"vrm="+vm.avatarRevision+custom else "empty="+vm.avatarRevision
        if(key==avatarKey)return
        avatarKey=key
        preview=vm.previewingModel
        imported=vm.customAvatar
        loadUrl("https://$HOST/index.html?"+key)
    }
    fun switchWindow(pet:Boolean){
        floating=pet
        evaluateJavascript("window.setPet && setPet($pet)",null)
    }
    fun suspendStage(value:Boolean){
        paused=value
        if(!value)onResume()
        evaluateJavascript("window.setPaused && setPaused($value)",null)
        if(value)onPause()
    }
    init {
        setBackgroundColor(0)
        settings.apply {
            javaScriptEnabled=true
            allowFileAccess=false
            allowContentAccess=false
            cacheMode=WebSettings.LOAD_NO_CACHE
        }
        webChromeClient=object:WebChromeClient(){
            override fun onReceivedTitle(view:WebView,title:String?){
                val prefix="luna/"+vm.avatarRevision+"/"
                if(title==null || !title.startsWith(prefix))return
                val state=title.removePrefix(prefix)
                if(state !in setOf("ready","failed","lost","unsupported","loading"))return
                if(!vm.hasAvatar)return
                vm.stageResult(state)
                preview=vm.previewingModel
                imported=vm.customAvatar
            }
        }
        webViewClient=object:WebViewClient(){
            override fun onPageFinished(view:WebView,url:String){
                if(latest.isNotEmpty())evaluateJavascript(latest,null)
                switchWindow(floating)
                suspendStage(paused)
            }
            override fun shouldOverrideUrlLoading(view:WebView,request:WebResourceRequest)=true
            override fun shouldInterceptRequest(view:WebView,request:WebResourceRequest):WebResourceResponse{
                val uri=request.url
                val path=uri.path.orEmpty().trimStart('/')
                if(uri.scheme=="https" && uri.host==HOST && path in staticAssets && ".." !in path && path.matches(Regex("[a-zA-Z0-9_./-]+"))){
                    if(path.endsWith(".gguf",true))return WebResourceResponse("text/plain",null,404,"Missing",emptyMap(),null)
                    val type=when(path.substringAfterLast('.')){
                        "html"->"text/html"
                        "js"->"application/javascript"
                        "png"->"image/png"
                        "json"->"application/json"
                        else->"application/octet-stream"
                    }
                    try {return WebResourceResponse(type,if(type.startsWith("text") || type.endsWith("script") || type.endsWith("json"))"UTF-8" else null,if(path=="avatar.vrm" && (preview || imported))
                        AvatarFile.open(context.noBackupFilesDir,preview)
                    else if(path=="avatar.vrm")context.assets.open("default.vrm")
                    else context.assets.open(path))}
                    catch(_:Exception){}
                }
                return WebResourceResponse("text/plain",null,404,"Missing",emptyMap(),null)
            }
        }

    }
    fun frame(vm:Companion,m:Meter){
        val packet=obj("mode" to vm.mode,"mood" to vm.emotion,"quality" to vm.c.v("quality").toInt(),
            "covered" to (vm.panel!="home" && (vm.panel!="settings" || vm.step !in 4..5) &&
                (vm.panel!="wizard" || setupPages.getOrNull(vm.step) !in 4..5)),
            "autoActions" to vm.c.on("autoActions"),"full" to vm.c.on("fullBody"),"cue" to vm.gesture,"serial" to vm.gestureSerial,"bins" to m.bins,"lip" to m.lip)
        latest="window.pendingState=$packet;window.feed && feed(window.pendingState)"
        evaluateJavascript(latest,null)
    }
}

class MainActivity:ComponentActivity(){
    private val vm by viewModels<Companion>()
    private lateinit var stage:Stage
    private var floating:Stage?=null
    private lateinit var host:FrameLayout
    private var awaitOverlay=false
    private val screen=object:BroadcastReceiver(){
        override fun onReceive(context:Context,intent:Intent){
            if(intent.action==Intent.ACTION_SCREEN_OFF){vm.foreground=false;stage.suspendStage(true)}
            else if(floating!=null || lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED))stage.suspendStage(false)
        }
    }
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        enableEdgeToEdge()
        val insets=WindowCompat.getInsetsController(window,window.decorView)
        insets.systemBarsBehavior=WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        insets.hide(WindowInsetsCompat.Type.systemBars())
        stage=Stage(this,vm)
        host=FrameLayout(this).also{it.addView(stage,FrameLayout.LayoutParams(-1,-1))}
        registerReceiver(screen,IntentFilter(Intent.ACTION_SCREEN_OFF).apply{addAction(Intent.ACTION_SCREEN_ON)})
        setContent{
            val dark=isSystemInDarkTheme()
            val scheme=if(dark)darkColorScheme(primary=Color(0xff9aece3),onPrimary=Color(0xff143635),
                primaryContainer=Color(0xff184b4f),onPrimaryContainer=Color(0xffd7faf4),
                secondary=Color(0xffffbacd),secondaryContainer=Color(0xff493044),onSecondaryContainer=Color(0xffffe2eb),
                surface=Color(0xff232138),onSurface=Color(0xfffff7f2),surfaceVariant=Color(0xff37334d),
                onSurfaceVariant=Color(0xffdcd5e5),outline=Color(0xff928ca5))
                else lightColorScheme(primary=Color(0xff126b68),onPrimary=Color.White,
                    primaryContainer=Color(0xffd4f3ed),onPrimaryContainer=Color(0xff153f40),
                    secondary=Color(0xff93465e),secondaryContainer=Color(0xffffe1e9),onSecondaryContainer=Color(0xff613549),
                    surface=Color(0xfffffaf6),onSurface=Color(0xff28243f),surfaceVariant=Color(0xffeeeaf4),
                    onSurfaceVariant=Color(0xff51495d),outline=Color(0xff817986))
            MaterialTheme(colorScheme=scheme,shapes=Shapes(extraSmall=RoundedCornerShape(12.dp),
                small=RoundedCornerShape(16.dp),medium=RoundedCornerShape(18.dp),large=RoundedCornerShape(23.dp))) {
                LaunchedEffect(vm.c.on("keep")){
                    if(vm.c.on("keep"))window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                LaunchedEffect(vm.launchId,vm.foreground,vm.stageState,vm.panel){
                    vm.greetWhenReady()
                }
                LaunchedEffect(vm.hasAvatar,vm.avatarRevision){stage.showModel()}
                LaunchedEffect(vm.stageState,vm.avatarRevision){
                    if(vm.stageState=="loading"){
                        delay(45000)
                        if(vm.stageState=="loading")vm.stageResult("failed")
                    }
                }
                // Keep high-frequency PCM changes out of the Compose tree. The last
                // meter reading is replayed on a pose, quality or visibility change.
                LaunchedEffect(stage){
                    val pose=snapshotFlow{
                        listOf(vm.mode,vm.emotion,vm.gestureSerial,vm.c.v("quality"),vm.c.on("fullBody"),vm.c.on("autoActions"),
                            vm.foreground,vm.panel,vm.step,vm.avatarRevision)
                    }
                    combine(pose,vm.audio.meter){_,meter->meter}.conflate().collect{meter->
                        stage.frame(vm,meter)
                        if(meter.bins.isNotEmpty())delay(16)
                    }
                }
                Box(Modifier.fillMaxSize().background(Color(0xff382537))){
                    AndroidView(factory={host},modifier=Modifier.fillMaxSize())
                    Box(Modifier.fillMaxSize().clickable(interactionSource=remember { MutableInteractionSource() }, indication=null) {
                        vm.reveal()
                        vm.stageTapped()
                        if(vm.c.on("touchActions"))stage.evaluateJavascript("window.touch && touch()",null)
                    })
                    SurfaceUI(vm,::overlay){name->
                        stage.evaluateJavascript("window.previewGesture && previewGesture("+JSONObject.quote(name)+")",null)
                    }
                    EngineLoadPanel(vm)
                }
            }
        }
    }
    override fun onNewIntent(intent:Intent){
        super.onNewIntent(intent)
        if(intent.action==Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER))vm.launchFromIcon()
    }
    override fun onUserInteraction(){super.onUserInteraction();vm.touched();if(vm.controls)vm.reveal()}
    override fun onPause(){vm.foreground=false;super.onPause()}
    override fun onResume(){
        super.onResume();stage.suspendStage(false);vm.foreground=true;vm.resumeModel();vm.touched()
        if(awaitOverlay){awaitOverlay=false;if(Settings.canDrawOverlays(this))overlay()}
        else removePet()
    }
    override fun onStop(){vm.pause();if(floating==null)stage.suspendStage(true) else stage.frame(vm,Meter());super.onStop()}
    override fun onTrimMemory(level:Int){
        super.onTrimMemory(level)
        if(level>=ComponentCallbacks2.TRIM_MEMORY_COMPLETE)vm.releaseEngines()
    }
    override fun onDestroy(){
        removePet();unregisterReceiver(screen)
        (stage.parent as? ViewGroup)?.removeView(stage)
        stage.destroy();super.onDestroy()
    }
    private fun removePet(){
        val view=floating?:return
        windowManager.removeViewImmediate(view)
        floating=null
        view.setOnTouchListener(null)
        host.addView(view,FrameLayout.LayoutParams(-1,-1))
        view.switchWindow(false)
    }
    @SuppressLint("ClickableViewAccessibility")
    private fun overlay(){
        if(vm.stageState!="ready"){
            vm.panel="settings";vm.step=5
            return
        }
        if(!Settings.canDrawOverlays(this)){
            awaitOverlay=true
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,Uri.parse("package:$packageName")))
            return
        }
        if(floating!=null){removePet();return}
        val d=resources.displayMetrics.density
        val p=WindowManager.LayoutParams((154*d).toInt(),(322*d).toInt(),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,PixelFormat.TRANSLUCENT)
        p.gravity=Gravity.TOP or Gravity.START
        val view=stage
        var x=0f;var y=0f
        view.setOnTouchListener{_,event->
            when(event.actionMasked){
                MotionEvent.ACTION_DOWN->{x=event.rawX-p.x;y=event.rawY-p.y}
                MotionEvent.ACTION_MOVE->{p.x=(event.rawX-x).toInt();p.y=(event.rawY-y).toInt();windowManager.updateViewLayout(view,p)}
                MotionEvent.ACTION_UP->if(event.eventTime-event.downTime<190){
                    removePet()
                    startActivity(Intent(this,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
                }
            };true
        }
        // Reparent the existing WebView. One GL context and one avatar.
        host.removeView(view)
        try{
            windowManager.addView(view,p)
        }catch(_:RuntimeException){
            view.setOnTouchListener(null)
            if(view.parent==null)host.addView(view,FrameLayout.LayoutParams(-1,-1))
            vm.status=vm.t("悬浮窗无法打开","フロート表示に失敗しました","Unable to open overlay")
            return
        }
        floating=view
        view.switchWindow(true)
        moveTaskToBack(true)
    }
}

@Composable
private fun BoxScope.SurfaceUI(vm:Companion,overlay:()->Unit,previewGesture:(String)->Unit)=with(vm){
    val context=androidx.compose.ui.platform.LocalContext.current
    val wizard=panel=="wizard"
    val page=if(wizard)setupPages[step] else step
    val permission=rememberLauncherForActivityResult(RequestPermission()){ok->
        if(ok && (page==3 || panel=="home"))microphone(panel!="home") else if(ok)status="✓"
        if(!ok)status=t("未授予麦克风权限","マイクが許可されていません","Microphone denied")
    }
    val packPicker=rememberLauncherForActivityResult(OpenDocument()){it?.let(::importHaya)}
    val senseFile=rememberLauncherForActivityResult(OpenDocument()){it?.let{u->install(u)}}
    val avatarPicker=rememberLauncherForActivityResult(OpenDocument()){it?.let(::importAvatar)}
    val doubaoLogin=rememberLauncherForActivityResult(StartActivityForResult()){result->
        if(result.resultCode==android.app.Activity.RESULT_OK){
            result.data?.getStringExtra("cookie")?.let{saveDoubaoCookie(it)}
        }
    }
    fun record(){
        if(context.checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED)
            microphone(panel!="home") else permission.launch(Manifest.permission.RECORD_AUDIO)
    }
    fun home(){
        stopMic();stop()
        if(wizard){
            set("setup091","1");set("setupPage","0")
        }
        set("ready","1");save();panel="home";controls=false;step=0;status=""
        if(wizard)resumeModel()
    }
    fun back(){
        if(dataBusy)return
        when(panel){
            "dataHistory"->{status="";panel="history"}
            "dataSettings","about"->{status="";panel="settings"}
            "write"->{clearPhoto();home()}
            else->home()
        }
    }
    BackHandler(panel!="home" || controls){
        when {
            wizard && (accountBusy || avatarBusy)->Unit
            wizard && step>0->guideStep(step-1)
            wizard && c.on("setup091")->{panel="settings";resumeModel()}
            wizard->(context as? android.app.Activity)?.moveTaskToBack(true)
            panel!="home"->back()
            else->controls=false
        }
    }
    if(panel=="home"){
        if(temporary) Text(t("临时","一時","Temporary"),Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(6.dp),color=Color.White)
        if(listening && !controls)Box(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(12.dp).size(8.dp).background(Color(0xff66f2df),RoundedCornerShape(4.dp)))
        val eligible=canInitiate
        LaunchedEffect(eligible,c.v("initiative")){
            if(eligible)waitForOpening(c.intervalMs())
        }
        StageText(vm,Modifier.align(Alignment.BottomCenter))
        AnimatedVisibility(controls,Modifier.align(Alignment.BottomCenter),enter=fadeIn(),exit=fadeOut()){
            Column(Modifier.safeDrawingPadding().imePadding().widthIn(max=750.dp).padding(horizontal=10.dp,vertical=12.dp),horizontalAlignment=Alignment.CenterHorizontally){
                if(status.isNotBlank()) Notice(status)
                if(showUsage)Surface(shape=RoundedCornerShape(16.dp)){UsageLink(vm)}
                LunaDock(vm,::record,overlay)
            }
        }
        return@with
    }
    when(panel){
        "write"->{Composer(vm,::back);return@with}
        "history"->{Journal(vm,::home);return@with}
        "about"->{About(vm,::back);return@with}
        "dataSettings","dataHistory"->{DataPanel(vm,::back);return@with}
    }
    val titles=listOf(
        if(wizard)t("选择你的平板性能指标","端末の性能","Choose your device tier") else t("通用设置","基本設定","General"),
        t("八千代怎么称呼您？","どうお呼びしますか？","What should I call you?"),
        t("为八千代选择智能体","AI を選ぶ","Choose Yachiyo’s agent"),
        t("收音","マイク","Voice input"),
        t("发声","音声","Voice output"),
        t("舞台","ステージ","Stage"),
        t("权限","権限","Permissions"),
        t("主动搭话、打断与亲热程度","会話と割り込み","Conversation and interruption"))
    var trying by remember(panel,step){mutableStateOf("")}
    if(trying.isNotEmpty()){
        LaunchedEffect(trying){
            previewGesture(trying)
            delay(vrmMotions[trying]?.second ?: when(trying){"dance"->6900L;"sleeve","echo","reach","prayer","cheer"->4550L;else->3550L})
            trying=""
        }
        DisposableEffect(Unit){onDispose{previewGesture("")}}
        BackHandler{trying=""}
        Box(Modifier.fillMaxSize().zIndex(3f).clickable(remember { MutableInteractionSource() },indication=null){trying=""}){
            FilledTonalButton(onClick={trying=""},modifier=Modifier.align(if(trying=="dance") Alignment.BottomEnd else Alignment.BottomCenter)
                .navigationBarsPadding().padding(16.dp)){Text(t("返回预览","プレビューに戻る","Back to preview"))}
        }
    }
    val preview=trying.isEmpty() && page==5 && stageState=="ready"
    if(preview)Captions(c,Line("星がきれいだね。","星星真美啊。"),"",false,
        Modifier.align(Alignment.BottomCenter).then(if(androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp>720)
            Modifier.padding(end=432.dp) else Modifier.padding(bottom=(androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp*.50f).dp)))
    if(wizard && trying.isEmpty())Box(Modifier.fillMaxSize().background(Color(0xff18152e).copy(alpha=if(preview).06f else .40f))
        .clickable(remember{MutableInteractionSource()},indication=null){})
    BoxWithConstraints(Modifier.fillMaxSize().alpha(if(trying.isEmpty())1f else 0f).safeDrawingPadding().imePadding()){
        val wide=maxWidth>720.dp
        val card=if(wizard && !preview) Modifier.align(Alignment.Center).widthIn(max=560.dp).fillMaxWidth().fillMaxHeight(if(maxHeight<560.dp)1f else .90f)
            else if(wide) Modifier.align(Alignment.CenterEnd).widthIn(max=444.dp).fillMaxHeight(if(maxHeight<500.dp)1f else if(preview).76f else .94f)
            else Modifier.align(Alignment.BottomCenter).fillMaxWidth().fillMaxHeight(if(maxHeight<500.dp)1f else if(preview).55f else .79f)
        val tight=maxHeight<530.dp
        Surface(card.padding(if(tight)6.dp else 14.dp),shape=RoundedCornerShape(28.dp),
            shadowElevation=14.dp,border=BorderStroke(1.dp,Color.White.copy(alpha=.21f)),
            contentColor=MaterialTheme.colorScheme.onSurface,color=MaterialTheme.colorScheme.surface.copy(alpha=.98f)){
            Column{
                SettingsHeader(vm,titles[page],tight,::home)
                Column(Modifier.weight(1f).padding(horizontal=16.dp,vertical=6.dp)){
                key(page,wizard){
                    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical=10.dp),verticalArrangement=Arrangement.spacedBy(8.dp)){
                        when(page){
                            0->{
                                Choices(vm,"ui",listOf("zh","ja","en"),listOf("简体中文","日本語","English"))
                                PerformanceOptions(vm)
                                if(!wizard){
                                    FilledTonalButton(onClick={openGuide()},enabled=!accountBusy,modifier=Modifier.fillMaxWidth()){
                                        Text(t("重新运行八步引导","初期設定をやり直す","Run setup again"))
                                    }
                                    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(8.dp)){
                                        TextButton(onClick={status="";panel="about"}){Text(t("关于八千代","アプリ紹介","About Luna"))}
                                        TextButton(onClick={status="";panel="dataSettings"}){Text(t("数据导入导出","データ管理","Import / export"))}
                                    }
                                }
                            }
                            1->{
                                Hint(t("写下喜欢的称呼，也可以留空。","好きな呼び方を入力してください。空欄でも構いません。","Enter a preferred name, or leave it blank."))
                                Field(vm,"title",t("希望八千代怎么叫你","呼び方","Preferred name"))
                                if(c.on("device"))Hint(t("启动问候会用这个称呼。端侧聊天仍然不添加人设提示词。","起動時の挨拶に使います。端末内モデルの指示は変更しません。","Used in launch greetings. No extra prompt is added to local chat."))
                                else MoreOptions(t("昵称、记忆与人设","名前・記憶・設定","Profile and memories")){
                                    Field(vm,"nick",t("昵称","ニックネーム","Nickname"))
                                    Field(vm,"memory",t("长期记忆与偏好","記憶と好み","Memories and preferences"),multi=true)
                                    Field(vm,"persona",t("自定义人设，留空用默认","人物設定（空欄で既定）","Persona override"),multi=true)
                                }
                            }
                            7->{
                                Text(t("亲热程度","親しみやすさ","Warmth"),fontWeight=FontWeight.SemiBold)
                                Choices(vm,"warmth",listOf("0","1","2"),listOf(t("礼貌","丁寧","Polite"),t("自然","自然","Natural"),t("亲切","親しげ","Warm")))
                                Text(t("主动搭话 · 空闲时间","自発的な会話・待ち時間","Start a conversation after"),fontWeight=FontWeight.SemiBold)
                                Choices(vm,"initiative",listOf("0","random","1","2","3"),
                                    listOf(t("关闭","オフ","Off"),t("随机","ランダム","Random"),"30 min","15 min","5 min"))
                                if(c.v("initiative")=="random")Text(t("每次进入空闲状态时，随机等待 5–30 分钟。",
                                    "待機に入るたびに 5～30 分の間でランダムに決めます。",
                                    "Each idle period starts a fresh 5–30 minute timer."),color=MaterialTheme.colorScheme.primary)
                                Text(t("仅前台空闲时触发，未回复不重复。分时台词不调用聊天模型。","待機中のみ、返信まで一度だけ。時間別セリフは AI を呼び出しません。","Once while idle. Timed lines do not call the chat model."),fontSize=12.sp)
                                Text(t("说话多久后打断朗读","読み上げに割り込むまで","Speech before interrupting playback"),fontWeight=FontWeight.SemiBold)
                                Choices(vm,"interruptMs",listOf("60","140","240","400"),listOf("60 ms","140 ms","240 ms","400 ms"))
                                Hint(t("越短越灵敏。环境嘈杂时可选 240 ms。系统识别使用系统自己的判定。","短いほど敏感です。システム認識は対象外です。","Shorter responds faster. Try 240 ms in noise. System recognition controls its own timing."))
                                Toggle(vm,"dnd",t("免打扰","おやすみ","Do not disturb"))
                                Toggle(vm,"greet",t("启动时问候","起動時の挨拶","Greet on launch"))
                                Toggle(vm,"idleLines",t("分时待机台词 · 120 条","時間別セリフ・120 種","120 time-based idle lines"))
                                Toggle(vm,"tapGreet",t("轻触舞台时搭话","タップでひとこと","Talk on stage tap"))
                                if(!c.on("device"))Toggle(vm,"aiGreet",t("AI 即兴问候","AI で挨拶を生成","Improvise greetings with AI"))
                                if(c.on("device"))Text(t("端侧使用分时问候，聊天不追加昵称、偏好和自定义人设。","端末では時間帯別の挨拶を使い、会話に設定を追加しません。","Local greetings follow device time. Chat omits profile instructions."),fontSize=12.sp)
                                else Text(t("按设备当地时间问候。默认使用本地台词，开启即兴后会消耗模型额度。连续轻触间隔至少 4 秒，倾听和回复时不插话。",
                                    "端末の時刻に合わせて挨拶します。通常は内蔵の台詞です。AI 利用時は利用枠を消費します。タップは 4 秒間隔で、会話中は割り込みません。",
                                    "Uses device time and built-in lines. AI greetings use model allowance. Taps are spaced 4 seconds apart and never interrupt a conversation."),fontSize=12.sp)
                            }
                            2->{
                                AgentOptions(vm)
                                if(c.on("device")){
                                    Text("Yachiyo LiteV3B · v25  /  "+BuildConfig.MODEL_LABEL,fontWeight=androidx.compose.ui.text.font.FontWeight.SemiBold)
                                    Text(t("离线运行 · 4096 tokens · 自动压缩旧对话。首次加载需约 1.5 GB 可用空间。端侧对话不加载人设提示词，不支持看图。",
                                        "オフライン · 4096 トークン · 履歴を自動圧縮。初回は約 1.5 GB の空きが必要です。システム指示なし。画像非対応。",
                                        "Offline · 4096 tokens · older turns compressed automatically. Allow 1.5 GB for first use. No system prompt or image input."))
                                } else if(c.on("db")){
                                    Text(t("豆包 2API · 应用内登录","豆包 API · アプリ内ログイン","Doubao API · in-app login"),fontWeight=FontWeight.SemiBold)
                                    Text(t("在应用内登录豆包网页获取登录态，随后直接请求豆包接口；不需要电脑、网关或 API Key。仅应用打开时使用，登录态保存在本机加密配置中。图片输入暂不支持。",
                                        "アプリ内で豆包にログインし、取得したログイン状態で直接豆包 API を呼び出します。PC やゲートウェイ、API Key は不要です。アプリを開いている間のみ動作し、ログイン状態は端末の暗号化設定に保存されます。画像入力は未対応です。",
                                        "Sign in to Doubao inside this app, then call Doubao directly with the captured login cookies. No PC, gateway or API key needed. Works only while the app is open; cookies are stored in encrypted local config. Image input is not supported yet."),fontSize=12.sp)
                                    val cookie=c.v("dbCookie")
                                    val logged=DoubaoApi.loggedIn(cookie)
                                    Text(if(logged) t("已登录豆包 · 登录 Cookie 已就绪","豆包にログイン済み","Signed in to Doubao")
                                        else t("尚未登录豆包","豆包に未ログイン","Not signed in to Doubao"),
                                        color=MaterialTheme.colorScheme.primary,fontWeight=FontWeight.SemiBold)
                                    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(8.dp)){
                                        Button(onClick={doubaoLogin.launch(Intent(context,DoubaoLoginActivity::class.java))}){
                                            Text(if(logged) t("重新登录豆包","再ログイン","Sign in again") else t("登录豆包","豆包にログイン","Sign in to Doubao"))
                                        }
                                        if(logged || cookie.isNotBlank()){
                                            TextButton(onClick={
                                                CookieManager.getInstance().removeAllCookies(null)
                                                CookieManager.getInstance().flush()
                                                clearDoubaoLogin()
                                            }){Text(t("退出登录","ログアウト","Sign out"))}
                                        }
                                    }
                                    if(dbModels.isNotEmpty()){
                                        var expanded by remember{mutableStateOf(false)}
                                        Box {
                                            OutlinedButton(onClick={expanded=true}){
                                                Text((dbModels.firstOrNull{it.id==c.v("dbModel")}?.label?:c.v("dbModel"))+"  ▾")
                                            }
                                            DropdownMenu(expanded,{expanded=false}){
                                                dbModels.forEach{option->
                                                    DropdownMenuItem(text={Text(option.label+"  ·  "+option.id)},onClick={
                                                        set("dbModel",option.id);save();expanded=false
                                                    })
                                                }
                                            }
                                        }
                                    }
                                    Field(vm,"dbModel","Model")
                                    Row(Modifier.horizontalScroll(rememberScrollState())){
                                        Button(onClick={refreshDoubaoModels()}){Text(t("读取内置模型","内蔵モデル","Load models"))}
                                        TextButton(onClick={set("dbModel","deepseek-v4-flash");save()}){Text("deepseek-v4-flash")}
                                        TextButton(onClick={set("dbModel","doubao-fast");save()}){Text("doubao-fast")}
                                        TextButton(onClick={set("dbModel","kimi-k3.1-pro");save()}){Text("kimi-k3.1-pro")}
                                    }
                                    if(dbMessage.isNotEmpty())Text(dbMessage)
                                } else if(c.on("plan")){
                                    Text(when(account){
                                        "ready"->t("已授权使用 ChatGPT 套餐","ChatGPT プランを利用中","Using ChatGPT plan")
                                        "identity"->t("已登录，未授权使用套餐","ログイン済み・利用許可なし","Signed in without plan permission")
                                        else->t("使用 ChatGPT 登录","ChatGPT でログイン","Sign in with ChatGPT")
                                    },fontWeight=FontWeight.SemiBold)
                                    Text(t("在浏览器中授权后返回本应用。发送对话和主动问候会使用套餐额度或可用点数，不自动改用 API Key。",
                                        "ブラウザで許可してアプリに戻ってください。会話と挨拶でプランの利用枠またはクレジットを消費します。API への自動切替はありません。",
                                        "Approve in your browser, then return. Messages and greetings use allowance or credits. No automatic API fallback."))
                                    if(accountBusy){
                                        LinearProgressIndicator(Modifier.fillMaxWidth())
                                        if(waitingForBrowser){
                                            var manual by remember{mutableStateOf(false)}
                                            TextButton(onClick={manual=!manual}){
                                                Text(t("浏览器仍显示本机超时？","タイムアウトした場合","Browser timed out?"))
                                            }
                                            if(manual){
                                                var address by remember{mutableStateOf("")}
                                                Text(t("仅在这里粘贴本次浏览器的完整 127.0.0.1 回调地址。不要发送给任何人。",
                                                    "今回の 127.0.0.1 の URL をここだけに貼り付けてください。共有しないでください。",
                                                    "Paste this sign-in’s full 127.0.0.1 URL here only. Never share it."))
                                                OutlinedTextField(value=address,onValueChange={address=it.take(16384)},
                                                    modifier=Modifier.fillMaxWidth(),singleLine=true,
                                                    keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Password),
                                                    visualTransformation=PasswordVisualTransformation())
                                                Button(onClick={finishBrowserLogin(address);address=""},enabled=address.isNotBlank()){
                                                    Text(t("继续验证","認証を続行","Continue verification"))
                                                }
                                            }
                                        }
                                        TextButton(onClick={cancelLogin()}){Text(t("取消","キャンセル","Cancel"))}
                                    }else{
                                        if(account!="ready"){
                                            Button(onClick={login()}){Text(t("使用 ChatGPT 继续","ChatGPT で続行","Continue with ChatGPT"))}
                                        }
                                        if(account=="ready"){
                                            if(available.isEmpty() && c.v("planModel").isNotBlank())Text(c.v("planModel"))
                                            if(available.isNotEmpty()){
                                                var expanded by remember{mutableStateOf(false)}
                                                Box {
                                                    OutlinedButton(onClick={expanded=true}){
                                                        Text((available.firstOrNull{it.slug==c.v("planModel")}?.label?:c.v("planModel"))+"  ▾")
                                                    }
                                                    DropdownMenu(expanded,{expanded=false}){
                                                        available.forEach{option->
                                                            DropdownMenuItem(text={Text(option.label)},onClick={
                                                                set("planModel",option.slug);save();expanded=false
                                                            })
                                                        }
                                                    }
                                                }
                                            }
                                            Button(onClick={reloadPlan()}){Text(t("检查连接并刷新模型","接続確認・モデル更新","Check and refresh models"))}
                                        }
                                    }
                                    if(accountMessage.isNotEmpty())Text(accountMessage)
                                    Row(Modifier.horizontalScroll(rememberScrollState())){
                                        UsageLink(vm)
                                        if(account=="ready")TextButton(onClick={login()},enabled=!accountBusy){Text(t("重新授权","再認証","Reconnect"))}
                                        if(account!="out")TextButton(onClick={logout()},enabled=!accountBusy){Text(t("退出登录","ログアウト","Sign out"))}
                                    }
                                } else if(c.on("gateway")){
                                    Field(vm,"gw","Gateway · HTTP(S)")
                                    Field(vm,"gwKey","Gateway Bearer",secret=true)
                                } else {
                                    Row(Modifier.horizontalScroll(rememberScrollState())){
                                        TextButton(onClick={set("base","http://127.0.0.1:18081/v1");set("model","local");set("schema","1")}){Text("USB · Qwen")}
                                        TextButton(onClick={set("base","https://api.openai.com/v1");set("model","gpt-4o-mini")}){Text("OpenAI")}
                                        TextButton(onClick={set("base","https://dashscope.aliyuncs.com/compatible-mode/v1");set("model","qwen3.5-plus")}){Text("DashScope")}
                                    }
                                    Field(vm,"base","Base URL · OpenAI")
                                    Field(vm,"model","Model")
                                    Field(vm,"key","API Key",secret=true)
                                    Toggle(vm,"schema",t("强制双语 JSON Schema（需模型支持）","日中 JSON Schema（対応モデルのみ）","Require JA/ZH JSON Schema support"))
                                }
                                if(!c.on("plan") && !(wizard && c.on("device")))Button(onClick={test()}){Text(if(c.on("device")) t("测试端侧推理","端末でテスト","Test on device") else t("连接测试","接続確認","Test connection"))}
                            }
                            3->{
                                Text(t("设备端","端末","On device"))
                                Choices(vm,"asr",listOf("lite","local","system"),listOf(t("预装中文","内蔵・中国語","Built-in ZH"),"SenseVoice",t("系统","システム","System")))
                                Text(t("语音服务器","音声サーバー","Voice server"))
                                Choices(vm,"asr",listOf("whisper","sensevoice"),listOf("Whisper","SenseVoice"))
                                if(c.v("asr")=="lite") {
                                    Text(t("Zipformer · 24.2 MiB，离线识别普通话。日语或英语可改选 SenseVoice。",
                                        "Zipformer · 24.2 MiB、オフライン中国語。日本語・英語は SenseVoice を選択。",
                                        "Zipformer · 24.2 MiB. Offline Mandarin. For Japanese or English, use SenseVoice."))
                                } else Languages(vm,"asrLang",t("识别语言","認識言語","Language"))
                                when(c.v("asr")){
                                    "local" -> OutlinedButton(onClick={stopMic();senseFile.launch(arrayOf("application/zip"))}){
                                        Text(if(senseReady)t("已安装 · 更换 SenseVoice ZIP","SenseVoice ZIP を変更","Replace SenseVoice ZIP") else t("导入 SenseVoice ZIP","SenseVoice ZIP を読み込む","Import SenseVoice ZIP"))
                                    }
                                    "whisper","sensevoice" -> {
                                        Text(t("识别时会向下方服务发送录音。","録音を下記サーバーに送信します。","Recordings go to the server below."))
                                        Server(vm)
                                    }
                                }
                                Button(onClick={record()}){Text(if(listening)"■" else t("测试麦克风","マイクテスト","Test mic"))}
                            }
                            4->{
                                Toggle(vm,"bilingual",t("日语回答 · 日中双语","日本語の返答と日中字幕","Japanese replies · JA + ZH"))
                                Surface(shape=RoundedCornerShape(20.dp),color=MaterialTheme.colorScheme.primaryContainer){
                                    Column(Modifier.fillMaxWidth().padding(16.dp),verticalArrangement=Arrangement.spacedBy(5.dp)){
                                        Text("HayaKoe",fontWeight=FontWeight.Bold,fontSize=19.sp)
                                        Text("月見ヤチヨ  ·  JP-Extra  ·  24 kHz",fontWeight=FontWeight.Medium)
                                        val percentage by voiceProgress.collectAsState()
                                        when{
                                            percentage==101 -> {
                                                Text(t("正在载入八千代音色","音声モデルを読込中","Loading Yachiyo’s voice"))
                                                LinearProgressIndicator(modifier=Modifier.fillMaxWidth())
                                            }
                                            percentage>=0 -> {
                                                Text(t("正在准备本机音色","音声を準備中","Preparing voice")+"  $percentage%")
                                                LinearProgressIndicator(progress={percentage/100f},modifier=Modifier.fillMaxWidth())
                                            }
                                            !BuildConfig.HAYA_NATIVE->Hint(t("此构建未包含语音模块。","音声モジュールなし","Voice module unavailable in this build."))
                                            !voiceReady->Hint(t("请选择配套的 haya-ja.zip。","haya-ja.zip を選択してください。","Select the matching haya-ja.zip."))
                                            else->Hint(t("日语离线合成，使用八千代专属音色。首次发声需约 900 MiB 空间。",
                                                "ヤチヨの声でオフライン合成します。初回は約 900 MiB の空きが必要です。",
                                                "Offline Japanese speech in Yachiyo’s voice. Allow 900 MiB on first use."))
                                        }
                                    }
                                }
                                if(BuildConfig.HAYA_NATIVE && !voiceReady)OutlinedButton(enabled=mode=="idle",onClick={packPicker.launch(arrayOf("application/zip","application/x-zip-compressed","application/octet-stream"))}){
                                    Text(t("导入 HayaKoe 语音包","HayaKoe の音声を読み込む","Import HayaKoe voice pack"))
                                }
                                if(!c.on("bilingual") && c.v("spoken")!="ja"){
                                    Hint(t("其他语言仅显示字幕。","他の言語は字幕のみです。","Other languages use captions only."))
                                    FilledTonalButton(onClick={set("bilingual","1")}){Text(t("切换到日语回复","日本語に変更","Use Japanese replies"))}
                                }
                                Adjust(vm,"rate",t("日语语速","日本語の速さ","Japanese speed"),75,130,"%")
                                if(c.on("device") && c.on("bilingual"))Text(t("日中翻译在本机单独生成，不计入聊天上下文。翻译无效时显示原文。","翻訳は端末内で個別に処理し、会話履歴には含めません。","Translations run separately on device, outside chat history. Invalid translations fall back to the original."),fontSize=12.sp)
                                if(!c.on("bilingual")){
                                    Languages(vm,"spoken",t("回复语音","音声","Speech"))
                                    Languages(vm,"sub",t("翻译语言","訳文","Translation"))
                                }
                                Toggle(vm,"mute",t("关闭朗读","読み上げオフ","Mute voice"))
                                Field(vm,"sample",t("日语试听文本","日本語テスト文","Japanese preview text"))
                                Button(onClick={preview()},enabled=voiceReady && mode=="idle",modifier=Modifier.fillMaxWidth()){
                                    Text(t("本机合成试听","端末で合成","Synthesize locally"))
                                }
                                if(voiceReady)OutlinedButton(onClick={sampleIdle()},enabled=mode=="idle",modifier=Modifier.fillMaxWidth()){
                                    Text(t("试听待机语音","待機音声を試聴","Play idle voice"))
                                }
                                if(mode=="think")TextButton(onClick={stop()}){Text(t("取消合成","中止","Cancel"))}
                            }
                            5->{
                                AvatarPrompt(vm){avatarPicker.launch(arrayOf("*/*"))}
                                Toggle(vm,"fullBody",t("全身构图","全身表示","Full body"))
                                HorizontalDivider()
                                Toggle(vm,"autoActions",t("跟随对话自动做动作","会話に合わせて動く","Automatic conversation gestures"))
                                Toggle(vm,"touchActions",t("触摸动作反馈","タッチで反応","React to touch"))
                                if(wizard)FilledTonalButton(enabled=stageState=="ready",onClick={trying="wave"}){Text(t("试试抬袖问候","手を振る","Preview greeting"))}
                                MoreOptions(t("动作管理 · 预览与收藏","アクション管理","Manage and preview actions")){ActionLibrary(vm){trying=it}}
                                HorizontalDivider()
                                Choices(vm,"quality",listOf("0","1","2"),listOf(t("节能","省電力","Eco"),t("均衡","標準","Balanced"),t("高画质","高画質","High")))
                                Toggle(vm,"keep",t("屏幕常亮","画面を維持","Keep awake"))
                                Toggle(vm,"captions",t("显示字幕","字幕表示","Show captions"))
                                if(c.on("captions")){
                                    if(c.on("bilingual")) Choices(vm,"captionMode",listOf("both","ja","zh"),listOf(t("双语","日中","Both"),"日本語","中文"))
                                    Adjust(vm,"captionSize",t("字号","文字サイズ","Size"),14,28," sp")
                                    Adjust(vm,"captionHeight",t("距底部","下からの距離","Bottom offset"),8,96," dp")
                                    Adjust(vm,"captionOpacity",t("背景不透明度","背景の不透明度","Panel opacity"),0,90,"%")
                                }
                            }
                            6->{
                                Hint(t("只用文字聊天可以直接继续。开启麦克风后，仍需点「对话」才会收音。","テキストのみなら許可は不要です。","Both permissions are optional. Tap Talk to start recording."))
                                val micGranted=foreground && context.checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED
                                OptionCardPermission(t("麦克风","マイク","Microphone"),micGranted,vm){
                                    permission.launch(Manifest.permission.RECORD_AUDIO)
                                }
                                Hint(t("悬浮窗让八千代出现在其他应用上方，授权后可从舞台手动开启。","ほかのアプリ上に表示できます。","Allow display over other apps. Enable the floating window later from the stage."))
                                OptionCardPermission(t("悬浮窗","フロート表示","Floating window"),foreground && Settings.canDrawOverlays(context),vm){
                                    runCatching{context.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,Uri.parse("package:"+context.packageName)))}
                                        .onFailure{status=t("请在系统设置中开启悬浮窗","システム設定を開いてください","Enable this in system settings")}
                                }
                            }
                        }
                    }
                }
                if(mode=="think"){
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    Text(t("处理中，请等到完成后再切换步骤","完了までお待ちください","Working… wait before changing steps"),fontSize=12.sp)
                }
                if(status.isNotBlank())Notice(status)
                if(wizard && step==7)Hint(t("进入后轻触舞台，选择「对话」或「输入」。","ステージをタップして会話を始めます。","Tap the stage for Talk or Type."))
                if(wizard)Row(Modifier.fillMaxWidth().padding(vertical=4.dp),horizontalArrangement=Arrangement.SpaceBetween,verticalAlignment=Alignment.CenterVertically){
                    TextButton(onClick={guideStep(step-1)},enabled=step>0 && !accountBusy && !avatarBusy){Text(t("上一步","戻る","Back"))}
                    Button(enabled=mode!="think" && !accountBusy && !avatarBusy && c.v("tier") in listOf("high","low") && c.agent() in c.agents(BuildConfig.BUNDLED_LLM),
                        onClick={if(step==7)home() else guideStep(step+1)}){
                        Text(if(step==7)t("进入月读","始める","Enter") else if(step==1 && !c.hasChatRoute(account=="ready"))t("稍后连接，继续","あとで接続","Connect later") else t("下一步","次へ","Next"))}
                }
                }
            }
        }
    }
}

@Composable private fun UsageLink(vm:Companion){
    val context=androidx.compose.ui.platform.LocalContext.current
    TextButton(onClick={
        try{context.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(USAGE)))}
        catch(_:ActivityNotFoundException){vm.status=USAGE}
    }){Text(vm.t("查看用量与管理额度","利用状況と上限","Manage usage"))}
}
@Composable private fun Notice(s:String){
    Text(s,Modifier.background(Color(0xe6332e48),RoundedCornerShape(12.dp)).padding(8.dp),color=Color.White,fontSize=13.sp,maxLines=3)
}
@Composable private fun Server(vm:Companion){
    Field(vm,"voice","Voice Server · HTTP(S)")
    Field(vm,"token","Bearer Token",secret=true)
}
@Composable private fun Field(vm:Companion,id:String,title:String,secret:Boolean=false,multi:Boolean=false){
    OutlinedTextField(vm.c.v(id),{vm.set(id,it)},Modifier.fillMaxWidth(),label={Text(title)},
        shape=RoundedCornerShape(16.dp),
        colors=OutlinedTextFieldDefaults.colors(unfocusedBorderColor=MaterialTheme.colorScheme.outline.copy(alpha=.42f),
            unfocusedContainerColor=MaterialTheme.colorScheme.surfaceVariant.copy(alpha=.24f)),
        singleLine=!multi,maxLines=if(multi)5 else 1,
        keyboardOptions=if(secret)KeyboardOptions(keyboardType=KeyboardType.Password) else KeyboardOptions.Default,
        visualTransformation=if(secret)PasswordVisualTransformation() else VisualTransformation.None)
}
@Composable private fun Toggle(vm:Companion,id:String,title:String){
    val checked=vm.c.on(id)
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
        .background(if(checked)MaterialTheme.colorScheme.primaryContainer.copy(alpha=.53f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha=.47f))
        .toggleable(value=checked,role=androidx.compose.ui.semantics.Role.Switch,onValueChange={vm.set(id,if(it)"1" else "0")})
        .padding(horizontal=14.dp,vertical=5.dp).heightIn(min=42.dp),verticalAlignment=Alignment.CenterVertically){
        Text(title,Modifier.weight(1f),fontSize=14.sp,fontWeight=FontWeight.Medium)
        Switch(checked,null)
    }
}
@Composable private fun Languages(vm:Companion,id:String,title:String,auto:Boolean=true){
    Text(title)
    val list=if(auto)listOf("auto","zh","ja","en") else listOf("zh","ja","en")
    Choices(vm,id,list,list.map{if(it=="auto")vm.t("自动","自動","Auto") else it.uppercase()})
}
@Composable private fun Choices(vm:Companion,id:String,options:List<String>,labels:List<String>){
    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)){
        options.forEachIndexed{i,value->FilterChip(vm.c.v(id)==value,{vm.set(id,value)},{Text(labels[i])})}
    }
}

@Composable private fun Adjust(vm:Companion,key:String,label:String,min:Int,max:Int,suffix:String){
    val value=vm.c.v(key).toInt()
    Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
        Text(label,Modifier.weight(1f),fontWeight=FontWeight.Medium,fontSize=14.sp)
        Text("$value$suffix",Modifier.background(MaterialTheme.colorScheme.primaryContainer,RoundedCornerShape(12.dp)).padding(10.dp,4.dp),
            color=MaterialTheme.colorScheme.onPrimaryContainer,fontSize=13.sp)
    }
    Slider(value.toFloat(),{vm.set(key,(it+.5f).toInt().toString())},valueRange=min.toFloat()..max.toFloat())
}

@Composable private fun Captions(c:Config,pair:Line?,single:String,controls:Boolean,modifier:Modifier){
    val mode=c.v("captionMode")
    val top=if(pair!=null && mode!="zh")pair.speech else ""
    val bottom=if(pair==null)single else if(mode!="ja")pair.caption else ""
    val live=top.isNotBlank() || bottom.isNotBlank()
    var previous by remember{mutableStateOf("" to "")}
    if(live) SideEffect{previous=top to bottom}
    val rows=if(live)top to bottom else previous
    val y=c.v("captionHeight").toInt().coerceIn(8,96)
    AnimatedVisibility(c.on("captions") && live,
        modifier.safeDrawingPadding().padding(horizontal=14.dp).padding(bottom=maxOf(if(controls)112 else 0,y).dp),
        enter=fadeIn(androidx.compose.animation.core.tween(90)),exit=fadeOut(androidx.compose.animation.core.tween(320))){
        Column(Modifier.widthIn(max=780.dp).background(Color(0xff100f24).copy(alpha=c.v("captionOpacity").toInt()/100f),
            RoundedCornerShape(14.dp)).padding(14.dp,7.dp),horizontalAlignment=Alignment.CenterHorizontally){
            val size=c.v("captionSize").toInt()
            if(rows.first.isNotBlank())CaptionText(rows.first,size+2,Color.White)
            if(rows.second.isNotBlank())CaptionText(rows.second,size,Color(0xffdcf9fb))
        }
    }
}

@Composable private fun CaptionText(s:String,size:Int,tint:Color){
    val style=androidx.compose.ui.text.TextStyle(
        fontSize=size.sp,lineHeight=(size*1.28).sp,fontWeight=FontWeight.Medium,
        textAlign=androidx.compose.ui.text.style.TextAlign.Center,
        shadow=androidx.compose.ui.graphics.Shadow(Color.Black,androidx.compose.ui.geometry.Offset(0f,2f),5f))
    val stroke=with(androidx.compose.ui.platform.LocalDensity.current){1.25.dp.toPx()}
    Box(contentAlignment=Alignment.Center){
        Text(s,color=Color(0xc0201630),style=style.copy(drawStyle=androidx.compose.ui.graphics.drawscope.Stroke(width=stroke)))
        Text(s,color=tint,style=style)
    }
}


@Composable
private fun AvatarPrompt(vm:Companion,choose:()->Unit)=with(vm){
    val busy=avatarBusy || stageState=="loading"
    val message=when{
        busy->t("正在准备 VRM…","VRM を準備中…","Preparing VRM…")
        stageState=="unsupported"->"WebGL · Android System WebView"
        stageState in setOf("failed","lost")->t("VRM 加载失败，可重试或更换模型","再読み込みするかモデルを変更してください","Retry or choose another model")
        customAvatar->"VRM · "+c.v("avatarTitle")
        hasAvatar->"月见一万代_FT · VRM 1.0"
        else->t("导入 VRM 模型或 ZIP","VRM / ZIP を選択","Choose a VRM or ZIP")
    }
    Text(message,style=MaterialTheme.typography.bodyMedium)
    if(busy)LinearProgressIndicator(Modifier.fillMaxWidth())
    else Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)){
        Button(onClick=choose){
            Text(if(hasAvatar)t("更换模型","モデル変更","Replace model") else t("导入 VRM / ZIP","VRM / ZIP を開く","Import VRM / ZIP"))
        }
        if(hasAvatar && stageState!="ready")FilledTonalButton(onClick={retryStage()}){Text(t("重试","再試行","Retry"))}
        if(BuildConfig.BUNDLED_AVATAR && savedAvatar && panel!="home"){
            TextButton(onClick={switchAvatar(!customAvatar)}){
                Text(if(customAvatar)t("恢复内置角色","内蔵モデルに戻す","Restore built-in") else t("使用已导入角色","読込済みモデル","Use imported avatar"))
            }
        }else if(customAvatar && panel!="home")TextButton(onClick={removeAvatar()}){Text(t("移除副本","コピーを削除","Remove copy"))}
    }
}

// Slides in from the right edge at the top-right corner while the on-device LLM loads:
// step list, progress bar and remaining time.
@Composable
private fun BoxScope.EngineLoadPanel(vm:Companion){
    val info=vm.llmLoad
    val voice by vm.voiceProgress.collectAsState()
    AnimatedVisibility((info.visible || voice>=0) && vm.panel=="home",
        modifier=Modifier.align(Alignment.TopEnd).statusBarsPadding(),
        enter=slideInHorizontally(initialOffsetX={it})+fadeIn(),
        exit=slideOutHorizontally(targetOffsetX={it})+fadeOut()){
        if(voice>=0 && !info.visible){
            Surface(Modifier.padding(14.dp).widthIn(max=290.dp),shape=RoundedCornerShape(22.dp),
                color=Color(0xf323223d),contentColor=Color.White){
                Column(Modifier.padding(16.dp),verticalArrangement=Arrangement.spacedBy(8.dp)){
                    Text("HayaKoe",color=Color(0xff99eee1),fontWeight=FontWeight.Medium)
                    if(voice>100){
                        Text(vm.t("正在载入八千代音色","音声モデルを読込中","Loading Yachiyo’s voice"))
                        LinearProgressIndicator(modifier=Modifier.fillMaxWidth())
                    }else{
                        Text(vm.t("首次准备语音模型","音声モデルの初期設定","Preparing voice model")+"  $voice%")
                        LinearProgressIndicator(progress={voice.coerceIn(0,100)/100f},modifier=Modifier.fillMaxWidth())
                    }
                }
            }
        }else if(info.visible)EngineLoadCard(vm,info)
    }
}

@Composable
private fun EngineLoadCard(vm:Companion,info:LlmLoadInfo)=with(vm){
    val steps=listOf(
        t("检查模型文件","モデルファイルを確認","Checking model files"),
        t("写入模型文件","モデルを書き込み中","Writing model file"),
        t("载入模型权重","重みを読み込み中","Loading weights"),
        t("创建推理上下文","コンテキストを準備中","Creating context"),
        t("端侧引擎就绪","端末エンジン準備完了","Engine ready"))
    val index=info.step.coerceIn(0,4)
    val accent=if(info.failed)Color(0xffffb7ca) else Color(0xff99eee1)
    val label=if(info.failed)t("端侧加载失败","読込に失敗","Load failed") else steps[index]
    Surface(Modifier.padding(14.dp).widthIn(max=290.dp),shape=RoundedCornerShape(22.dp),
        color=Color(0xf323223d),contentColor=Color.White,border=BorderStroke(1.dp,accent.copy(alpha=.3f))){
        Row(Modifier.padding(14.dp,10.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)){
            Box(contentAlignment=Alignment.Center){
                if(!info.failed && !info.done)CircularProgressIndicator(
                    progress={((index+info.frac)/4f).coerceIn(0f,1f)},modifier=Modifier.size(40.dp),
                    color=accent,trackColor=Color.White.copy(alpha=.15f),strokeWidth=2.dp)
                if(info.done)Icon(Icons.Default.Check,null,tint=accent)
                else LunaCrest(Modifier.size(27.dp))
            }
            Column(Modifier.weight(1f,false)){
                Text("LiteV3B   /   v25",fontSize=11.sp,letterSpacing=1.sp,color=accent)
                val suffix=if(!info.failed && !info.done && index in 1..2)"   "+(info.frac*100).roundToInt()+"%" else ""
                Text(label+suffix,fontSize=14.sp,lineHeight=20.sp,fontWeight=FontWeight.Medium)
                if(!info.failed && !info.done && info.etaSec>0)
                    Text(t("约需 ","あと ","About ")+info.etaSec+t(" 秒"," 秒"," s"),color=Color.White.copy(.72f),fontSize=12.sp)
            }
            if(info.failed)TextButton(onClick={resumeModel()}){Text(t("重试","再試行","Retry"),color=accent)}
        }
    }
}
@Composable private fun StageText(vm:Companion,modifier:Modifier)=with(vm){
    val live=streaming.takeIf{mode=="think" && pair==null && caption.isEmpty()}.orEmpty()
    if(live.isNotEmpty()){
        Captions(c,null,live,controls,modifier)
    }else{
        Captions(c,pair,caption,controls,modifier)
        if(mode=="think" && pair==null && caption.isEmpty() && !llmLoad.visible){
            Surface(modifier.safeDrawingPadding().padding(bottom=if(controls)114.dp else 32.dp),
                shape=RoundedCornerShape(22.dp),color=Color(0xec24223c),contentColor=Color.White){
                Row(Modifier.padding(start=16.dp,end=4.dp),verticalAlignment=Alignment.CenterVertically,
                    horizontalArrangement=Arrangement.spacedBy(10.dp)){
                    CircularProgressIndicator(Modifier.size(16.dp),strokeWidth=2.dp,color=Color(0xff9cf2e8))
                    Text(t("思考中","考え中","Thinking"),fontSize=14.sp)
                    IconButton(onClick={stop()}){Icon(Icons.Default.Close,t("打断","停止","Stop"),tint=Color(0xffffb3c8),modifier=Modifier.size(18.dp))}
                }
            }
        }
    }
}

@Composable private fun OptionCardPermission(label:String,granted:Boolean,vm:Companion,request:()->Unit){
    FilledTonalButton(onClick=request,enabled=!granted,modifier=Modifier.fillMaxWidth().heightIn(min=52.dp)){
        Text(label,Modifier.weight(1f))
        Text(if(granted)vm.t("已允许 ✓","許可済み","Allowed ✓") else vm.t("去授权  →","許可する","Allow  →"))
    }
}
