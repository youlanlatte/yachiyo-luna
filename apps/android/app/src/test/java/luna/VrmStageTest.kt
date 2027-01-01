package luna

import org.junit.Assert.*
import org.junit.Test

class VrmStageTest {
    @Test fun upgradePinsAndCommands(){
        val saved=mapOf("pins" to "S41_Official,B01_Sleeve,sweep,unknown,Sleeve_Pinch")
        assertEquals(listOf("finale","sweep","peace"),saved.pins())
        assertEquals("peace",actionTag("#比耶"))
        assertEquals("sweep",actionTag("#B01_Sleeve"))
        assertEquals("doubleWave",gestureFor("双手挥手",""))
        assertEquals("salute",gestureFor("敬礼して",""))
        assertEquals("peace",gestureFor("peace sign",""))
        assertEquals("",gestureFor("不要鼓掌",""))
        assertTrue(idleBank.values.flatten().all{it.action in actionLabels})
    }
    @Test fun idleRotationAndPrivacy(){
        assertEquals(20,vrmMotions.size)
        assertEquals(11,vrmFaces.size)
        for(part in DayPart.values()){
            val bank=idleBank.getValue(part)
            assertTrue(bank.size>=4)
            assertEquals(bank.size,bank.map{it.ja}.distinct().size)
            for(i in bank.indices){
                val (index,g)=idleLine(mapOf("idle_${part.name}" to i.toString(),"warmth" to "0"),part)
                assertNotEquals(i,index);assertTrue(index in 0..1 || index in 4..9)
                assertTrue(g.zh.isNotBlank() && g.en.isNotBlank() && g.ja.isNotBlank())
            }
        }
        val config=mapOf("ready" to "1","idleLines" to "1")
        fun ok(c:Config)=c.allowTopic(true,false,false,false,false,false,false,false)
        assertTrue(ok(config));assertFalse(ok(config+("dnd" to "1")))
    }
}
