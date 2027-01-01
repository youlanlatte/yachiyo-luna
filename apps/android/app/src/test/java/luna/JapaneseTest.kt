package luna

import java.io.*
import java.util.Random
import java.util.zip.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class JapaneseTest{
    @Test fun androidEnvelopeAtEverySplitPoint(){
        val reply="""{ "segments" : [ {"ja":"そうだね。","zh":"是呀。"} ] }"""
        for(header in listOf("","```","```json","```JSON")){
            val input=if(header.isEmpty())"  $reply\n " else "$header\n$reply\n```  "
            for(i in 0..input.length){
                val parser=Bilingual()
                val out=parser.push(input.take(i))+parser.push(input.drop(i))+parser.push("",true)
                assertEquals("そうだね。",out.single().speech)
                assertEquals("是呀。",out.single().caption)
            }
        }
    }
    @Test fun rejectUnmatchedFencesAndTrailingGarbage(){
        val reply="""{"segments":[{"ja":"おはよう","zh":"早上好"}]}"""
        for(bad in listOf(reply.dropLast(1),reply+"}",reply+"x",reply+"```","```json\n"+reply)){
            assertThrows(IllegalArgumentException::class.java){ Bilingual().push(bad,true) }
        }
    }
    @Test fun fragments(){
        val parser=Bilingual()
        val json="""{"segments":[{"ja":"「おはよう」","zh":"早啊","emotion":"happy"},{"ja":"次は？","zh":"接着呢？","emotion":"curious"}]}"""
        val lines=json.flatMap{parser.push(it.toString())}
        assertEquals(listOf(Line("「おはよう」","早啊","happy"),Line("次は？","接着呢？","confused")),lines)
        assertTrue(parser.push("",true).isEmpty())
    }
    @Test fun noMetadataSpoken(){
        val parser=Bilingual()
        val first=parser.push("""{"segments":[{"ja":"おやすみ。","zh":"晚安\"}","emotion":"shy"}""")
        assertEquals("おやすみ。",first.single().speech)
        assertEquals("晚安\"}",first.single().caption)
        assertThrows(IllegalArgumentException::class.java){parser.push("",true)}
    }
    @Test fun invalid(){
        for(text in listOf("plain","""{"segments":[{"zh":"只说中文"}]}""","""{"other":[{"ja":"wrong"}]}""")){
            assertTrue(runCatching{Bilingual().push(text,true)}.isFailure)
        }
    }
    @Test fun longReply(){
        val a="長い文を分割してね。".repeat(8)
        val b="请分割长句。".repeat(8)
        val lines=Bilingual().push("""{"segments":[{"ja":"$a","zh":"$b"}]}""",true)
        assertTrue(lines.size>2)
        assertEquals(a,lines.joinToString(""){it.speech})
        assertEquals(b,lines.joinToString(""){it.caption})
    }
    @Test fun cursor(){
        var count=0
        val cue=PlaybackCue(ByteArray(24000))
        cue.tick(0){count++}
        assertEquals(0,count)
        for(t in 1..10000 step 100)assertEquals(0f,cue.tick(t){count++}.lip)
        assertEquals(1,count)
    }
    @Test fun rejectTranslatedFieldAsSpeech(){
        assertThrows(IllegalArgumentException::class.java){
            Bilingual().push("""{"segments":[{"ja":"很高兴","zh":"很高兴"}]}""",true)
        }
    }
}
