package luna

import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import pet.p1.*
import java.io.File
import java.util.function.BooleanSupplier
import java.util.concurrent.CancellationException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*

class DeviceTest {
    private val utf=DeviceContext({s,_->s.map{it.code}.toIntArray()})
    private fun IntArray.text()=map{it.toChar()}.joinToString("")
    @Test fun firstUseAndUpgrade(){
        assertTrue(deviceDefaults(true,false).on("device"))
        assertFalse(deviceDefaults(true,false).on("plan"))
        assertTrue(deviceDefaults(true,true).isEmpty())
        assertFalse(deviceDefaults(false,true).on("device"))
        assertTrue(deviceDefaults(true,false).hasChatRoute(false))
    }
    @Test fun noSystemOrHiddenPersona(){
        val raw=utf.pack(listOf(P1Msg("user","hi")),96)
        assertEquals("<|im_start|>user\nhi<|im_end|>\n<|im_start|>assistant\n",raw.ids.text())
        assertFalse(raw.compressed)
        assertThrows(IllegalStateException::class.java){
            utf.pack(listOf(P1Msg("system","avoid"),P1Msg("user","hi")),96)
        }
    }
    @Test fun compressionAndExtremeSingleMessage(){
        val history=listOf(P1Msg("user","我喜欢海边"))+List(150){
            P1Msg(if(it%2==0)"assistant" else "user","消息"+it+"。".repeat(120))
        }
        val p=utf.pack(history,96)
        assertTrue(p.compressed && p.ids.size<=4000)
        assertTrue("我喜欢海边" in p.ids.text() && "消息149" in p.ids.text())
        assertFalse("消息60。" in p.ids.text())
        val single=utf.pack(listOf(P1Msg("user","START"+"A".repeat(15000)+"END")),96)
        assertEquals(4000,single.ids.size)
        assertTrue("START" in single.ids.text() && "END" in single.ids.text())
    }
    private fun layer(f:(List<P1Msg>,Int)->String)=P1SystemLayer(
        File("src/main/assets/fact_blocks.jsonl").readText(),
        File("src/main/assets/alias_flat.json").readText(),chat=f)
    @Test fun p1Routes(){
        val p=layer{_,_->error("unexpected inference")}
        val irop=p.answer(emptyList(),"你认识 irop 吗")
        assertTrue("彩叶" in irop.reply)
        assertTrue(irop.bilingual.size==1 && "彩葉" in irop.bilingual[0].ja && irop.bilingual[0].zh==irop.reply)
        val who=p.answer(emptyList(),"你是谁")
        assertEquals(listOf("identity_template"),who.actions)
        assertTrue(who.bilingual.size==1 && "月見ヤチヨ" in who.bilingual[0].ja && who.bilingual[0].zh==who.reply)
        val unknown=p.answer(emptyList(),"你认识阿萨图比吗")
        assertEquals(listOf("unknown_entity_template"),unknown.actions)
        assertTrue(unknown.bilingual.size==1 && "阿萨图比" in unknown.bilingual[0].ja && unknown.bilingual[0].zh==unknown.reply)
        val q=layer{msgs,_->assertTrue("资料" in msgs.last().content);"帝明"}
        assertTrue("帝明" in q.answer(emptyList(),"黑玛瑙的队长是谁").reply)
    }
    @Test fun onlySpeakValidJapanese(){
        assertEquals("大丈夫だよ。",localizedLine("没事的。","ja","zh"){"大丈夫だよ。"}.speech)
        assertEquals("",localizedLine("没事的。","ja","zh"){"没事的。"}.speech)
        assertEquals("星が出たよ。",localizedLine("星が出たよ。","ja","ja"){error("unexpected")}.speech)
        assertEquals("長い".repeat(90),devicePhrases("長い".repeat(90)).joinToString(""))
    }
    @Test fun songTitlesDoNotChangeUtteranceLanguage(){
        val zh="听一首温柔的歌吧，比如《ワールドイズマイン》。"
        assertEquals("zh",phraseLanguage(zh))
        assertEquals("ja",phraseLanguage("「月亮」もいい曲だよ。"))
        assertEquals("",localizedLine(zh,"ja","zh"){zh}.speech)
        assertEquals("一曲聴こう。",localizedLine(zh,"ja","zh"){"一曲聴こう。"}.speech)
    }
    @Test fun steadyHighNote(){
        val x=FloatArray(44100*4){(1.45*sin(2*PI*980*it/44100)+.4*sin(2*PI*6000*it/44100)).toFloat()}
        val pcm=HayaPcm.convert(x)
        assertEquals(24000*4*2,pcm.size)
        val samples=ShortArray(pcm.size/2)
        ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples)
        assertEquals(0,samples.first().toInt())
        assertEquals(0,samples.last().toInt())
        assertTrue(samples.maxOf{abs(it.toInt())}<=29190)
        for(start in 480 until samples.size-480 step 480){
            val power=(start until start+480).sumOf{(samples[it]/32768.0).pow(2.0)}
            assertTrue(power/480>.09)
        }
    }
    @Test fun realGguf(){
        val library=System.getenv("LUNA_NATIVE")
        val path=System.getenv("LUNA_MODEL")
        assumeTrue(library!=null && path!=null)
        System.setProperty("luna.native",library!!)
        NativeLlama(path!!).use{m->
            val template=DeviceContext(m::tokens)
            val prompt=P1Msg("user","今天下雨了，有什么好玩的？")
            val short=template.pack(listOf(prompt),96)
            assertArrayEquals(m.tokens("<|im_start|>user\n"+prompt.content+"<|im_end|>\n<|im_start|>assistant\n",true),short.ids)
            assertFalse(m.tokens("<|im_start|>",false).contentEquals(m.tokens("<|im_start|>",true)))
            val huge=template.pack(List(160){P1Msg(if(it%2==0)"user" else "assistant","今天一起去看流星吧。".repeat(15))}+prompt,96)
            println("compressed="+huge.compressed+" count="+huge.ids.size)
            assertTrue(huge.compressed && huge.ids.size<=4000)
            assertThrows(CancellationException::class.java){m.complete(huge.ids,96){true}}
            val p=layer{msgs,n->m.chat(msgs,n,BooleanSupplier{false})}
            val reply=p.answer(emptyList(),prompt.content,96).reply
            println("P1 reply="+reply)
            assertTrue(reply.isNotBlank())
            val phrase=devicePhrases(reply).first()
            val line=localizedLine(phrase,"ja","zh"){m.chat(listOf(P1Msg("user",it)),96,BooleanSupplier{false},auxiliary=true)}
            println("bilingual="+line)
            assertTrue(line.speech.isNotBlank() && line.caption.isNotBlank())
            val jp=p.answer(emptyList(),"今日は何してた？",96).reply
            println("Japanese="+jp)
            assertEquals("ja",language(jp))
            val same=p.answer(emptyList(),prompt.content,96).reply
            assertEquals(reply,same)
            val follow=p.answer(listOf(prompt,P1Msg("assistant",reply)),"もっと教えて",80).reply
            assertTrue(follow.isNotBlank())
            println("follow-up="+follow)
            val longOutput=m.complete(huge.ids,16){false}
            assertTrue(longOutput.isNotBlank())
            println("long completion="+longOutput)
        }
    }
}
