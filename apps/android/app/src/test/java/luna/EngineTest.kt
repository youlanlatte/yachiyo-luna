package luna

import kotlin.math.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.junit.Assert.*
import org.junit.Test
import org.json.JSONObject
import okhttp3.*
import okhttp3.mockwebserver.*
import java.nio.ByteBuffer
import java.nio.ByteOrder

class EngineTest {
    private fun tone(n:Int=2400, hz:Double=440.0):ByteArray{
        val b=ByteBuffer.allocate(n*2).order(ByteOrder.LITTLE_ENDIAN)
        repeat(n){b.putShort((9000*sin(2*PI*hz*it/24000)).toInt().toShort())}
        return b.array()
    }
    @Test fun noRandomLip(){
        assertEquals(0f,Signal.meter(ByteArray(8000),2300).lip)
        assertEquals(0f,Signal.meter(tone(),0).lip)
        assertTrue(Signal.meter(tone(),1700).lip>.5f)
        assertEquals(0f,Signal.meter(tone()+ByteArray(4000),4000).lip)
    }
    @Test fun bandsTrackFrequency(){
        for(i in listOf(4,9,14)){
            val b=Signal.meter(tone(hz=95*1.26.pow(i)),1600).bins
            assertEquals(i,b.indices.maxBy{b[it]})
        }
    }
    @Test fun vadBargeInAndEndpoint(){
        val v=Vad()
        var starts=0
        fun feed(x:ByteArray)=v.feed(x,true){starts++}
        repeat(10){assertNull(feed(ByteArray(640)))}
        repeat(2){assertNull(feed(tone(320)))}
        assertEquals(0,starts)
        repeat(10){assertNull(feed(tone(320)))}
        assertEquals(1,starts)
        repeat(24){assertNull(feed(ByteArray(640)))}
        assertTrue(feed(ByteArray(640))!!.size>12*640)
    }
    @Test fun corruptOrWrongRateIsRejected(){
        val w=Signal.wav(tone())
        assertTrue(runCatching{Signal.readWav(w)}.isFailure)
        ByteBuffer.wrap(w).order(ByteOrder.LITTLE_ENDIAN).putInt(24,24000)
        assertArrayEquals(tone(),Signal.readWav(w))
        assertTrue(runCatching{Signal.readWav(w.dropLast(1).toByteArray())}.isFailure)
    }
    @Test fun dualDoesNotSpeakSubtitles(){
        val p=Sentences(true)
        assertTrue(p.push("またね。||").isEmpty())
        assertEquals(listOf(Line("またね。","再见。")),p.push("|再见。\n"))
        assertEquals(listOf(Line("はい","好")),p.push("はい|||好",true))
    }
    @Test fun streamingSentences(){
        val p=Sentences(false)
        assertEquals(listOf("好！","出发。"),p.push("好！出发。再").map{it.speech})
        assertEquals("再见",p.push("见",true).single().speech)
    }
    @Test fun expressionSelection(){
        assertEquals("sad",mood("ごめん"))
        assertEquals("happy",mood("很开心！"))
        assertEquals("shy",mood("害羞"))
        assertEquals("surprise",mood("えっ？"))
        assertEquals("confused",mood("为什么？"))
    }
    @Test fun httpPolicy(){
        assertTrue(runCatching{Net.request("http://example.org","/","")}.isFailure)
        assertTrue(runCatching{Net.request("http://192.168.0.2:8765","/","")}.isSuccess)
    }
    @Test fun openAiStream()=runBlocking{
        MockWebServer().use { server->
            server.enqueue(MockResponse().setHeader("Content-Type","text/event-stream")
                .setBody("data: {\"choices\":[{\"delta\":{\"content\":\"月\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"读\"}}]}\n\ndata: [DONE]\n\n"))
            val c=mapOf("base" to server.url("/v1").toString(),"key" to "unit","model" to "m")
            assertEquals("月读",Net.chat(c,"p",emptyList(),"问题").toList().joinToString(""))
            val req=server.takeRequest()
            assertEquals("/v1/chat/completions",req.path)
            assertEquals("Bearer unit",req.getHeader("Authorization"))
            assertEquals("问题",JSONObject(req.body.readUtf8()).getJSONArray("messages").getJSONObject(1).getString("content"))
        }
    }
    @Test fun gatewayDeltaAndFinal()=runBlocking {
        MockWebServer().use {server->
            server.enqueue(MockResponse().withWebSocketUpgrade(object:WebSocketListener(){
                override fun onMessage(webSocket:WebSocket,text:String){
                    if(JSONObject(text).getString("permission_level")!="low")webSocket.cancel()
                    webSocket.send("""{"type":"delta","delta":"好"}""")
                    webSocket.send("""{"type":"final","output":"好的"}""")
                }
            }))
            val c=mapOf("gateway" to "1","gw" to server.url("/").toString(),"session" to "abc")
            val result=withTimeout(5000){Net.chat(c,"",emptyList(),"?").toList().joinToString("")}
            assertEquals("好的",result)
            assertEquals("/ws",server.takeRequest().path)
        }
    }
}
