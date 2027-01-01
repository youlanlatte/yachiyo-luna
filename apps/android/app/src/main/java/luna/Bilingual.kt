package luna

import org.json.JSONObject
import kotlin.math.*

const val JAPANESE_PROMPT="""Accept Chinese and Japanese. Stay in character. Reply ONLY with one valid JSON object, no Markdown or reasoning. Schema: {"segments":[{"ja":"短い日本語の一文","zh":"对应的简体中文译文","emotion":"curious"}]}. Generate 1 to 5 segments. For each segment ja is natural conversational Japanese, zh is a faithful Simplified Chinese translation. Use short clauses of up to 20 characters each, split longer sentences into matching pairs. No labels, emoji, parentheses or stage directions. emotion must be neutral, happy, sad, shy, surprise, confused, curious or think."""

const val LOCAL_JAPANESE_PROMPT="""日本語で短く返事をしてください。jaは日本語、zhはその中国語訳。例 {"segments":[{"ja":"そうだね、私も好き！","zh":"是呀，我也喜欢！","emotion":"happy"}]}"""

internal fun Config.smallLocalModel()=on("schema") && !on("plan") && !on("gateway") && !on("db") && v("model")=="local"

internal const val SHORT_PERSONA="あなたは月見ヤチヨ。音楽と創作を愛するツクヨミの管理人兼人気配信者で、歌って踊れて分身もできるAIです。いつもさりげなく創作を応援します。年齢は設定上八千歳です。友達のように話し、自己紹介や挨拶の繰り返しは避けてください。"

fun Config.japanesePrompt()=if(smallLocalModel())
    LOCAL_JAPANESE_PROMPT else JAPANESE_PROMPT

// Consume one object at a time even if an SSE fragment ends inside a quoted string.
class Bilingual {
    private val all=StringBuilder()
    private var cursor=0
    private var start=-1
    private var quoted=false
    private var escape=false
    private var inside=false
    private var finished=false
    private var emitted=0
    private var needComma=false
    // Parse JSON envelope literals directly. Android ICU rejects a bare closing
    // brace in regexes that desktop java.util.regex accepts.
    private val fence="```"
    private var fenced=false
    private fun begin():Boolean {
        var pos=0
        fun take(literal:String,ignoreCase:Boolean=false):Boolean{
            while(pos<all.length && all[pos].isWhitespace())pos++
            if(!all.startsWith(literal,pos,ignoreCase))return false
            pos+=literal.length
            return true
        }
        val wrapped=take(fence)
        if(wrapped)take("json",true)
        if(!take("{") || !take("\"segments\"") || !take(":") || !take("["))return false
        fenced=wrapped
        cursor=pos
        return true
    }
    private fun complete():Boolean {
        if(!finished || emitted==0)return false
        val tail=all.substring(cursor).trim()
        if(!tail.startsWith("}"))return false
        return tail.drop(1).trim()==(if(fenced)fence else "")
    }
    fun push(token:String,finish:Boolean=false):List<Line>{
        all.append(token)
        require(all.length<=32768){"Reply too long"}
        val out=mutableListOf<Line>()
        if(!inside){
            if(!begin()){
                require(!finish && all.length<512){"Expected JSON segments"}
                return out
            }
            inside=true
        }
        while(cursor<all.length && !finished){
            val i=cursor++
            val ch=all[i]
            if(start<0){
                when{
                    ch.isWhitespace()->Unit
                    ch==']' && needComma->finished=true
                    ch==',' && needComma->needComma=false
                    ch=='{' && !needComma->start=i
                    else->error("Invalid segment boundary")
                }
            }else if(escape)escape=false
            else if(quoted && ch=='\\')escape=true
            else if(ch=='"')quoted=!quoted
            else if(!quoted && ch=='{')error("Nested segment")
            else if(!quoted && ch=='}'){
                val o=JSONObject(all.substring(start,i+1))
                val ja=(o.opt("ja") as? String).orEmpty().trim()
                val zh=(o.opt("zh") as? String).orEmpty().trim()
                require(ja.length in 1..360 && zh.length in 1..360 && ++emitted<=32){"Missing ja / zh"}
                require(ja!=zh && (ja.none{it in '一'..'龿'} || ja.any{it in 'ぁ'..'ヿ'} || ja.count{it in '一'..'龿'}<=4)){"Expected Japanese in ja"}
                val emotion=when(val tag=o.optString("emotion")){
                    "curious"->"confused"
                    "surprised"->"surprise"
                    "thinking"->"think"
                    "neutral","happy","shy","surprise","sad","confused","think"->tag
                    else->mood(ja+zh)
                }
                out+=split(ja,zh,emotion)
                start=-1
                needComma=true
            }
        }
        if(finish)require(complete()){"Incomplete bilingual reply"}
        return out
    }
    private fun split(ja:String,zh:String,emotion:String):List<Line>{
        val count=minOf(min(ja.length,zh.length),max(1,(max(ja.length,zh.length)+21)/22))
        fun parts(text:String):List<String>{
            var from=0
            return List(count){i->
                val remain=count-i
                var end=from+(text.length-from)/remain
                if(remain>1){
                    val near=(max(from+1,end-4)..min(text.length-remain+1,end+4))
                        .filter{text[it-1] in "。！？、，,！?… "}
                        .minByOrNull{abs(it-end)}
                    end=near?:end
                    if(end<text.length && text[end].isLowSurrogate())end++
                }
                text.substring(from,end).also{from=end}
            }
        }
        return parts(ja).zip(parts(zh)){a,b->Line(a,b,emotion)}
    }
}

fun Line.display()="$speech\n$caption"

class PlaybackCue(private val pcm:ByteArray) {
    var started=false
        private set
    fun tick(head:Int,onStart:()->Unit):Meter {
        if(!started && head>0){started=true;onStart()}
        return Signal.meter(pcm,head)
    }
}
