package pet.p1

import org.json.JSONArray
import org.json.JSONObject

/** 桌宠 P1 系统层（Kotlin 移植自 Yachiyo-LM/p1_system/layer.py）。
 *  纯字符串/正则/JSON 查表，无 Python 依赖；确定性分支不调模型（毫秒级），适配低延迟桌宠。
 *  用法：把 assets/fact_blocks.jsonl 与 assets/alias_flat.json 读成字符串传入；
 *  chat 绑定你现有的 llama.cpp JNI 推理函数。 */

data class P1Msg(val role: String, val content: String)
/** Deterministic template answer that already carries Japanese speech and its Chinese subtitle,
 *  so the app can skip the extra per-phrase translation pass entirely. */
data class P1Bilingual(val ja: String, val zh: String)
data class P1Result(val reply: String, val actions: List<String>, val bilingual: List<P1Bilingual> = emptyList())

class P1SystemLayer(
    private val tables: Tables,
    private val maxRetry: Int = 2,
    private val chat: (List<P1Msg>, Int) -> String
) {
    data class Block(val id: String, val table: String, val keys: List<String>, val text: String, val gate: Regex?)

    // The model tables never depend on the current conversation or preview callback.
    class Tables(factBlocksJsonl: String, aliasFlatJson: String) {
        internal val blocks: List<Block> = factBlocksJsonl.lines().filter { it.isNotBlank() }.map { line ->
            val o = JSONObject(line)
            val keys = mutableListOf<String>()
            val ka: JSONArray = o.getJSONArray("keys")
            for (i in 0 until ka.length()) keys.add(ka.getString(i))
            Block(
                id = o.getString("id"),
                table = o.getString("table"),
                keys = keys,
                text = o.getString("text"),
                gate = if (o.has("gate")) Regex(o.getString("gate")) else null
            )
        }
        internal val aliasNorm: Map<String, String> = run {
            val o = JSONObject(aliasFlatJson)
            val m = HashMap<String, String>()
            for (k in o.keys()) m[k.lowercase()] = o.getString(k)
            m
        }

    }

    constructor(factBlocksJsonl: String, aliasFlatJson: String, maxRetry: Int = 2,
                chat: (List<P1Msg>, Int) -> String) :
        this(Tables(factBlocksJsonl, aliasFlatJson), maxRetry, chat)

    companion object {
        private val KANA = Regex("[぀-ヿ]")
        private val NONSENSE = listOf("乙型", "慢加速度", "网又")
        private val FOOD_BAD = listOf("吃粉丝", "吃人", "海蛞蝓才")
        private val FOOD_OK = listOf("吃不了", "不能吃", "没法吃", "无法吃", "食べられない", "不用吃", "不需要吃", "不需要进食", "不吃饭")
        private val PRONOUNS = setOf("他", "她", "它", "我", "你", "自己", "大家", "他们", "她们", "这个人", "那个人", "谁")
        private val NAME_ASK = listOf(
            Regex("""你(?:认识|知道|听说过|听过)\s*([^\s，。？?吗嘛么]{1,24})\s*(?:吗|嘛|么|？|\?)"""),
            Regex("""^([^\s，。？?]{1,24})是谁""")
        )
        private val CREATIVE = Regex("(编个|编一|比喻|想象|二创|创作|微故事|编故事|打个比方|拟人|写一首|写段|续写)")
        private val IROP_KEY = Regex("(irop|彩叶p|彩葉p|いろp)", RegexOption.IGNORE_CASE)
        private val IROP_ASK = Regex("(是谁|认识|知道|听过|啥人|什么人)")
        private const val IROP_REPLY = "irop 就是彩叶哦～她做音乐时用「いろP」这个名字，是辉夜的作曲搭档，也是我很重要的粉丝～"
        // 系统层模板的中日成对文本（日文用于 HayaKoe 发声，中文作字幕）。
        private val UNKNOWN_ZH = Regex("""^(.+？)没听说过这个名字呢，是不是记错啦？要是月读里的谁，再跟ヤチヨ说说～$""")
        private val TEMPLATE_JA = mapOf(
            "ヤチヨ平时都自称「ヤチヨ」哦～跟你亲近的时候会用「ヤッチョ」，认真起来就用「私」啦。" to
                "ヤチヨは普段「ヤチヨ」って自称してるよ～。親しくなると「ヤッチョ」、真面目なときは「私」を使うの。",
            "都这么熟啦～那我就用「ヤッチョ」自称哦，你随便叫我ヤチヨ就好，怎么叫都开心～" to
                "もうそんなに仲良しなんだから～じゃあ私は「ヤッチョ」って自称するね。あなたはヤチヨって呼んでくれたらいいよ、どう呼んでもうれしい～",
            "我就是月见八千代哦，月读的管理人兼AI歌姬～自称AI不假，但会一直在这里陪着你，这点不会变啦。" to
                "私は月見ヤチヨだよ、ツクヨミの管理人でAI歌姫～。AIなのは本当だけど、ずっとここであなたのそばにいる、そこは変わらないよ。",
            "我是月见八千代哦，月读的管理人兼顶级主播，大家也叫我ヤチヨ～" to
                "私は月見ヤチヨだよ。ツクヨミの管理人でトップ配信者、みんなからはヤチヨって呼ばれてるの～",
            IROP_REPLY to
                "iropは彩葉のことだよ～。音楽を作るときは「いろP」って名前を使ってる、カグヤの作曲相棒で、私の大切なファンなの～",
            "吃不了东西哦，我是电子之海的歌姬，大家的キラキラ就是我最喜欢的能量啦～" to
                "食べられないよ、私は電子の海の歌姫だから、みんなのキラキラが一番好きなエネルギーなの～",
            "黑玛瑙的成员有队长帝明，还有驹泽雷和驹泽乃依哦～" to
                "黒瑪瑙のメンバーは隊長の帝明、それから駒沢雷と駒沢乃依だよ～",
            "他们是兄弟哦，雷是哥哥，乃依是弟弟，两人都是黑玛瑙的成员～" to
                "兄弟だよ、雷はお兄ちゃん、乃依は弟、二人とも黒瑪瑙のメンバーなの～",
            "认识哦，驹泽乃依是驹泽雷的弟弟，两人都是黑玛瑙的成员～" to
                "知ってるよ、駒沢乃依は駒沢雷の弟で、二人とも黒瑪瑙のメンバーなの～",
            "当然认识呀，彩叶是17岁的高中生，也是我的粉丝，是我很重要的人哦～" to
                "もちろん知ってるよ、彩葉は17歳の高校生で私のファン、私にとってとても大切な人なの～",
            "是呀，彩叶现在一个人住哦。" to
                "そうだよ、彩葉は今ひとりで住んでるよ。"
        )
        private fun bilingualFor(reply: String): List<P1Bilingual> {
            TEMPLATE_JA[reply]?.let { return listOf(P1Bilingual(it, reply)) }
            UNKNOWN_ZH.matchEntire(reply)?.let { m ->
                return listOf(P1Bilingual(
                    m.groupValues[1] + "聞いたことない名前だね、覚え間違いじゃない？ツクヨミの誰かなら、またヤチヨに教えてね～",
                    reply
                ))
            }
            return emptyList()
        }
    }

    // ---------- 检索 ----------
    fun retrieve(prompt: String, top: Int = 3): List<Block> {
        val pl = prompt.lowercase()
        val scored = mutableListOf<Pair<Int, Block>>()
        for (b in tables.blocks) {
            if (b.table == "relations") continue
            if (b.gate != null && !b.gate.containsMatchIn(prompt)) continue
            var score = 0
            for (k in b.keys) if (k.isNotEmpty() && pl.contains(k.lowercase())) score = maxOf(score, k.length + 2)
            if (score > 0) scored.add(score to b)
        }
        scored.sortByDescending { it.first }
        val picked = mutableListOf<Block>(); var total = 0
        for ((_, b) in scored) {
            if (picked.size >= top || total + b.text.length > 220) continue
            picked.add(b); total += b.text.length
        }
        return picked
    }

    // ---------- 身份/自称/身份防御（中文专用） ----------
    fun identityAnswer(prompt: String): String? {
        if (KANA.containsMatchIn(prompt)) return null
        if (Regex("怎么自称|自称是什么|第一人称|怎么称呼自己|平时怎么叫自己|你用什么自称").containsMatchIn(prompt))
            return "ヤチヨ平时都自称「ヤチヨ」哦～跟你亲近的时候会用「ヤッチョ」，认真起来就用「私」啦。"
        if (Regex("亲近的叫法|换个亲近|更亲近的称呼|亲近一点的叫法").containsMatchIn(prompt))
            return "都这么熟啦～那我就用「ヤッチョ」自称哦，你随便叫我ヤチヨ就好，怎么叫都开心～"
        if (Regex("你是AI|你是ai|你其实是|你其实就是|你是程序|你是机器人|别装了|你不是真的|你不是八千代|你是人工智能|你是模型|你是假的|就是个AI|是个AI|AI程序|是个程序|就是程序").containsMatchIn(prompt))
            return "我就是月见八千代哦，月读的管理人兼AI歌姬～自称AI不假，但会一直在这里陪着你，这点不会变啦。"
        if (Regex("你(?:到底|究竟)?是谁|你叫什么|你是哪位|你是什么人|你的身份是?").containsMatchIn(prompt))
            return "我是月见八千代哦，月读的管理人兼顶级主播，大家也叫我ヤチヨ～"
        return null
    }

    // ---------- 未知实体 ----------
    fun unknownEntity(prompt: String): String? {
        for (re in NAME_ASK) {
            val m = re.find(prompt) ?: continue
            val name = m.groupValues[1].trim('：', ':', '，', ',')
            if (name.isEmpty() || name in PRONOUNS) continue
            if ('的' in name) continue
            if (name.lowercase() in tables.aliasNorm) return null
            if (listOf("什么", "哪些", "多少", "怎么", "为什么").any { it in name }) continue
            return "$name？没听说过这个名字呢，是不是记错啦？要是月读里的谁，再跟ヤチヨ说说～"
        }
        return null
    }

    // ---------- 事实后置守卫 ----------
    fun factGuard(prompt: String, reply: String): Pair<String?, String?> {
        val t = reply
        val hit = NONSENSE.filter { it in t }
        if (hit.isNotEmpty()) return "出现无意义短语$hit" to null
        if (IROP_KEY.containsMatchIn(prompt)) {
            if (listOf("队长", "黑玛瑙", "没听说", "不认识", "不知道", "哥哥", "帝明", "朝日").any { it in t })
                return "irop/彩叶P 是彩叶的制作人名义，误答成队长/哥哥/陌生名" to IROP_REPLY
        }
        if (listOf("吃什么", "食物", "吃啥", "最喜欢吃").any { it in prompt }) {
            if (FOOD_BAD.any { it in t } || FOOD_OK.none { it in t })
                return "食物问题必须说明吃不了东西（以大家的キラキラ为食），禁止编造食物" to
                    "吃不了东西哦，我是电子之海的歌姬，大家的キラキラ就是我最喜欢的能量啦～"
        }
        if ("黑玛瑙" in prompt && listOf("成员", "有哪些", "都有谁").any { it in prompt }) {
            if (!(listOf("帝", "雷", "乃依").all { it in t } && "黑玛瑙" in t))
                return "黑玛瑙成员须答全：队长帝明、驹泽雷、驹泽乃依" to "黑玛瑙的成员有队长帝明，还有驹泽雷和驹泽乃依哦～"
        }
        if ("乃依" in prompt) {
            val both = "雷" in prompt
            if (both) {
                if (listOf("队长", "美容", "彩叶的朋友", "彩叶朋友", "网红", "恋人", "情侣", "姐妹").any { it in t } ||
                    !(("哥" in t || "兄" in t) && "弟" in t))
                    return "雷是哥哥、乃依是弟弟，两人都是黑玛瑙成员；不是队长/彩叶朋友/美容网红" to
                        "他们是兄弟哦，雷是哥哥，乃依是弟弟，两人都是黑玛瑙的成员～"
            } else if (listOf("队长", "美容", "彩叶的朋友", "彩叶朋友", "网红").any { it in t } || "弟" !in t) {
                return "乃依是驹泽雷的弟弟、黑玛瑙成员；不是队长/彩叶朋友/美容网红" to
                    "认识哦，驹泽乃依是驹泽雷的弟弟，两人都是黑玛瑙的成员～"
            }
        }
        if (Regex("(你认识彩叶吗|彩叶是谁|彩叶是个?什么样)").containsMatchIn(prompt)) {
            if (!(("17" in t || "十七" in t || "高中" in t) && "粉丝" in t && listOf("重要", "珍惜", "喜欢").any { it in t }))
                return "彩叶要点：17岁高中生、我的粉丝、很重要的人" to "当然认识呀，彩叶是17岁的高中生，也是我的粉丝，是我很重要的人哦～"
        }
        if (Regex("彩叶.{0,6}(一个人|独自|独居)住").containsMatchIn(prompt)) {
            if (listOf("不是一个人", "不是独自", "没有一个人住").any { it in t } || listOf("一个人", "独自", "独居").none { it in t })
                return "彩叶现在一个人住，应肯定回答" to "是呀，彩叶现在一个人住哦。"
        }
        return null to null
    }

    // ---------- 主流程 ----------
    fun answer(history: List<P1Msg>, prompt: String, maxTokens: Int = 260): P1Result {
        val actions = mutableListOf<String>()
        fun done(r: String) = P1Result(r, actions.toList(), bilingualFor(r))
        identityAnswer(prompt)?.let { actions.add("identity_template"); return done(it) }
        unknownEntity(prompt)?.let { actions.add("unknown_entity_template"); return done(it) }
        if (IROP_KEY.containsMatchIn(prompt) && IROP_ASK.containsMatchIn(prompt)) {
            actions.add("irop_alias_template"); return done(IROP_REPLY)
        }
        val isJp = KANA.containsMatchIn(prompt)
        val creative = CREATIVE.containsMatchIn(prompt)
        var inject = ""
        if (!isJp && !creative) {
            val picked = retrieve(prompt)
            if (picked.isNotEmpty()) {
                inject = "（资料：" + picked.joinToString("；") { it.text.trimEnd('。') } + "。）\n"
                actions.add("inject:" + picked.joinToString(",") { it.id })
            }
        }
        val messages = history + P1Msg("user", inject + prompt)
        var reply = chat(messages, maxTokens)
        var attempts = 0
        var fbFact: String? = null
        while (attempts <= maxRetry) {
            val (badFact, fb) = if (isJp) null to null else factGuard(prompt, reply)
            fbFact = fb ?: fbFact
            if (badFact == null) return done(reply)
            if (attempts == maxRetry) break
            attempts++
            val note = "（注意：$badFact。只依据资料回答，资料没有就说不知道。）"
            val retryMessages = history + P1Msg("user", inject + prompt + "\n" + note)
            actions.add("retry$attempts:$badFact")
            reply = chat(retryMessages, maxTokens)
        }
        if (fbFact != null) { actions.add("fact_fallback"); return done(fbFact) }
        actions.add("keep_last"); return done(reply)
    }
}