package luna

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class SetupTest {
    private val custom=mapOf("device" to "1","tier" to "high")
    @Test fun setupOrderAndResume(){
        assertEquals(listOf(0,2,6,1,7,3,4,5),setupPages)
        assertEquals(0,emptyMap<String,String>().setupStart())
        assertEquals(0,mapOf("ready" to "1","device" to "1").setupStart())
        for(i in 0..7) assertEquals(i,(custom+("setupPage" to i.toString())).setupStart())
        assertEquals(7,(custom+("setupPage" to "25")).setupStart())
        assertEquals(-1,(custom+("setup091" to "1")).setupStart())
    }
    @Test fun performanceGatesWarmupAcrossResumeAndWizard(){
        val ready=custom+("setup091" to "1")
        assertFalse(custom.canWarm(true,false))
        assertFalse(ready.canWarm(true,true))
        assertFalse(ready.canWarm(false,false))
        assertFalse((ready+("tier" to "low")).canWarm(true,false))
        assertFalse((ready+("device" to "0")).canWarm(true,false))
        assertTrue(ready.canWarm(true,false))
        assertEquals(listOf("plan","api","gateway","doubao"),(custom+("tier" to "low")).agents(true))
        assertEquals("device",custom.agents(true).first())
        assertEquals(4,custom.agents(false).size)
    }
    @Test fun allActionTagsResolvableAndLocal(){
        assertEquals(52,actionLabels.size)
        actionLabels.forEach{(id,label)->
            assertEquals(id,actionTag("#"+id))
            assertEquals(id,actionTag("＃"+label))
        }
        assertNull(actionTag("#unknown"))
        assertNull(actionTag("想听你说 #wave"))
        val saved=mapOf("pins" to "wave,invalid,tilt,wave")
        assertEquals(listOf("wave","tilt"),saved.pins())
        assertEquals("tilt",saved.pin("wave"))
        assertEquals("wave,tilt,doze",saved.pin("doze"))
    }
    @Test fun interruptionNeedsConsecutiveVoiceDuringPlayback(){
        val frame=ByteArray(640){if(it%2==1)36 else 0}
        for(ms in listOf(60,140,240,400)){
            var starts=0
            val vad=Vad(ms)
            repeat(ms/20-1){vad.feed(frame,true){starts++}}
            vad.feed(ByteArray(640),true){starts++}
            repeat(ms/20-1){vad.feed(frame,true){starts++}}
            assertEquals(0,starts)
            vad.feed(frame,true){starts++}
            assertEquals(1,starts)
            repeat(5){vad.feed(frame,true){starts++}}
            var result:ByteArray?=null
            repeat(25){result=vad.feed(ByteArray(640),true){starts++}}
            assertTrue(result!!.size>=(ms/20+5+25)*640)
        }
        var starts=0
        val vad=Vad(400)
        repeat(3){vad.feed(frame,false){starts++}}
        assertEquals(1,starts)
    }
    @Test fun idleCoverageAndNoRepeats(){
        val all=idleBank.values.flatten()
        assertEquals(120,all.size)
        assertEquals(100,idleExtras.values.sumOf{it.size})
        assertEquals(120,all.map{idlePath(it.ja)}.distinct().size)
        assertEquals(120,all.map{it.zh}.distinct().size)
        assertTrue(all.all{it.action in actionLabels && it.en.isNotEmpty()})
        for(part in DayPart.values())for(tone in listOf("0","1","2")){
            var cfg=mapOf("warmth" to tone)
            val expected=if(tone=="0")8 else 24
            repeat(2){
                val seen=mutableSetOf<Int>()
                repeat(expected){
                    val index=idleLine(cfg,part).first
                    assertNotEquals(cfg.v("idle_"+part.name),index.toString())
                    assertTrue(seen.add(index))
                    cfg=cfg.afterIdle(part,index)
                }
            }
        }
    }
    @Test fun namedWelcomeKeepsGestureAndLeavesIdleUnchanged(){
        val g=idleExtras.getValue(DayPart.NOON)[0]
        assertSame(g,g.addressed("  "))
        assertEquals("彩葉、"+g.ja,g.addressed(" 彩葉 ").ja)
        assertEquals(g.action,g.addressed("彩葉").action)
    }
    @Test fun privateVoiceFilesDecodeAndDriveMeter(){
        val path=System.getenv("LUNA_IDLE_DIR")
        org.junit.Assume.assumeTrue(path!=null)
        requireNotNull(path)
        val dir=File(path)
        for(g in idleBank.values.flatten()){
            val pcm=Signal.readWav(File(dir,idlePath(g.ja)).readBytes())
            assertTrue(g.ja,pcm.size>=24000)
            assertTrue(g.ja,(480 until pcm.size/2 step 480).any{Signal.meter(pcm,it).lip>.1f})
        }
    }
}
