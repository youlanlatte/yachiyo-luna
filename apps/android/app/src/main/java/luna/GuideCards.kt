package luna

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable internal fun Hint(text:String){
    Text(text,color=MaterialTheme.colorScheme.onSurfaceVariant,fontSize=13.sp,lineHeight=19.sp)
}

@Composable private fun OptionCard(title:String,description:String,selected:Boolean,badge:String="",enabled:Boolean=true,onPick:()->Unit){
    val theme=MaterialTheme.colorScheme
    Surface(onClick=onPick,enabled=enabled,modifier=Modifier.fillMaxWidth(),shape=RoundedCornerShape(18.dp),
        color=if(selected)theme.primaryContainer else theme.surfaceVariant.copy(alpha=.43f),
        border=BorderStroke(1.dp,if(selected)theme.primary else theme.outline.copy(alpha=.16f))){
        Row(Modifier.padding(13.dp),horizontalArrangement=Arrangement.spacedBy(10.dp)){
            RadioButton(selected,null,modifier=Modifier.padding(top=1.dp))
            Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(4.dp)){
                Row(verticalAlignment=Alignment.CenterVertically){
                    Text(title,Modifier.weight(1f),fontWeight=FontWeight.SemiBold,fontSize=16.sp)
                    if(badge.isNotEmpty())Text(badge,Modifier.background(theme.primary,RoundedCornerShape(10.dp)).padding(8.dp,2.dp),
                        color=theme.onPrimary,fontSize=11.sp,fontWeight=FontWeight.Bold)
                }
                Hint(description)
            }
        }
    }
}
@Composable internal fun PerformanceOptions(vm:Companion)=with(vm){
    Hint(t("按设备规格选择。不确定时先选低性能，之后可在「通用」里更改。","仕様が不明な場合は低性能を選び、あとで「基本」から変更できます。","Unsure? Start with the lower tier. Change this later in General."))
    OptionCard(t("我是高性能平板","高性能タブレット","High-performance tablet"),
        t("SoC 性能不低于 Qualcomm Snapdragon 8 Gen 3，且物理内存至少 12 GiB。","Snapdragon 8 Gen 3 相当以上、かつ物理 RAM 12 GiB 以上。","Snapdragon 8 Gen 3 or faster and at least 12 GiB of physical RAM."),
        c.v("tier")=="high",enabled=!accountBusy){selectTier("high")}
    OptionCard(t("我是低性能平板","その他の端末","Lower-performance tablet"),
        t("有一项不满足就选这里。使用在线智能体或连接自己的电脑，设备不加载大语言模型。","どちらかを満たさない場合。端末に言語モデルを読み込みません。","If either requirement is unmet, use a remote agent or your PC. The local LLM stays off."),
        c.v("tier")=="low",enabled=!accountBusy){selectTier("low")}
    if(panel=="wizard")Hint(t("完成引导并选择端侧后，才会加载模型。","端末内モデルは設定完了後にのみ読み込みます。","The local model only loads after setup if selected."))
}

@Composable internal fun AgentOptions(vm:Companion)=with(vm){
    val route=c.agent()
    val options=c.agents(BuildConfig.BUNDLED_LLM)
    Hint(t("选一种方式。登录或填写连接信息可稍后在「智能体」里完成。","接続先を選択。ログインはあとでもできます。","Choose a route. Sign in or configure it now or later in Agents."))
    options.forEach{id->
        val (title,desc)=when(id){
            "device"->t("端侧 AI","端末内 AI","On-device AI") to t("拿铁酱私人定制八千代智能体 · 本地离线对话，无需账号。","拿铁酱カスタムのヤチヨ。オフラインで利用可能。","Latte's custom Yachiyo agent. Offline chat, no account.")
            "plan"->t("ChatGPT 套餐","ChatGPT プラン","ChatGPT plan") to t("浏览器授权，使用账号可用的模型和额度。无需 API Key。","ブラウザで認証。アカウントの利用枠を使用します。","Authorize in your browser to use eligible models and account limits.")
            "api"->"API Key" to t("兼容 OpenAI 的接口，支持 OpenAI、通义千问和电脑上的 Qwen。云端按服务商规则计费。","OpenAI 互換。OpenAI、通義、PC の Qwen に対応。料金は提供元によります。","OpenAI-compatible API, DashScope or Qwen on your PC. Provider fees may apply.")
            "gateway"->"Yachiyo Gateway" to t("连接已部署的 Luna 网关，由网关处理模型和历史会话。","既存の Luna ゲートウェイでモデルと履歴を管理します。","Your own Luna server handles models and stores conversation history.")
            else->"豆包 2API" to t("通过获取豆包的登录 Cookie 模拟网页操作，可能触发风控或封号。「较低风险」未经验证。","ログイン Cookie でウェブ操作を模倣します。利用制限・凍結のリスクがあります。","Uses login cookies to simulate web actions. Account restrictions or suspension are possible.")
        }
        OptionCard(title,desc,route==id,if(id=="device")t("推荐","推奨","Best fit") else "",!accountBusy){
            if(route!=id)selectProvider(id)
        }
    }
    HorizontalDivider()
    Text(t("当前连接","現在の接続","Selected connection"),fontWeight=FontWeight.SemiBold,color=MaterialTheme.colorScheme.primary)
}

@Composable internal fun MoreOptions(label:String,body:@Composable ColumnScope.()->Unit){
    var open by remember{mutableStateOf(false)}
    TextButton(onClick={open=!open},modifier=Modifier.fillMaxWidth()){
        Text(label,Modifier.weight(1f))
        Text(if(open)"−" else "＋",fontSize=19.sp)
    }
    if(open)Column(Modifier.fillMaxWidth(),verticalArrangement=Arrangement.spacedBy(8.dp),content=body)
}

@Composable internal fun ActionLibrary(vm:Companion,play:(String)->Unit)=with(vm){
    val pins=c.pins()
    var group by remember{mutableIntStateOf(0)}
    var search by remember{mutableStateOf("")}
    val sets=listOf(vrmSocial,vrmMotions.map{it.key to it.value.first},vrmFaces,pins.map{it to actionLabels.getValue(it)})
    val groups=listOf(t("互动","しぐさ","Cues"),t("动作","動作","Moves"),t("表情","表情","Faces"),t("收藏","お気に入り","Saved"))
    Text(t("动作标签","アクションタグ","Action tags"),fontWeight=FontWeight.Bold)
    Hint(t("点标签预览，点星标收藏到输入栏。单独发送 #比耶、#拂袖 或 #星光演出 即可播放，不消耗模型额度。","タグで試し、星で入力欄に追加。#wave も直接使えます。","Tap to preview. Star to pin in chat. Send #wave alone to trigger it without AI."))
    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)){
        groups.forEachIndexed{i,s->FilterChip(group==i && search.isEmpty(),{group=i;search=""},{Text(s)})}
    }
    OutlinedTextField(search,{search=it},singleLine=true,modifier=Modifier.fillMaxWidth(),shape=RoundedCornerShape(16.dp),
        placeholder={Text(t("查找名称或标签 ID","名前・ID で検索","Find action or ID"))},
        trailingIcon={if(search.isNotEmpty())TextButton(onClick={search=""}){Text("×")}})
    val results=if(search.isBlank())sets[group] else sets.take(3).flatten().filter{(id,label)->
        val q=search.trim().removePrefix("#")
        id.contains(q,true)||label.contains(q,true)
    }
    if(results.isEmpty())Hint(t("这里还没有标签。试试其他分类。","ほかの分類を試してください。","Try a different category."))
    results.chunked(2).forEach{pair->
        Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(8.dp)){
            pair.forEach{(id,label)->
                Surface(Modifier.weight(1f),shape=RoundedCornerShape(16.dp),color=MaterialTheme.colorScheme.surfaceVariant.copy(alpha=.65f)){
                    Row(verticalAlignment=Alignment.CenterVertically){
                        TextButton(onClick={play(id)},enabled=stageState=="ready" && !avatarBusy,modifier=Modifier.weight(1f).heightIn(min=48.dp),contentPadding=PaddingValues(4.dp)){
                            Text(if(c.v("ui")=="zh")label else id,fontSize=13.sp)
                        }
                        IconToggleButton(checked=id in pins,onCheckedChange={set("pins",c.pin(id))}){
                            Text(if(id in pins)"★" else "☆",fontSize=21.sp,color=MaterialTheme.colorScheme.secondary)
                        }
                    }
                }
            }
            if(pair.size==1)Spacer(Modifier.weight(1f))
        }
    }
}
