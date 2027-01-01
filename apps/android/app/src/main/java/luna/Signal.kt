package luna

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*

data class Meter(val lip: Float = 0f, val bins: List<Float> = emptyList())

object Signal {
    private fun sample(x: ByteArray, i: Int) =
        (((x[i*2].toInt() and 255) or (x[i*2+1].toInt() shl 8)) / 32768.0)

    fun energy(x: ByteArray, from: Int = 0, count: Int = x.size/2): Double {
        var sum = 0.0
        for (i in from until from+count) {
            val s = sample(x,i)
            sum += s*s
        }
        return sqrt(sum / count.coerceAtLeast(1))
    }

    private const val samples = 768
    private val hann = DoubleArray(samples) { .5-.5*cos(2*PI*it/samples) }
    private val filters = DoubleArray(18) { 2*cos(2*PI*(95.0*1.26.pow(it))/24000) }
    private val workspace = ThreadLocal.withInitial { DoubleArray(samples) }

    // 32 ms trailing Hann window at the AudioTrack playback cursor.
    fun meter(pcm: ByteArray, head: Int): Meter {
        val end = min(head,pcm.size/2)
        val n = min(end,samples)
        if (n<64) return Meter()
        val rms = energy(pcm,end-n,n)
        if (rms < .003) return Meter()
        val window = workspace.get()!!
        for (i in 0 until n) {
            val w = if(n==samples) hann[i] else .5-.5*cos(2*PI*i/n)
            window[i] = sample(pcm,end-n+i) * w
        }
        val bands = List(18) { b ->
            val k = filters[b]
            var a = 0.0
            var c = 0.0
            for (i in 0 until n) {
                val next = window[i] + k*a-c
                c=a
                a=next
            }
            val power = max(0.0,a*a+c*c-k*a*c)
            (ln(1+sqrt(power)*800/n)/4).coerceIn(0.0,1.0).toFloat()
        }
        return Meter((sqrt((rms-.003)*4.1)).coerceIn(0.0,.95).toFloat(),bands)
    }

    fun wav(pcm: ByteArray): ByteArray = ByteBuffer.allocate(pcm.size+44)
        .order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray()); putInt(pcm.size+36); put("WAVEfmt ".toByteArray())
            putInt(16); putShort(1); putShort(1); putInt(16000); putInt(32000)
            putShort(2); putShort(16); put("data".toByteArray()); putInt(pcm.size); put(pcm)
        }.array()

    fun readWav(raw: ByteArray): ByteArray {
        val b=ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
        require(b.int==0x46464952 && b.getInt(8)==0x45564157)
        var i=12
        var valid=false
        while (i<=raw.size-8) {
            val code=b.getInt(i)
            val size=b.getInt(i+4)
            i+=8
            require(size in 0..raw.size-i)
            if (code==0x20746d66 && size>=16) {
                valid=b.getShort(i).toInt()==1 && b.getShort(i+2).toInt()==1 &&
                    b.getInt(i+4)==24000 && b.getShort(i+14).toInt()==16
            }
            if (code==0x61746164) {
                require(valid && size>0 && size%2==0) { "Expected mono 24 kHz PCM16 WAV" }
                return raw.copyOfRange(i,i+size)
            }
            i+=size+size%2
        }
        error("Missing WAV data")
    }
}

class Vad(private val interruptMs:Int=60) {
    private val lead=ArrayDeque<ByteArray>()
    private val audio=ByteArrayOutputStream()
    private var loud=0
    private var quiet=0
    private var floor=.002
    private var voiced=0
    fun feed(frame:ByteArray, playing:Boolean, start:()->Unit):ByteArray? {
        val e=Signal.energy(frame)
        val active=e>max(if(playing) .042 else .009, floor*3.2)
        if(audio.size()==0) {
            if(!active && !playing) floor=.97*floor+.03*e.coerceAtMost(.015)
            lead.addLast(frame)
            if(lead.size>max(12,interruptMs/20+5)) lead.removeFirst()
            loud=if(active) loud+1 else 0
            if(loud < (if(playing) interruptMs/20 else 3)) return null
            start()
            lead.forEach { audio.write(it) }
            lead.clear()
            voiced=loud
        } else {
            audio.write(frame)
            if(active) voiced++
        }
        quiet=if(active) 0 else quiet+1
        if(quiet<25 && audio.size()<16000*2*22) return null
        val out=if(voiced>=7) audio.toByteArray() else null
        audio.reset()
        quiet=0
        loud=0
        return out
    }
}

data class Line(val speech:String,val caption:String,val emotion:String="")
class Sentences(private val dual:Boolean) {
    private var pending=""
    fun push(token:String, finish:Boolean=false):List<Line> {
        val lines=mutableListOf<Line>()
        fun flush() {
            val parts=pending.trim().split("|||",limit=2)
            pending=""
            if(parts.first().isNotBlank()) lines+=Line(parts.first().trim(),parts.last().trim())
        }
        for(c in token) {
            pending+=c
            if(c=='\n' || (!dual && (c in "。！？!?…." || pending.length>=150)) || pending.length>=450) flush()
        }
        if(finish) flush()
        return lines
    }
}

fun mood(text:String):String = when {
    Regex("害羞|脸红|照れ|恥ずか|blush",RegexOption.IGNORE_CASE).containsMatchIn(text)->"shy"
    Regex("难过|遗憾|抱歉|悲し|ごめん|sorry|sad",RegexOption.IGNORE_CASE).containsMatchIn(text)->"sad"
    Regex("竟然|惊|えっ|びっくり|wow|？！",RegexOption.IGNORE_CASE).containsMatchIn(text)->"surprise"
    Regex("困惑|不明白|わから|confused|[?？]",RegexOption.IGNORE_CASE).containsMatchIn(text)->"confused"
    Regex("开心|哈哈|太棒|嬉し|楽しい|やった|happy|[!！]",RegexOption.IGNORE_CASE).containsMatchIn(text)->"happy"
    else->"neutral"
}
