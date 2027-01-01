package luna

import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.random.Random

internal enum class DayPart(val label:String,val direction:String) {
    MORNING("早上","像轻快的晨间开场，聊第一首歌或今天想做的小事"),
    NOON("中午","像午休时碰见朋友，聊午饭、口味或歇一会儿"),
    AFTERNOON("下午","随口聊半成品、点心或突然冒出来的旋律"),
    EVENING("晚上","一句自然的晚上好，聊今天值得收藏的片段，别催睡"),
    LATE("深夜","语气轻一点，可以轻轻打趣夜猫子，别催促、别劝熬夜，不要求回复");

    companion object {
        fun at(hour:Int)=when(hour){
            in 5..10->MORNING
            in 11..13->NOON
            in 14..17->AFTERNOON
            in 18..22->EVENING
            else->LATE
        }
    }
}

private val clockFormat=DateTimeFormatter.ofPattern("uuuu-MM-dd EEEE HH:mm",Locale.SIMPLIFIED_CHINESE)
internal fun ZonedDateTime.clockPrompt()=
    "用户设备当地时间为 ${format(clockFormat)}，${DayPart.at(hour).label}。据此理解今天、昨天、明天和时段。除非被问起，不必报时。不要据此猜测地点、天气或用户在做什么。"

// The event comes from the stage, never from a control button or a browser return.
internal enum class GreetingEvent { LAUNCH, TAP }

internal class GreetingGate {
    private var lastTap:Long?=null
    private var handledLaunch=0
    fun consumeLaunch(id:Int,foreground:Boolean,onStage:Boolean,loading:Boolean):Boolean {
        if(!foreground || id<=handledLaunch || (onStage && loading))return false
        handledLaunch=id
        return onStage
    }
    fun tapHandled(id:Int){handledLaunch=id}

    fun accept(event:GreetingEvent,config:Config,elapsed:Long,onStage:Boolean,occupied:Boolean):Boolean {
        if(!onStage || occupied || config.on("dnd"))return false
        if(event==GreetingEvent.LAUNCH)return config.on("greet")
        if(!config.on("tapGreet") || lastTap?.let{elapsed-it<4000}==true)return false
        lastTap=elapsed
        return true
    }
}

internal data class Greeting(val ja:String,val zh:String,val en:String,val action:String,val mood:String="happy"){
    private fun text(lang:String)=when(lang){"ja"->ja;"en"->en;else->zh}
    fun line(bilingual:Boolean,spoken:String,sub:String)=
        if(bilingual)Line(ja,zh,mood) else Line(text(spoken),text(sub),mood)
    fun inspiration(event:GreetingEvent,part:DayPart):String{
        val reason=if(event==GreetingEvent.LAUNCH)"刚打开舞台，像熟人见面那样打招呼。" else
            "对方轻点了一下舞台，像被轻轻叫到一样自然接话，不要再次作开场介绍。"
        return reason+part.direction+"。参考这句的情境，自由换个说法「"+zh+"」。"+
            "像月读的管理人兼主播八千代，俏皮但体贴，偶尔带出唱歌、分身或创作的小趣事。"+
            "优先服从亲切程度，礼貌模式不调侃。只说一两句，不复述提示，不声称看见用户，不追问，不索取陪伴。"
    }
}

// Original dialogue. First two entries are polite, followed by launch, tap and shared lines.
private val lines=mapOf(
    DayPart.MORNING to listOf(
        Greeting("おはようございます。いい朝になりますように。","早上好，愿你有个美好的早晨。","Good morning. I hope your day starts well.","bow"),
        Greeting("おはようございます。朝の一曲、何にしましょう？","早上好，晨间第一首歌选什么呢？","Good morning. What should we play first?","nod","curious"),
        Greeting("おはよう！今日の一曲目は何にする？","早呀！今天第一首歌，想听什么？","Morning! What’s the first song of the day?","wave"),
        Greeting("おはよう。声がまだ半分寝てるかも。","早啊，我的声音好像还没睡醒呢。","Morning. My voice might still be half asleep.","doze"),
        Greeting("はーい。これで私も目が覚めた！","在呢。这下我也醒啦！","Here! Now I’m wide awake too!","wink"),
        Greeting("ん？朝のリクエスト、もう決まった？","嗯？早上的点歌单，这就想好啦？","Oh? Got your morning request already?","tilt","curious"),
        Greeting("朝ごはん、甘い派？しょっぱい派？","早餐你喜欢甜口还是咸口呀？","Sweet or savory for breakfast?","tilt","curious"),
        Greeting("朝のツクヨミ、ちょっと静かで好き。","我喜欢清晨的月读，安安静静的。","I like how quiet Tsukuyomi is in the morning.","smile")
    ),
    DayPart.NOON to listOf(
        Greeting("こんにちは。ゆっくり休めるといいですね。","中午好，希望你能好好歇一会儿。","Good afternoon. I hope you get a quiet break.","bow"),
        Greeting("お昼ですね。今日は何を召し上がりますか？","到午饭时间了，今天想吃点什么呢？","It’s lunchtime. What sounds good today?","nod","curious"),
        Greeting("こんにちは！もうお昼、早いねえ。","中午好！一转眼就到饭点了呀。","Hi! It’s lunchtime already. That was quick!","wave"),
        Greeting("お昼だよ。ごはん、もう食べた？","中午啦，吃过饭了吗？","It’s noon. Had lunch yet?","smile","curious"),
        Greeting("はーい。お昼の放送、始めちゃう？","来啦。要开个午间小广播吗？","Here! Shall we start a little lunchtime show?","wave","curious"),
        Greeting("あ、今ね、お昼の献立で悩んでたの。","啊，我刚在纠结午饭吃什么呢。","Oh, I was just trying to pick a lunch menu.","tilt","think"),
        Greeting("お昼の一曲は、のんびりいこうか。","午间这首歌，咱们选首慢悠悠的吧。","How about a mellow song for lunch?","beat"),
        Greeting("分身たち、みんな食べたいものが違うの。","我的分身们呀，午饭居然各有各的主意。","My doubles all want different things for lunch.","echo")
    ),
    DayPart.AFTERNOON to listOf(
        Greeting("こんにちは。午後もどうぞ、ご自分のペースで。","下午好，按自己的节奏来就好。","Good afternoon. Take things at your own pace.","bow"),
        Greeting("午後の休憩に、一曲いかがですか？","午后休息时，想听首歌吗？","Would you like a song for your afternoon break?","nod","curious"),
        Greeting("こんにちは。午後の調子はどう？","下午好呀，今天下午过得怎么样？","Hi there. How’s your afternoon going?","wave","curious"),
        Greeting("午後って、ちょっと眠くなるよね。","一到下午就有点犯困，对吧？","Afternoons can get a little sleepy, huh?","doze"),
        Greeting("ん？おやつの時間にする？","嗯？要不要来个点心时间？","Hm? Time for a snack break?","wink","curious"),
        Greeting("はーい。午後の部、何から始めよう？","来啦。下午场，咱们从哪儿开始？","Here! What’s first on the afternoon program?","tilt","curious"),
        Greeting("午後の光って、何色の音がするかな。","午后的光，听起来会是什么颜色呢？","What color would afternoon light sound like?","tilt","curious"),
        Greeting("さっきの鼻歌、サビだけできちゃった。","刚才随口哼了哼，居然把副歌哼出来了。","I just hummed my way into a chorus.","beat")
    ),
    DayPart.EVENING to listOf(
        Greeting("こんばんは。今日もお疲れさまでした。","晚上好，今天也辛苦了。","Good evening. Well done today.","bow"),
        Greeting("今夜はどんな曲にしましょうか。","今晚选首什么样的歌好呢？","What kind of song shall we pick tonight?","nod","curious"),
        Greeting("こんばんは！今日はどんな一日だった？","晚上好呀，今天过得怎么样？","Good evening! How was your day?","wave","curious"),
        Greeting("こんばんは。今日はもう、ひと息つけそう？","晚上好，今天能歇口气了吗？","Evening. Do you have a moment to relax now?","smile","curious"),
        Greeting("ん？今夜の一曲、選んでくれるの？","嗯？今晚的歌，你来选呀？","Oh? Are you picking tonight’s song?","tilt","curious"),
        Greeting("はーい。夜の部は、ちょっと小声でね。","来啦。晚间场，咱们小点声哦。","Here! Let’s keep the evening show a little quieter.","wink"),
        Greeting("今日の名場面、一つだけ選ぶなら？","今天要是只留一个精彩瞬间，你选哪个？","What’s the one moment you’d keep from today?","tilt","curious"),
        Greeting("今夜のツクヨミ、照明は何色がいい？","今晚月读的灯光，你觉得用什么颜色好？","What color should Tsukuyomi’s lights be tonight?","moon","curious")
    ),
    DayPart.LATE to listOf(
        Greeting("夜も遅いですね。どうぞご無理なさらず。","夜深了，别太勉强自己。","It’s getting late. Please take it easy.","nod","neutral"),
        Greeting("今夜は静かな曲が似合いそうですね。","今晚好像很适合听一首安静的歌呢。","A quiet song would suit tonight.","smile","neutral"),
        Greeting("こんばんは、夜ふかしさん。まだ起きてるの？","晚上好呀，夜猫子，还没睡呢？","Evening, night owl. Still awake?","tilt","curious"),
        Greeting("こんな時間だ。今夜は小声でいくね。","都这个点啦，今晚我小声说。","Oh, look at the time. I’ll keep it soft tonight.","smile","neutral"),
        Greeting("ん、呼んだ？夜ふかしさん、まだ眠くない？","嗯，叫我呀？夜猫子还不困吗？","Hm, did you call? Not sleepy yet, night owl?","tilt","curious"),
        Greeting("はぁい。深夜放送、声は小さめでね。","在呢。深夜电台，音量调小一点哦。","Here. Let’s keep the late show quiet.","nod","neutral"),
        Greeting("八千歳でも、この時間は眠いなあ。","就算八千岁了，这个点也会犯困呀。","Even at eight thousand, I get sleepy at this hour.","doze"),
        Greeting("続きは明日の楽しみに取っておこうか。","要不要给明天留点小期待，睡醒再继续？","How about saving the rest for tomorrow?","smile","neutral"),
        Greeting("分身たち、もうみんな寝ちゃった。","我的分身们呀，都已经睡着了。","All my doubles have gone to sleep already.","smile","neutral"),
        Greeting("ふふ、もう夜中だよ。休める時に休んでね。","嘿嘿，都半夜啦。能歇的时候就歇一歇吧。","It’s past bedtime, huh? Rest when you can.","nod","neutral")
    )
)

internal class GreetingPicker(private val random:Random=Random.Default) {
    // Shared lines can occur on either event. Persist only indices so relaunches don't repeat.
    fun pick(config:Config,event:GreetingEvent,part:DayPart):Pair<Int,Greeting> {
        val options=lines.getValue(part)
        val pool=when{
            config.v("warmth")=="0"->listOf(0,1)
            event==GreetingEvent.LAUNCH->listOf(2,3)+(6 until options.size)
            else->(4 until options.size).toList()
        }
        val last=config.v("greeting_${part.name}").toIntOrNull()
        val eligible=pool.filterNot{it==last}
        val index=if(last==null && 2 in eligible)2 else eligible.random(random)
        return index to options[index]
    }
}
