package luna

// Resolve once per reply, when the matching audio segment or silent caption starts.
// Only a local gesture name and its sequence number are passed into the WebView.
private val requests=listOf(
    "salute" to listOf("敬礼","敬个礼","敬礼して","salute"),
    "peace" to listOf("比耶","剪刀手","ピースして","peace sign"),
    "clap" to listOf("鼓掌","拍拍手","拍手して","clap"),
    "stretch" to listOf("伸懒腰","伸展一下","伸びをして","stretch"),
    "conduct" to listOf("指挥","指挥一下","指揮して","conduct"),
    "offer" to listOf("双手奉上","递给我","どうぞのポーズ","present it"),
    "search" to listOf("眺望","看远方","遠くを見て","look into the distance"),
    "thinker" to listOf("托腮","思考一下","考えるポーズ","thinking pose"),
    "pledge" to listOf("扶胸致意","手放胸前","胸に手を","hand on heart"),
    "point" to listOf("指星","指向天空","空を指して","point up"),
    "sweep" to listOf("拂袖","甩袖","袖を振","sweep your sleeve"),
    "curtsy" to listOf("谢幕","行礼","お辞儀して","curtain call"),
    "sway" to listOf("月下舞步","月下起舞","月の舞","moon dance"),
    "pump" to listOf("握拳加油","加油打气","ガッツポーズ","fist pump"),
    "doubleWave" to listOf("双手挥舞","双手挥手","両手を振","wave both hands"),
    "invite" to listOf("邀请","请进","こちらへどうぞ","invite me"),
    "balance" to listOf("展臂","张开双臂","両腕を広げ","spread your arms"),
    "listenEar" to listOf("侧耳","听听看","耳を澄ま","listen closely"),
    "drum" to listOf("敲鼓","打鼓","太鼓を叩","play drums"),
    "finale" to listOf("星光演出","完整演出","ステージを見せ","stage show"),
    "blush" to listOf("脸红","羞红","照れて","blush"),
    "tear" to listOf("泪眼","眼泪","涙目","teary eyes"),
    "spark" to listOf("星星眼","闪亮眼睛","キラキラ目","sparkling eyes"),
    "squint" to listOf("眯眼","挤眼","目を細め","squint"),
    "flat" to listOf("无语","死鱼眼","ジト目","deadpan"),
    "dizzy" to listOf("晕乎乎","转圈眼","ぐるぐる目","dizzy eyes"),
    "grin" to listOf("笑眼","抬袖笑","にっこり","happy eyes"),
    "sweat" to listOf("冒汗","流汗","汗をかく","sweating"),
    "frown" to listOf("皱眉","生气","怒って","frown"),
    "peek" to listOf("偷看","偷瞄","ちら見","peek"),
    "resolve" to listOf("认真","坚定","真剣な顔","determined"),
    "prayer" to listOf("合掌","双手合十","手を合わせ","palms together"),
    "cheer" to listOf("欢呼","举起双手","万岁","ばんざい","万歳","raise both hands","cheer for"),
    "reach" to listOf("摘星","伸手够星","星に手を","reach for the stars"),
    "echo" to listOf("分身","ぶんしん","show your clones","split into three"),
    "wave" to listOf("挥手","挥挥手","招招手","手を振","手をふ","wave hello","wave at","wave to"),
    "dance" to listOf("跳个舞","跳支舞","跳舞","起舞","踊って","ダンスして","dance for","do a dance"),
    "beat" to listOf("打拍子","跟拍","リズムに乗","keep time","follow the beat"),
    "moon" to listOf("看月亮","赏月","月を見","look at the moon"),
    "doze" to listOf("打个盹","打盹","うたた寝","doze off"),
    "shake" to listOf("摇头","首を振","shake your head"),
    "puff" to listOf("鼓脸","鼓起脸","ほっぺを膨ら","pout"),
    "wink" to listOf("眨个眼","眨眨眼","ウインク","wink"),
    "nod" to listOf("点点头","点头","うなずいて","nod your head")
)
private val associations=listOf(
    "clap" to listOf("掌声","拍手を","applause"),
    "pump" to listOf("加油","応援して","がんばって","you can do it"),
    "thinker" to listOf("让我想想","そうだなあ","let me think"),
    "salute" to listOf("收到啦","了解です","roger that"),
    "prayer" to listOf("非常感谢","谢谢你","ありがとう","thank you"),
    "cheer" to listOf("太棒了","万岁","やったね","ばんざい","hooray"),
    "comfort" to listOf("别难过","辛苦了","大丈夫だよ","お疲れ","無理しない","take it easy","it’s okay"),
    "wave" to listOf("早上好","欢迎回来","明天见","おかえり","おはよう","またね","welcome back","see you"),
    "echo" to listOf("我的分身","私の分身","my clones"),
    "dance" to listOf("一起跳舞","一緒に踊","let’s dance","let's dance"),
    "beat" to listOf("节拍","旋律","リズム","メロディ","melody"),
    "moon" to listOf("月光","月亮","月明かり","お月さま","moonlight"),
    "doze" to listOf("好困","眠い","眠くな","sleepy"),
    "bashful" to listOf("不好意思","照れちゃ","恥ずかしい","embarrassed")
)
private val decline=listOf("不要","别再","别给","别跳","别挥","不用","不想","しないで","やめて","don't","do not","never")
internal fun gestureFor(input:String,reply:String):String {
    fun match(text:String,items:List<Pair<String,List<String>>>)=
        items.firstOrNull{(_,phrases)->phrases.any{text.contains(it,ignoreCase=true)}}?.first
    if(decline.any{input.contains(it,ignoreCase=true)})return ""
    return match(input,requests) ?: match(reply,associations).orEmpty()
}
