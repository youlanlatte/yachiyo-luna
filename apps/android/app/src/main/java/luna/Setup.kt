package luna

// Wizard order is intentionally independent of the settings tabs.
internal val setupPages=listOf(0,2,6,1,7,3,4,5)
internal fun Config.agent()=when {
    on("device")->"device"
    on("db")->"doubao"
    on("plan")->"plan"
    on("gateway")->"gateway"
    else->"api"
}
internal fun Config.agents(bundled:Boolean)=listOfNotNull(
    "device".takeIf{bundled && v("tier")=="high"},
    "plan","api","gateway","doubao"
)
internal fun Config.setupStart()=if(on("setup091"))-1
    else if(v("tier") !in listOf("high","low"))0
    else v("setupPage").toIntOrNull()?.coerceIn(0,setupPages.lastIndex)?:0
internal fun Config.canWarm(bundled:Boolean,wizard:Boolean)=
    !wizard && on("setup091") && on("device") && "device" in agents(bundled)
internal fun Config.interruptMs()=v("interruptMs").toIntOrNull()?.takeIf{it in listOf(60,140,240,400)}?:140

internal fun Greeting.addressed(title:String):Greeting {
    val name=title.trim().take(32)
    if(name.isEmpty())return this
    return copy(ja=name+"、"+ja,zh=name+"，"+zh,en=name+", "+en)
}

internal val vrmSocial=listOf(
    "wave" to "抬袖问候","wink" to "眨眼","tilt" to "倾听","nod" to "点头",
    "shake" to "摇头","doze" to "打盹","moon" to "望月","beat" to "跟拍","dance" to "摇摆","bow" to "致谢",
    "smile" to "微笑","glance" to "侧望","startle" to "惊讶","prayer" to "合掌","cheer" to "欢呼",
    "reach" to "摘星","echo" to "分身","bashful" to "害羞","comfort" to "安慰","puff" to "鼓脸","sleeve" to "挥袖"
)
internal val actionLabels=vrmMotions.mapValues{it.value.first}+vrmFaces+vrmSocial
internal fun Config.pins()=v("pins").split(",").map(::resolveAction).filter{it in actionLabels}.distinct()
internal fun Config.pin(id:String):String {
    val current=pins()
    return (if(id in current)current-id else current+listOfNotNull(id.takeIf{it in actionLabels})).joinToString(",")
}
internal fun actionTag(text:String):String? {
    val raw=text.trim().takeIf{it.startsWith('#') || it.startsWith('＃')}?.drop(1)?.trim()?:return null
    val tag=resolveAction(raw)
    return actionLabels.entries.firstOrNull{it.key.equals(tag,true) || it.value==tag}?.key
}
