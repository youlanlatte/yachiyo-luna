package luna

internal val vrmMotions=linkedMapOf(
    "salute" to ("敬礼" to 3350L),
    "peace" to ("比耶" to 3450L),
    "clap" to ("鼓掌" to 3850L),
    "stretch" to ("伸懒腰" to 4850L),
    "conduct" to ("指挥" to 5550L),
    "offer" to ("双手奉上" to 4150L),
    "search" to ("眺望" to 4350L),
    "thinker" to ("托腮" to 3950L),
    "pledge" to ("扶胸致意" to 3750L),
    "point" to ("指星" to 3850L),
    "sweep" to ("拂袖" to 4250L),
    "curtsy" to ("谢幕" to 4550L),
    "sway" to ("月下舞步" to 6750L),
    "pump" to ("握拳加油" to 3550L),
    "doubleWave" to ("双手挥舞" to 4050L),
    "invite" to ("邀请" to 3850L),
    "balance" to ("展臂" to 5150L),
    "listenEar" to ("侧耳" to 3450L),
    "drum" to ("敲鼓" to 4450L),
    "finale" to ("星光演出" to 9550L)
)
internal val vrmFaces=listOf(
    "blush" to "脸红",
    "tear" to "泪眼",
    "spark" to "星星眼",
    "squint" to "眯眼",
    "flat" to "无语",
    "dizzy" to "晕乎乎",
    "grin" to "笑眼",
    "sweat" to "冒汗",
    "frown" to "皱眉",
    "peek" to "偷看",
    "resolve" to "认真"
)
private val oldPins=mapOf(
    "Idle" to "glance",
    "B01_Sleeve" to "sweep",
    "B02_Lift" to "salute",
    "B02_Lower" to "curtsy",
    "S41_A" to "conduct",
    "S41_Au" to "point",
    "S41_B" to "sway",
    "S41_Bu" to "stretch",
    "S41_Sweep" to "search",
    "S41_Vowels" to "beat",
    "S41_Wide" to "balance",
    "S41_X" to "drum",
    "S41_Official" to "finale",
    "S41_Original" to "dance",
    "J5_EyeTest" to "peek",
    "J8_Gravity" to "sway",
    "B02_Normal" to "smile",
    "B02_Pinch" to "squint",
    "B02_Joy" to "grin",
    "B02_Flat" to "flat",
    "B02_Dizzy" to "dizzy",
    "B02_ArmUp" to "wave",
    "B02_ArmDown" to "bow",
    "Sleeve_Pinch" to "peace",
    "Sleeve_Joy" to "sleeve",
    "Sleeve_Flat" to "thinker",
    "Sleeve_Dizzy" to "dizzy"
)
internal fun resolveAction(id:String)=oldPins[id]?:id

private val originalIdle=mapOf(
    DayPart.MORNING to listOf(
        Greeting("朝の音って、案外にぎやかですね。","清晨的声音，意外地热闹呢。","Mornings sound surprisingly lively.","glance"),
        Greeting("朝の一曲、ピアノで始めましょうか。","早上的第一首，用钢琴开场好吗？","Shall we start with piano?","conduct"),
        Greeting("あれ、私より先に小鳥が歌ってる！","哎呀，小鸟抢在我前面开唱了！","The birds beat me to the opening song!","startle"),
        Greeting("発声練習、あ、え、い。ふふ、まだ眠い。","开开嗓，啊、诶、咿。嘿嘿，还是有点困。","Vocal warm-up! Hehe, still sleepy.","doze")),
    DayPart.NOON to listOf(
        Greeting("お昼の放送は、少しのんびりいきましょう。","午间广播，咱们慢悠悠地来吧。","Let's take the lunch show slowly.","smile"),
        Greeting("お茶を一口。いい休憩になりますね。","喝口茶，正好歇一歇。","A sip of tea makes a nice break.","nod"),
        Greeting("おにぎりの具、分身たちの票が割れたよ。","饭团馅选什么，分身们投票打成平手啦。","My doubles tied on rice ball fillings.","peace"),
        Greeting("おなかの音、マイクに入ってないよね？","肚子咕噜的声音，没被麦克风收进去吧？","Did the mic catch my stomach rumbling?","bashful")),
    DayPart.AFTERNOON to listOf(
        Greeting("午後の光、ステージにも似合いそうですね。","下午的光线，用在舞台上应该也很美。","Afternoon light would suit the stage.","moon"),
        Greeting("新しい曲の題名を考えているところです。","我正在给新曲想名字呢。","I'm working on a title for a new song.","thinker"),
        Greeting("今のメロディー、忘れないうちにメモしよっと。","刚才这段旋律，得趁没忘赶紧记下来。","Let me jot down that melody.","drum"),
        Greeting("三時のおやつ、たこ焼きってありかな？","下午茶吃章鱼烧，你觉得行不行呀？","Takoyaki for a snack?","wink")),
    DayPart.EVENING to listOf(
        Greeting("今夜は、月明かりみたいな照明にしましょう。","今晚的舞台，就用月光一样的灯吧。","Let's light the stage like moonlight.","moon"),
        Greeting("今日の終わりに、静かな曲はいかがですか。","用一首安静的歌结束今天，怎么样？","How about a quiet song to end the day?","tilt"),
        Greeting("袖を振ると、星がこぼれそうだね。","袖子一挥，星星好像就要洒出来啦。","A wave of my sleeve could scatter stars.","sweep"),
        Greeting("ツクヨミの夜景、今日は桃色にしちゃおう。","今晚给月读的夜景染上桃粉色吧。","Let's paint Tsukuyomi pink tonight.","invite")),
    DayPart.LATE to listOf(
        Greeting("深夜の放送は、ここでおしまいです。おやすみなさい。","深夜广播就到这里，晚安。","That's all for tonight. Good night.","curtsy","neutral"),
        Greeting("夜も更けましたね。どうぞゆっくりお休みください。","夜深了，祝你睡个好觉。","It's late. Sleep well.","comfort","neutral"),
        Greeting("あくびまで、分身とそろっちゃった。","连打哈欠都和分身同步了。","Even our yawns are in sync.","stretch","neutral"),
        Greeting("月のライト、少し暗くしておくね。","月亮的小夜灯，我调暗一点啦。","I'll dim the moon lamp a little.","pledge","neutral"))
)
internal val idleBank=originalIdle.mapValues{(part,original)->original+idleExtras.getValue(part)}
internal fun idlePool(config:Config,part:DayPart):List<Int>{
    val pool=idleBank.getValue(part).indices.filter{config.v("warmth")!="0" || it<2 || it in 4..9}
    val recent=config.v("seen_"+part.name).split(",").mapNotNull{it.toIntOrNull()}
    return (pool-recent.toSet()).ifEmpty{pool}
}
internal fun idlePath(ja:String):String{
    val sha=java.security.MessageDigest.getInstance("SHA-256").digest(ja.toByteArray())
    return "idle/"+sha.take(10).joinToString(""){"%02x".format(java.util.Locale.ROOT,it)}+".wav"
}
internal fun Config.afterIdle(part:DayPart,index:Int):Config{
    val pool=idlePool(this,part)
    val seen=idleBank.getValue(part).indices.filter{it !in pool || it==index}
    return this+mapOf("seen_"+part.name to seen.joinToString(","),"idle_"+part.name to index.toString())
}
internal fun idleLine(config:Config,part:DayPart):Pair<Int,Greeting>{
    val options=idleBank.getValue(part)
    val last=config.v("idle_"+part.name).toIntOrNull()
    val pool=idlePool(config,part)
    val index=pool.filter{it!=last}.ifEmpty{pool}.random()
    return index to options[index]
}
