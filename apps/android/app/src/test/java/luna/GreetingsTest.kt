package luna

import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.time.ZonedDateTime
import java.util.zip.ZipFile
import java.util.zip.ZipInputStream
import kotlin.random.Random

class GreetingsTest {
    @Test fun localTimeOnBothChatAndAutomaticRequests(){
        val seconds=ZonedDateTime.parse("2026-12-20T00:03:20+08:00")
        for(automatic in listOf(true,false)){
            val cfg=mapOf("bilingual" to "1")
            val prompt=promptFor(cfg,"persona",false,automatic,"ja","zh",seconds)
            assertTrue("2026-12-20" in prompt && "00:03" in prompt && "深夜" in prompt)
            assertTrue(JAPANESE_PROMPT in prompt)
            val other=promptFor(cfg,"persona",false,automatic,"ja","zh",seconds.withZoneSameInstant(java.time.ZoneOffset.UTC))
            assertTrue("2026-12-19" in other && "16:03" in other && "下午" in other)
        }
    }

    @Test fun boundaries(){
        val slots=List(24){DayPart.at(it).label}
        assertEquals(List(5){"深夜"}+List(6){"早上"}+List(3){"中午"}+List(4){"下午"}+List(5){"晚上"}+"深夜",slots)
    }

    @Test fun eventSettingsAndRapidTaps(){
        val gate=GreetingGate()
        val config=mapOf("greet" to "1","tapGreet" to "1")
        val launch=GreetingEvent.LAUNCH
        val tap=GreetingEvent.TAP
        for(event in listOf(launch,tap)){
            assertFalse(gate.accept(event,config,0,false,false))
            assertFalse(gate.accept(event,config,0,true,true))
            assertFalse(gate.accept(event,config+("dnd" to "1"),0,true,false))
            assertFalse(gate.accept(event,emptyMap(),0,true,false))
        }
        assertTrue(gate.accept(launch,config,0,true,false))
        assertTrue(gate.accept(tap,config,500,true,false))
        assertFalse(gate.accept(tap,config,4499,true,false))
        assertTrue(gate.accept(tap,config,4500,true,false))
    }

    @Test fun pickerAvoidsRepeatsAcrossLaunchesAndMatchesSubtitles(){
        val all=mutableSetOf<Greeting>()
        for(part in DayPart.values())for(event in GreetingEvent.values())for(warmth in 0..2){
            var cfg=mapOf("warmth" to warmth.toString())
            var previous=-1
            repeat(80){n->
                val (index,s)=GreetingPicker(Random(n)).pick(cfg,event,part)
                assertNotEquals(previous,index)
                previous=index
                cfg=cfg+("greeting_${part.name}" to index.toString())
                if(warmth==0)assertFalse("夜猫子" in s.zh)
                assertEquals(s.ja,s.line(true,"en","en").speech)
                assertEquals(s.zh,s.line(true,"en","en").caption)
                assertEquals(s.en,s.line(false,"zh","en").caption)
                assertEquals(s.zh,s.line(false,"zh","en").speech)
                assertTrue(s.ja.any{it in 'ぁ'..'ヿ'} && s.zh.isNotBlank() && s.en.isNotBlank())
                all.add(s)
            }
        }
        assertEquals(42,all.size)
        assertTrue(all.any{"夜猫子" in it.zh})
    }

    @Test fun oneLaunchAfterStageAndVoiceReady(){
        val gate=GreetingGate()
        assertFalse(gate.consumeLaunch(1,false,true,false))
        assertFalse(gate.consumeLaunch(1,true,true,true))
        assertTrue(gate.consumeLaunch(1,true,true,false))
        assertFalse(gate.consumeLaunch(1,true,true,false))
        assertFalse(gate.consumeLaunch(2,true,false,false))
        assertFalse(gate.consumeLaunch(2,true,true,false))
        gate.tapHandled(3)
        assertFalse(gate.consumeLaunch(3,true,true,false))
        assertTrue(gate.consumeLaunch(4,true,true,false))
    }

    @Test fun compactPromptOnlyForLocalSchema(){
        val cfg=mapOf("model" to "local","schema" to "1","bilingual" to "1")
        val main=File("src/main/assets/persona.txt").readText()
        assertTrue(SHORT_PERSONA in promptFor(cfg,main,false,false,"ja","zh"))
        assertTrue("custom" in promptFor(cfg+("persona" to "custom"),main,false,false,"ja","zh"))
        assertTrue("pattern" in cfg.replySchema())
        assertEquals(JAPANESE_SCHEMA,(cfg+("plan" to "1")).replySchema())
        assertEquals(JAPANESE_SCHEMA,(cfg+("model" to "cloud")).replySchema())
    }

}
