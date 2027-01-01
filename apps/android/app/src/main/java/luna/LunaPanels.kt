package luna

import android.content.*
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import kotlin.math.*

private val ink=Color(0xff25213f)
private val jade=Color(0xff9cf2e8)
private val rose=Color(0xffffb3c8)
private val gold=Color(0xffffdfa7)
private val panelShape=RoundedCornerShape(26.dp)

@Composable internal fun LunaCrest(modifier:Modifier=Modifier){
    Canvas(modifier){
        val r=size.minDimension*.46f
        val points=List(12){i->center+Offset(cos(i*PI/6).toFloat(),sin(i*PI/6).toFloat())*r}
        drawCircle(gold.copy(alpha=.65f),r,style=Stroke(1.dp.toPx()))
        points.forEachIndexed{i,v->
            drawLine(if(i%2==0)jade else rose,v,points[(i+5)%12],1.dp.toPx())
        }
        drawCircle(gold,r*.12f)
    }
}

// Painted in one static layer. The motif follows the stage seal without a bitmap or a blur pass.
@Composable private fun MoonBand(content:@Composable RowScope.()->Unit){
    Box(Modifier.fillMaxWidth().background(Brush.horizontalGradient(listOf(ink,Color(0xff393355),Color(0xff204753))))){
        Canvas(Modifier.matchParentSize()){
            val u=size.height
            val moon=Offset(size.width-u*.85f,u*.13f)
            val goldLine=gold.copy(alpha=.22f)
            for(i in 0..2)drawCircle(goldLine,u*(.44f+i*.065f),moon,style=Stroke(.8.dp.toPx()))
            val pen=Stroke(.85.dp.toPx())
            for(row in 0..2)for(i in 0..8)for(n in 1..3){
                val radius=u*.055f*n
                val c=Offset(size.width-u*(i*.33f+(row%2)*.165f),u*(.8f+row*.14f))
                drawArc(jade.copy(alpha=.12f),180f,180f,false,c-Offset(radius,radius),Size(radius*2,radius*2),style=pen)
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal=12.dp,vertical=7.dp),
            verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp),content=content)
    }
}

@Composable internal fun SettingsHeader(vm:Companion,title:String,tight:Boolean,close:()->Unit)=with(vm){
    val wizard=panel=="wizard"
    MoonBand{
        LunaCrest(Modifier.size(34.dp))
        Column(Modifier.weight(1f)){
            Text(if(wizard)"YACHIYO    /    SETUP" else "YACHIYO   LUNA",
                 color=jade,letterSpacing=1.6.sp,fontSize=10.sp,lineHeight=14.sp)
            Text(title,color=Color.White,fontWeight=FontWeight.SemiBold,fontSize=18.sp,lineHeight=23.sp,
                maxLines=1,overflow=TextOverflow.Ellipsis)
        }
        if(wizard)Text("%02d / 08".format(step+1),color=jade,fontSize=13.sp)
        else{
            IconButton(onClick={stopMic();stop();status="";panel="dataSettings"}){Icon(Icons.Default.Lock,t("备份","バックアップ","Backup"),Modifier.size(19.dp),tint=Color.White)}
            IconButton(onClick={stopMic();stop();status="";panel="about"}){Icon(Icons.Default.Info,t("简介","紹介","About"),Modifier.size(20.dp),tint=Color.White)}
            FilledIconButton(onClick=close,colors=IconButtonDefaults.filledIconButtonColors(containerColor=jade,contentColor=ink)){
                Icon(Icons.Default.Check,t("保存并关闭","保存して閉じる","Save and close"))
            }
        }
    }
    if(wizard){
        Row(Modifier.fillMaxWidth().background(ink).padding(12.dp,6.dp),horizontalArrangement=Arrangement.spacedBy(5.dp)){
            repeat(8){i->Box(Modifier.weight(1f).height(4.dp).background(if(i<=step)jade else Color.White.copy(alpha=.22f),RoundedCornerShape(3.dp)))}
        }
    }else{
        val names=when(c.v("ui")){
            "ja"->listOf("基本","呼び方","AI","入力","音声","舞台","権限","交流")
            "en"->listOf("General","Profile","Agents","Input","Voice","Stage","Access","Social")
            else->listOf("通用","称呼","智能体","收音","发声","舞台","权限","互动")
        }
        @Composable fun tab(index:Int,modifier:Modifier){
            val chosen=step==index
            Box(modifier.heightIn(min=40.dp).clip(RoundedCornerShape(14.dp))
                .background(if(chosen)MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
                .selectable(selected=chosen,role=androidx.compose.ui.semantics.Role.Tab,onClick={
                    if(!chosen){stopMic();stop();status="";step=index}
                }),contentAlignment=Alignment.Center){
                Text(names[index],fontWeight=if(chosen)FontWeight.Bold else FontWeight.Medium,fontSize=13.sp,
                    color=if(chosen)MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines=1,overflow=TextOverflow.Ellipsis)
            }
        }
        if(tight){
            val scroll=rememberLazyListState(initialFirstVisibleItemIndex=step.coerceAtMost(5))
            LazyRow(Modifier.fillMaxWidth().padding(6.dp),state=scroll){
                items(names.size){i->tab(i,Modifier.width(76.dp))}
            }
        }else{
            Column(Modifier.fillMaxWidth().padding(horizontal=10.dp,vertical=6.dp)){
                repeat(2){row->
                    Row(Modifier.fillMaxWidth()){repeat(4){i->tab(row*4+i,Modifier.weight(1f))}}
                }
            }
        }
        HorizontalDivider(color=MaterialTheme.colorScheme.outline.copy(alpha=.14f))
    }
}

@Composable internal fun LunaDock(vm:Companion,mic:()->Unit,overlay:()->Unit)=with(vm){
    val names=listOf(if(listening)t("关麦","オフ","Mute") else t("对话","話す","Talk"),
        t("打断","停止","Stop"),t("输入","入力","Type"),t("历史","履歴","Chats"),
        t("设置","設定","Setup"),t("悬浮","浮遊","Float"))
    val icons=listOf(Icons.Default.Call,Icons.Default.Clear,Icons.Default.Create,Icons.AutoMirrored.Filled.List,Icons.Default.Settings,Icons.Default.Star)
    val busy=mode=="think" || mode=="speak"
    Row(Modifier.widthIn(max=554.dp).fillMaxWidth().clip(panelShape)
        .background(Brush.horizontalGradient(listOf(Color(0xf21b323f),Color(0xf32d2948),Color(0xf523223b))))
        .border(1.dp,Brush.horizontalGradient(listOf(jade.copy(.63f),Color.White.copy(.19f),gold.copy(.48f))),panelShape).padding(5.dp),
        verticalAlignment=Alignment.CenterVertically){
        names.forEachIndexed{i,name->
            val tint=when(i){0->ink;1->if(busy)rose else Color.White.copy(.52f);5->gold;else->Color.White}
            if(i==2 || i==4)Box(Modifier.size(1.dp,22.dp).background(Color.White.copy(.18f)))
            Column(Modifier.weight(1f).clip(RoundedCornerShape(21.dp))
                .background(when{
                    i==0->if(listening)rose else jade
                    i==1 && busy->rose.copy(.14f)
                    else->Color.Transparent
                })
                .clickable(remember{MutableInteractionSource()},indication=null,enabled=i!=1 || busy || status.isNotBlank()){
                    when(i){
                        0->mic()
                        1->{stop();status=""}
                        2->{stopMic();stop();status="";panel="write"}
                        3->{stopMic();stop();status="";panel="history"}
                        4->{stopMic();stop();status="";step=0;panel="settings"}
                        else->overlay()
                    }
                }.padding(vertical=9.dp),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(3.dp)){
                if(i==0 || i==1 || i==5)Canvas(Modifier.size(22.dp)){
                    val u=size.width/24
                    val pen=Stroke(1.9f*u,cap=StrokeCap.Round)
                    when(i){
                        0->{
                            drawRoundRect(tint,Offset(9*u,2*u),Size(6*u,12*u),CornerRadius(3*u),style=pen)
                            drawArc(tint,0f,180f,false,Offset(5*u,4*u),Size(14*u,14*u),style=pen)
                            drawLine(tint,Offset(12*u,18*u),Offset(12*u,22*u),2*u)
                        }
                        1->drawRoundRect(tint,Offset(5*u,5*u),Size(14*u,14*u),CornerRadius(3*u))
                        else->{
                            drawRoundRect(tint,Offset(2*u,4*u),Size(20*u,16*u),CornerRadius(3*u),style=pen)
                            drawRoundRect(tint,Offset(11*u,11*u),Size(8*u,6*u),CornerRadius(1*u))
                        }
                    }
                }else Icon(icons[i],null,Modifier.size(22.dp),tint=tint)
                Text(name,fontSize=12.sp,lineHeight=16.sp,color=tint,fontWeight=FontWeight.Medium,
                    maxLines=1,overflow=TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable internal fun BoxScope.Composer(vm:Companion,close:()->Unit)=with(vm){
    val canAttach=!c.on("device") && !c.on("db")
    val route=when{c.on("device")->"LiteV3B · v25";c.on("db")->"豆包 · "+c.v("dbModel");c.on("plan")->"ChatGPT · "+c.v("planModel");c.on("gateway")->"Gateway";else->c.v("model")}
    val picker=rememberLauncherForActivityResult(OpenDocument()){it?.let(::attach)}
    Surface(Modifier.align(Alignment.BottomCenter).safeDrawingPadding().imePadding().padding(10.dp).widthIn(max=620.dp)
        .fillMaxWidth(),shape=panelShape,shadowElevation=10.dp){
        Column(Modifier.verticalScroll(rememberScrollState()).padding(14.dp),verticalArrangement=Arrangement.spacedBy(8.dp)){
            Row(verticalAlignment=Alignment.CenterVertically){
                LunaCrest(Modifier.size(38.dp).background(ink,CircleShape).padding(5.dp))
                Column(Modifier.weight(1f).padding(start=10.dp)){
                    Text("月見ヤチヨ",fontWeight=FontWeight.SemiBold,fontSize=17.sp)
                    Text(route,color=MaterialTheme.colorScheme.primary,fontSize=12.sp,maxLines=1,overflow=TextOverflow.Ellipsis)
                }
                IconButton(onClick=close){Icon(Icons.Default.Close,t("关闭","閉じる","Close"))}
            }
            if(photoBusy)LinearProgressIndicator(Modifier.fillMaxWidth())
            photo?.let{image->
                Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)){
                    Image(image.preview.asImageBitmap(),t("待发送","送信予定","Preview"),Modifier.size(76.dp).clip(RoundedCornerShape(12.dp)))
                    Text(t("发送至 $route，需支持看图。提供方可能保存图片。",
                        "$route に送信。画像対応が必要です。送信先で保存される場合があります。",
                        "Send to $route. Requires vision. The recipient may retain this image."),Modifier.weight(1f),fontSize=12.sp)
                    IconButton(onClick={clearPhoto()}){Icon(Icons.Default.Delete,t("移除图片","画像を外す","Remove image"))}
                }
            }
            if(photo==null && draft.isBlank() && c.pins().isNotEmpty()){
                Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)){
                    c.pins().forEach{id->AssistChip(onClick={draft="#"+id;sendDraft()},label={Text("#"+if(c.v("ui")=="zh")actionLabels[id] else id)})}
                }
            }
            OutlinedTextField(draft,{draft=it},Modifier.fillMaxWidth(),placeholder={Text(t("想聊什么？","何を話そう？","What's on your mind?"))},
                shape=RoundedCornerShape(18.dp),maxLines=4)
            if(status.isNotBlank())Text(status,color=MaterialTheme.colorScheme.error,fontSize=13.sp)
            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween){
                if(!canAttach)Text(t("文字对话","テキスト","Text chat"),fontSize=13.sp,color=MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier=Modifier.align(Alignment.CenterVertically))
                else OutlinedButton(onClick={picker.launch(arrayOf("image/*"))},enabled=!photoBusy){
                    Icon(Icons.Default.Add,null,Modifier.size(18.dp));Text(t("图片","画像","Photo"))
                }
                Button(onClick={sendDraft()},enabled=!photoBusy && (draft.isNotBlank() || photo!=null)){
                    Text(t("发送","送信","Send"));Spacer(Modifier.width(6.dp));Icon(Icons.AutoMirrored.Filled.Send,null,Modifier.size(17.dp))
                }
            }
        }
    }
}

@Composable private fun BoxScope.Sheet(title:String,close:()->Unit,busy:Boolean=false,content:@Composable ColumnScope.()->Unit){
    val context=LocalContext.current
    val lang=context.resources.configuration.locales[0].language
    Box(Modifier.fillMaxSize().background(ink.copy(alpha=.3f)),contentAlignment=Alignment.Center){
        Surface(Modifier.safeDrawingPadding().imePadding().padding(12.dp).widthIn(max=610.dp).fillMaxWidth()
            .fillMaxHeight(.90f),shape=panelShape,shadowElevation=12.dp){
            Column{
                MoonBand{
                    LunaCrest(Modifier.size(32.dp))
                    Text(title,Modifier.weight(1f),color=Color.White,fontSize=19.sp,fontWeight=FontWeight.SemiBold)
                    IconButton(onClick=close,enabled=!busy){Icon(Icons.Default.Close,when(lang){"zh"->"关闭";"ja"->"閉じる";else->"Close"},tint=jade)}
                }
                Column(Modifier.padding(16.dp,10.dp),content=content)
            }
        }
    }
}

@Composable internal fun BoxScope.About(vm:Companion,close:()->Unit)=with(vm){
    val context=LocalContext.current
    fun browse(url:String){
        try{context.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(url)))}
        catch(_:ActivityNotFoundException){status=url}
    }
    val github="https://github.com/youlanlatte/yachiyo-luna"
    val site="https://www.cho-kaguyahime.com/"
    Sheet(t("关于月读","このアプリについて","About"),close){
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(14.dp)){
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Brush.linearGradient(listOf(ink,Color(0xff354a60))))
                .padding(18.dp),verticalAlignment=Alignment.CenterVertically){
                Column(Modifier.weight(1f)){
                    Text("月見ヤチヨ",color=jade,fontSize=13.sp,letterSpacing=2.sp)
                    Text("Yachiyo Luna",color=Color.White,fontSize=24.sp,fontWeight=FontWeight.Bold)
                    Text("Android  ·  "+BuildConfig.VERSION_NAME,color=gold,fontSize=12.sp)
                }
                Image(painterResource(R.drawable.luna),null,Modifier.size(74.dp))
            }
            Text(t("月读的管理人","ツクヨミの管理人","Keeper of Tsukuyomi"),fontWeight=FontWeight.Bold,color=MaterialTheme.colorScheme.primary)
            Text(t("在《超时空辉耀姬！》的虚拟世界「月读」里，月见八千代既是管理人，也是能唱会跳的人气主播。她有个八千岁的设定，还会变出分身。彩叶常常在忙碌的一天后，打开她的直播。这里把舞台搬到桌面，让你和八千代聊聊音乐、创作，还有今天的小事。",
                "『超かぐや姫！』の仮想空間ツクヨミを見守る月見ヤチヨは、歌やダンスで人気を集める管理人AI。設定は八千歳で、分身も得意です。忙しい彩葉の楽しみは彼女の配信。ここでは小さな舞台で、音楽や創作、日々の出来事を話せます。",
                "In Cosmic Princess Kaguya!, Yachiyo looks after the virtual world of Tsukuyomi. A singer, dancer and popular streamer, she can make copies of herself and claims to be eight thousand years old. Iroha unwinds by watching her streams. Here you can talk about music, making things and everyday life."),lineHeight=23.sp)
            HorizontalDivider()
            Text(t("非营利声明","非営利について","Nonprofit fan project"),fontWeight=FontWeight.Bold,color=MaterialTheme.colorScheme.primary)
            Text(t("本应用为个人学习与交流制作的非官方同人项目，不以营利为目的，与原作及其制作方无隶属关系。角色、作品与素材权利归各自权利人所有。对话和声音由 AI 生成，第三方服务可能收费。请勿转发含私人音色的安装包。",
                "学習と交流を目的とした非公式・非営利のファン作品です。公式とは関係ありません。原作や素材の権利は各権利者に帰属します。会話と声はAI生成で、外部サービスには料金がかかる場合があります。専用音声入りのAPKは共有しないでください。",
                "An unofficial, nonprofit fan project for learning and sharing ideas, unaffiliated with the creators. Rights remain with their respective owners. Dialogue and voices are AI-generated. External services may charge fees. Keep the private voice APK private."),fontSize=14.sp,lineHeight=21.sp)
            listOf(t("原项目 · GitHub","原プロジェクト · GitHub","Original project · GitHub") to github,
                t("作品官网与角色介绍","公式サイトとキャラクター","Official film site and characters") to site).forEach{(label,url)->
                Surface(onClick={browse(url)},shape=RoundedCornerShape(16.dp),color=MaterialTheme.colorScheme.secondaryContainer){
                    Column(Modifier.fillMaxWidth().padding(14.dp)){
                        Text(label+"  ↗",fontWeight=FontWeight.SemiBold)
                        Text(url,fontSize=12.sp)
                    }
                }
            }
            if(status.isNotEmpty())Text(status)
        }
    }
}


@Composable internal fun BoxScope.Journal(vm:Companion,close:()->Unit)=with(vm){
    var deletion by remember{mutableStateOf<Int?>(null)}
    var expanded by remember{mutableStateOf(false)}
    Sheet(t("对话记录","会話履歴","Conversations"),close){
        Row(verticalAlignment=Alignment.CenterVertically,modifier=Modifier.fillMaxWidth()){
            OutlinedButton(onClick={expanded=true},modifier=Modifier.weight(1f)){
                Text(if(temporary)t("临时会话","一時チャット","Temporary") else
                    history.firstOrNull()?.optString("content")?.take(24)?:t("当前会话","今の会話","Current chat"),
                    Modifier.weight(1f),maxLines=1,overflow=TextOverflow.Ellipsis)
                Icon(Icons.Default.ArrowDropDown,null)
            }
            TextButton(onClick={session();close()}){Text(t("新会话","新規","New"))}
            IconButton(onClick={panel="dataHistory"}){Icon(Icons.Default.Lock,t("备份","バックアップ","Backup"))}
        }
        Row(Modifier.horizontalScroll(rememberScrollState())){
            TextButton(onClick={if(temporary)session(c.v("session")) else session(temp=true);close()}){
                Text(if(temporary)t("退出临时","一時終了","Exit temporary") else t("临时会话","一時チャット","Temporary"))
            }
            TextButton(onClick={deletion=-1},enabled=history.isNotEmpty() || !temporary){
                Text(t("删除会话","会話を削除","Delete chat"),color=MaterialTheme.colorScheme.error)
            }
            TextButton(onClick={deletion=-2}){
                Text(t("清空全部","全件削除","Delete all"),color=MaterialTheme.colorScheme.error)
            }
        }
        HorizontalDivider()
        if(history.isEmpty()){
            Box(Modifier.fillMaxWidth().weight(1f),contentAlignment=Alignment.Center){
                Text(t("这一页还没有对话","まだ会話はありません","No messages yet"),color=MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if(history.isNotEmpty())key(c.v("session"),temporary){
            LazyColumn(Modifier.fillMaxWidth().weight(1f),reverseLayout=true,verticalArrangement=Arrangement.spacedBy(10.dp),contentPadding=PaddingValues(vertical=12.dp)){
                items(history.size){rev->
                    val index=history.lastIndex-rev
                    val msg=history[index]
                    val me=msg.optString("role")=="user"
                    val corner=if(me)RoundedCornerShape(19.dp,19.dp,5.dp,19.dp) else RoundedCornerShape(19.dp,19.dp,19.dp,5.dp)
                    Surface(modifier=Modifier.padding(start=if(me)30.dp else 0.dp,end=if(me)0.dp else 30.dp),
                        shape=corner,color=if(me)MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant.copy(alpha=.63f)){
                        Row(Modifier.fillMaxWidth().padding(start=14.dp,top=6.dp,bottom=6.dp)){
                            Column(Modifier.weight(1f).padding(vertical=5.dp)){
                                Text(if(me)c.v("nick").ifBlank{t("我","自分","Me")} else "月見ヤチヨ",fontSize=12.sp,
                                    color=MaterialTheme.colorScheme.primary,fontWeight=FontWeight.SemiBold)
                                Text(msg.optString("content").replace("|||","\n"),lineHeight=22.sp)
                            }
                            IconButton(onClick={deletion=index}){
                                Icon(Icons.Default.Delete,t("删除此条","この発言を削除","Delete message"),Modifier.size(19.dp))
                            }
                        }
                    }
                }
            }
        }
        if(expanded)AlertDialog(onDismissRequest={expanded=false},title={Text(t("切换会话","会話を切り替え","Switch conversation"))},
            text={
                LazyColumn(Modifier.heightIn(max=350.dp)){
                    items((if(temporary)listOf(c.v("session")) else emptyList())+sessions){id->
                        val hint by produceState(id.takeLast(6),id){
                            value=kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO){sessionHint(id)}
                        }
                        TextButton(onClick={session(id);expanded=false},modifier=Modifier.fillMaxWidth()){
                            Text(hint,Modifier.weight(1f),maxLines=1,overflow=TextOverflow.Ellipsis)
                            Text(" · "+id.takeLast(6),fontSize=11.sp)
                        }
                    }
                    if(sessions.isEmpty() && !temporary)item{Text(t("没有其他会话","他の会話はありません","No other chats"))}
                }
            },confirmButton={TextButton(onClick={expanded=false}){Text(t("关闭","閉じる","Close"))}})
        deletion?.let{target->
            AlertDialog(onDismissRequest={deletion=null},
                title={Text(when(target){
                    -2->t("清空本机所有会话？","端末の全会話を削除しますか？","Delete every local chat?")
                    -1->t("删除当前会话？","この会話を削除しますか？","Delete this conversation?")
                    else->t("删除这条消息？","この発言を削除しますか？","Delete this message?")
                })},
                text={Text(t("删除后无法撤销。仅清除本机记录，已有备份、外部服务和 Gateway 的记录不受影响。",
                    "元に戻せません。バックアップや外部サービス、Gateway の履歴には影響しません。",
                    "This cannot be undone. Backups and records on external services or Gateway are unaffected."))},
                confirmButton={TextButton(onClick={deletion=null;if(target>=0)deleteLine(target) else deleteChat(target==-2)}){
                    Text(t("删除","削除","Delete"),color=MaterialTheme.colorScheme.error)}},
                dismissButton={TextButton(onClick={deletion=null}){Text(t("取消","キャンセル","Cancel"))}})
        }
    }
}

@Composable internal fun BoxScope.DataPanel(vm:Companion,close:()->Unit)=with(vm){
    var pending by remember{mutableStateOf<Uri?>(null)}
    var reading by remember{mutableStateOf(false)}
    val saveFile=rememberLauncherForActivityResult(CreateDocument("application/octet-stream")){uri->reading=false;pending=uri}
    val openFile=rememberLauncherForActivityResult(OpenDocument()){uri->reading=true;pending=uri}
    Sheet(t("数据与备份","データとバックアップ","Data and backup"),close,dataBusy){
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
            Text(t("加密备份","暗号化バックアップ","Encrypted backup"),fontWeight=FontWeight.Bold,fontSize=20.sp)
            Text(t("包含已保存的对话、称呼、人设、记忆偏好与显示设置。不含临时会话、图片、音色、模型、登录凭据和 API Key。",
                "保存済み会話、呼び名、キャラクター、メモ、表示設定が対象です。一時会話・画像・音声・モデル・認証情報は含みません。",
                "Includes saved chats, names, persona, memory preferences and display settings. Excludes temporary chats, images, voices, models and credentials."))
            Text(t("请保存好备份密码，遗失后无法找回。文件上限 8 MiB。导入会合并会话并略过相同记录。",
                "パスワードは復元できません。上限 8 MiB。重複した会話はスキップします。",
                "Keep your password safe. It cannot be recovered. Limit 8 MiB. Imports skip duplicate conversations."),fontSize=14.sp)
            Button(onClick={saveFile.launch("Yachiyo-Luna-"+java.time.LocalDate.now()+".luna")},enabled=!dataBusy,modifier=Modifier.fillMaxWidth()){
                Text(t("导出加密备份","バックアップを書き出す","Export encrypted backup"))
            }
            OutlinedButton(onClick={openFile.launch(arrayOf("*/*"))},enabled=!dataBusy,modifier=Modifier.fillMaxWidth()){
                Text(t("导入 .luna 备份","バックアップを読み込む","Import .luna backup"))
            }
            if(dataBusy)LinearProgressIndicator(Modifier.fillMaxWidth())
            if(status.isNotBlank())Text(status,color=MaterialTheme.colorScheme.primary)
        }
    }
    pending?.let{uri->
        var pass by remember{mutableStateOf("")}
        var repeat by remember{mutableStateOf("")}
        AlertDialog(onDismissRequest={pending=null},title={
            Text(if(reading)t("解密备份","復号","Unlock backup") else t("设置备份密码","パスワードを設定","Create password"))},
            text={Column(Modifier.verticalScroll(rememberScrollState())){
                for(i in 0..if(reading)0 else 1)OutlinedTextField(if(i==0)pass else repeat,
                    {if(it.length<=256){if(i==0)pass=it else repeat=it}},modifier=Modifier.fillMaxWidth(),
                    label={Text(if(i==0)t("密码 · 至少 8 位","パスワード・8 文字以上","Password · 8+ characters") else t("确认密码","再入力","Confirm password"))},
                    singleLine=true,visualTransformation=PasswordVisualTransformation(),
                    keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Password))
            }},confirmButton={TextButton(enabled=pass.length>=8 && (reading || pass==repeat),onClick={
                pending=null
                if(reading)readData(uri,pass) else exportData(uri,pass)
            }){Text(t("继续","次へ","Continue"))}},dismissButton={TextButton(onClick={pending=null}){Text(t("取消","キャンセル","Cancel"))}})
    }
    proposed?.let{data->
        var prefs by remember{mutableStateOf(false)}
        AlertDialog(onDismissRequest={proposed=null},title={Text(t("确认合并","読み込みの確認","Confirm import"))},
            text={Column{
                Text(t("共 "+data.chats.size+" 个会话，"+data.size+" 条消息。保留本机对话。","会話 "+data.chats.size+" 件、メッセージ "+data.size+" 件。",
                    "Merge "+data.chats.size+" chats and "+data.size+" messages. Local conversations are kept."))
                Row(verticalAlignment=Alignment.CenterVertically){
                    Checkbox(prefs,{prefs=it});Text(t("同时应用称呼、人设、记忆与偏好","呼び名・設定・メモも反映","Also apply persona, memory and preferences"))
                }
            }},confirmButton={TextButton(onClick={restoreData(prefs)}){Text(t("导入","読み込む","Import"))}},
            dismissButton={TextButton(onClick={proposed=null}){Text(t("取消","キャンセル","Cancel"))}})
    }
}
