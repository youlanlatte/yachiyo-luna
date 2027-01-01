package luna

import kotlin.random.Random
import org.json.*

internal fun Config.warmth()=when(v("warmth")){
    "0"->"Use polite, calm language and give the user space. Avoid teasing and nicknames."
    "2"->"Sound like a warm, playful host speaking to a familiar friend. Reflect a detail and offer specific encouragement. Use the requested name sparingly."
    else->"Speak like an easygoing, attentive friend. Be natural and concise."
}

internal fun Config.intervalMs(random:Random=Random.Default)=when(v("initiative")){
    "1"->30*60000L
    "2"->15*60000L
    "3"->5*60000L
    "random"->random.nextLong(5*60000L,30*60000L+1)
    else->0L
}

internal class Openings(private val random:Random=Random.Default,private var previous:Int=-1){
    private val topics=listOf(
        "后台刚空出一首歌的时间，问对方想用怎样的节奏配今天。",
        "在月读准备一段虚拟舞台灯光，请对方挑一种和此刻心情相称的颜色。",
        "想象两个分身为同一段舞编了不同的结尾，轻松地讲个小插曲。",
        "用八千岁只是设定这个玩笑，带出一件刚学会的小事。",
        "想象在月读的创作区开一家小店，请对方给它起名字。",
        "用直播收音前的口吻，邀请对方分享今天听到的一个声音。",
        "从彩叶做音乐的专注说起，聊一个没完成也值得保留的灵感。",
        "从辉夜的好奇心出发，想象一个有趣的虚拟道具。",
        "像彩排结束那样留一刻安静，轻声说一句不需要回答的鼓励。",
        "编一小段适合和太鼓的拟声节拍，让话题自然停在节奏上。",
        "邀请对方给今晚的月读电台起一个四字标题。",
        "把最近聊过的一个轻松细节变成舞台画面，没有上下文就说一件彩排趣事。")
    private val bag=mutableListOf<Int>()
    val last:Int get()=previous
    fun next(hour:Int,launch:Boolean):String{
        if(bag.isEmpty()){
            bag.addAll(topics.indices.shuffled(random))
            if(bag.first()==previous)bag.add(bag.removeAt(0))
        }
        previous=bag.removeAt(0)
        val time=DayPart.at(hour).label
        return "现在是"+time+"。"+(if(launch)"自然地打个招呼。" else "主动开启一个小话题。")+
            topics[previous]+"只说一两句，不要逐字复述提示，不要追问、不索要陪伴、不假装看到用户的环境。"
    }
}

internal fun imageMessage(text:String,jpeg:String?,responses:Boolean):JSONObject{
    if(jpeg==null)return message("user",text)
    val url="data:image/jpeg;base64,"+jpeg
    val parts=JSONArray()
        .put(obj("type" to if(responses)"input_text" else "text","text" to text))
        .put(if(responses)obj("type" to "input_image","image_url" to url)
            else obj("type" to "image_url","image_url" to obj("url" to url)))
    return obj("role" to "user","content" to parts)
}
internal fun gatewayRun(session:String,text:String,jpeg:String?):JSONObject{
    val run=obj("type" to "run","session_id" to session,"permission_level" to "low","input" to text)
    if(jpeg!=null)run.put("input_images",JSONArray().put(obj("name" to "photo.jpg",
        "mime_type" to "image/jpeg","data_url" to "data:image/jpeg;base64,$jpeg")))
    return run
}


internal fun promptFor(cfg:Config,persona:String,temporary:Boolean,automatic:Boolean,spoken:String,sub:String,
                       now:java.time.ZonedDateTime=java.time.ZonedDateTime.now()):String{
        val jp=cfg.on("bilingual")
        val dual=sub!=spoken
        val style=cfg.v("persona").ifBlank{
            when {
                cfg.on("gateway")->""
                jp && cfg.smallLocalModel() && persona.startsWith("# 月见八千代")->SHORT_PERSONA
                else->persona
            }
        }
        return buildString {
            appendLine(style)
            appendLine(cfg.warmth())
            appendLine(now.clockPrompt())
            if(automatic)appendLine("This is your own opening, not a user statement. Respond directly without referring to instructions.")
            if(!temporary){
                appendLine("User nickname: "+cfg.v("nick")+". Address them as: "+cfg.v("title"))
                appendLine("User preferences: "+cfg.v("memory"))
            }
            if(jp)appendLine(cfg.japanesePrompt()) else appendLine("Reply naturally in $spoken. Use short spoken sentences without Markdown or stage directions.")
            if(!jp && dual)appendLine("Each line must contain one sentence in $spoken, then the literal separator |||, then its translation in $sub. End every pair with a newline.")
        }
}

internal fun Config.allowTopic(onStage:Boolean,controls:Boolean,listening:Boolean,busy:Boolean,
                               temporary:Boolean,unanswered:Boolean,pending:Boolean,planReady:Boolean):Boolean{
    if(!onStage || controls || listening || busy || temporary || unanswered || pending || on("dnd") || !on("ready"))return false
    return on("idleLines") || hasChatRoute(planReady)
}

internal fun Config.hasChatRoute(planReady:Boolean):Boolean{
    return when{
        on("device")->true
        on("db")->DoubaoApi.loggedIn(v("dbCookie"))
        on("plan")->planReady && v("planModel").isNotBlank()
        on("gateway")->v("gw").isNotBlank()
        else->v("model").isNotBlank() && (v("key").isNotBlank() || v("base").startsWith("http://"))
    }
}
