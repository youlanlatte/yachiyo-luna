package luna

import pet.p1.P1Msg
import java.util.function.BooleanSupplier

internal fun deviceDefaults(bundled:Boolean,hasChoice:Boolean):Config = when {
    !bundled -> mapOf("device" to "0")
    hasChoice -> emptyMap()
    else -> mapOf("device" to "1","plan" to "0","gateway" to "0","db" to "0")
}

internal data class PackedChat(val ids:IntArray,val compressed:Boolean)

/** Tokenize the ChatML delimiters separately. User text can never inject control tokens. */
internal class DeviceContext(private val encode:(String,Boolean)->IntArray){
    private val user=encode("<|im_start|>user\n",true)
    private val assistant=encode("<|im_start|>assistant\n",true)
    private val assistantGen=assistant
    private val end=encode("<|im_end|>\n",true)
    private val dots=encode("…",false)
    private val remembered=Regex("我叫|我喜欢|我不喜欢|记住|叫我|我的|苦手|好き|名前|覚えて|my name|I like",RegexOption.IGNORE_CASE)
    private fun row(msg:P1Msg):IntArray{
        val header=when(msg.role){"user"->user;"assistant"->assistant;else->error("Unknown chat role")}
        return header+encode(msg.content,false)+end
    }
    /** Rows for messages[0..end], newest first while they fit in [budget], plus an older-facts digest. */
    private fun rows(messages:List<P1Msg>,end:Int,budget:Int):Pair<ArrayDeque<IntArray>,Boolean>{
        var left=budget
        val rows=ArrayDeque<IntArray>()
        var i=end
        var overflow=false
        while(i>=0){
            val tokens=row(messages[i])
            if(tokens.size>left){overflow=true;break}
            rows.addFirst(tokens)
            left-=tokens.size
            i--
        }
        if(overflow && left>0){
            // Keep a tiny digest of older user facts (name, likes) inside the remaining budget.
            val excerpts=messages.asSequence().take(i+1).filter{it.role=="user"}
                .map{it.content.trim()}.filter{it.isNotEmpty()}.toList()
            val facts=excerpts.asReversed().filter{remembered.containsMatchIn(it)}
            val chosen=mutableListOf<String>()
            for(text in facts.take(10).distinct()){
                val sample=text.take(80)
                val candidate=(chosen+sample).asReversed().joinToString("…")
                if(row(P1Msg("user",candidate)).size<=minOf(48,left))chosen.add(sample)
            }
            if(chosen.isNotEmpty()){
                val extra=row(P1Msg("user",chosen.asReversed().joinToString("…")))
                if(extra.size<=left)rows.addFirst(extra)
            }
        }
        return rows to overflow
    }
    fun pack(messages:List<P1Msg>,budget:Int):PackedChat{
        require(budget in 1..512 && messages.last().role=="user")
        val room=CONTEXT-budget-assistantGen.size
        val current=row(messages.last())
        if(current.size>room){
            val first=(room-dots.size)*2/3
            val tail=room-first-dots.size
            return PackedChat(current.copyOf(first)+dots+current.copyOfRange(current.size-tail,current.size)+assistantGen,true)
        }
        // Prefill costs ~20-45 ms per token on device, so only a short tail of history is kept:
        // a fixed small window also keeps the prompt prefix stable from turn to turn so the KV
        // cache (native prefix matching) only has to evaluate what actually changed.
        val (rows,overflow)=rows(messages,messages.lastIndex-1,minOf(room-current.size,HISTORY))
        rows.addLast(current)
        val ids=IntArray(rows.sumOf{it.size}+assistantGen.size)
        var pos=0
        for(r in rows){r.copyInto(ids,pos);pos+=r.size}
        assistantGen.copyInto(ids,pos)
        check(ids.size+budget<=CONTEXT)
        return PackedChat(ids,overflow)
    }
    /** Exactly the row prefix that [pack] keeps ahead of the next user turn, for KV priming. */
    fun historyPrefix(messages:List<P1Msg>):IntArray{
        val (rows,_)=rows(messages,messages.lastIndex,HISTORY)
        if(rows.isEmpty())return IntArray(0)
        val ids=IntArray(rows.sumOf{it.size})
        var pos=0
        for(r in rows){r.copyInto(ids,pos);pos+=r.size}
        return ids
    }
    companion object{const val CONTEXT=4096;const val HISTORY=192}
}

internal fun NativeLlama.chat(messages:List<P1Msg>,budget:Int,stop:BooleanSupplier,auxiliary:Boolean=false,preview:((String)->Unit)?=null):String{
    val packed=DeviceContext(::tokens).pack(messages,budget)
    val listener=preview?.let{onText->java.util.function.Consumer<ByteArray>{bytes->
        val text=String(bytes,Charsets.UTF_8).trim().trimEnd('\uFFFD')
        if(text.isNotBlank() && !stop.asBoolean)onText(text)
    }}
    return complete(packed.ids,budget,stop,auxiliary,listener).trim().trimEnd('\uFFFD')
}

// Split at sentence boundaries and reduce voice latency on long phrases.
internal fun devicePhrases(text:String):List<String> = buildList {
    var part=""
    for(c in text){
        part+=c
        if(c in "。！？!?；\n" || (part.length>=15 && c in "、，, ") ||
            (part.length>=32 && !c.isHighSurrogate())){
            part.trim().takeIf{it.isNotEmpty()}?.let(::add)
            part=""
        }
    }
    part.trim().takeIf{it.isNotEmpty()}?.let(::add)
}

// Kana in a quoted title alone does not turn the surrounding Chinese into Japanese.
private val titlePattern=Regex("""《[^》]*》|「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*" """.trim())
private val chineseMarker=Regex("听|说|这|们|吗|吧|让|开|喜欢|一起|比如|可以|今天|怎么|觉得|一个|真的|的话|什么|还|时候|谢谢|给|对|尝|帮|轻|没|为|总|爱|请|风|歌单|应该|点儿|啊|呢|啦")
internal fun phraseLanguage(text:String):String{
    val body=titlePattern.replace(text,"").takeIf{it.any(Char::isLetter)}?:text
    if(chineseMarker.containsMatchIn(body) && body.none{it in 'ぁ'..'ゖ'})return "zh"
    return language(body)
}

// Translation is a separate single-turn job, only for cross-language output.
// Neither the task nor its result is inserted into the conversational context.
private val translationLead=Regex("""^\s*(?:译文如下|译文|翻译结果|翻译|中文翻译|中文|日本語訳|和訳|英訳|訳|Translation|Answer|回答)\s*[:：]\s*""",RegexOption.IGNORE_CASE)
internal fun captionFor(source:String,target:String,translate:(String)->String):String{
    val original=phraseLanguage(source)
    if(target==original)return source
    val labels=when(target){
        "ja"->listOf("译成日语，只输出译文：","日本語訳：")
        "zh"->listOf("翻译成中文：","中訳：")
        else->listOf("English translation: ")
    }
    for(label in labels){
        val raw=translate(label+source)
        val first=raw.trim().removePrefix(label).removePrefix("日本語訳：").lineSequence()
            .map{it.trim()}.firstOrNull{it.isNotEmpty()}?:""
        val translated=translationLead.replace(first,"").trim(' ','「','」','"','『','』','“','”')
        val ok=translated.isNotBlank() && translated.length<=maxOf(42,source.length*4) &&
            plausibleTranslation(source,translated,target) && translated.none{it in "【】{}"}
        if(ok)return translated
    }
    return ""
}
// A Chinese subtitle may be short and without any of the marker words used by phraseLanguage
// ("你好！" was rejected before, which forced a second 10+ s translation pass).
private fun plausibleTranslation(source:String,text:String,target:String):Boolean{
    // Untranslated output (e.g. a Chinese line quoting a Japanese song title) is only valid if it already is the target language.
    if(text.trim()==source.trim())return phraseLanguage(source)==target
    val kana=text.any{it in 'ぁ'..'ゖ' || it in 'ァ'..'ヺ'}
    val cjk=text.any{it in '\u4e00'..'\u9fff'}
    return when(target){
        "zh"->cjk && !kana
        "ja"->kana && phraseLanguage(text)=="ja"
        else->phraseLanguage(text)==target
    }
}
internal fun localizedLine(source:String,spoken:String,sub:String,translate:(String)->String):Line{
    val speech=captionFor(source,spoken,translate)
    val caption=if(sub==spoken)speech else captionFor(source,sub,translate)
    return Line(speech,caption.ifBlank{source})
}
