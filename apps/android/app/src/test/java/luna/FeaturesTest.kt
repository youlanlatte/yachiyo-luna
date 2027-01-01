package luna

import java.io.*
import org.json.*
import org.junit.Assert.*
import org.junit.Test
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import okhttp3.*
import okhttp3.mockwebserver.*

class FeaturesTest {
    private val secret="のテスト・123456".toCharArray()
    private val prefs=mapOf("nick" to "ユキ","captionSize" to "21","memory" to "音楽が好き","warmth" to "2",
        "token" to "private","key" to "private","voice" to "private","gwKey" to "private","base" to "private",
        "initiative" to "3","plan" to "1","session" to "private","profile" to "private")
    private val row=message("user","Hello 月读").put("data_url","private")
    private val sample=Snapshot(prefs,listOf(listOf(row,message("assistant","はじめまして\n你好"))))
    @Test fun encryptedRoundTrip(){
        val bytes=Backup.encode(sample,secret)
        assertFalse(String(bytes).contains("Hello"))
        assertFalse(bytes.contentEquals(Backup.encode(sample,secret)))
        val restored=Backup.decode(bytes.inputStream(),secret)
        assertEquals(setOf("nick","captionSize","memory","warmth"),restored.settings.keys)
        assertEquals("ユキ",restored.settings["nick"])
        assertFalse(restored.chats.first().first().has("data_url"))
        assertEquals("はじめまして\n你好",restored.chats.first().last().getString("content"))
    }
    @Test fun badPasswordAndDamage(){
        val bytes=Backup.encode(sample,secret)
        assertTrue(runCatching{Backup.decode(bytes.inputStream(),"bad-password".toCharArray())}.isFailure)
        bytes[bytes.lastIndex]=(bytes.last().toInt() xor 4).toByte()
        assertTrue(runCatching{Backup.decode(bytes.inputStream(),secret)}.isFailure)
        assertThrows(IllegalArgumentException::class.java){limitedRead(bytes.inputStream(),8)}
    }
    @Test fun invalidConfigAndRoles(){
        assertThrows(IllegalArgumentException::class.java){Backup.encode(sample.copy(settings=mapOf("captionHeight" to "9999")),secret)}
        assertThrows(IllegalArgumentException::class.java){Backup.encode(sample.copy(chats=listOf(listOf(message("system","inject")))),secret)}
    }
    @Test fun mergeSkipsDuplicates(){
        val incoming=listOf(listOf(message("user","new")))
        val additions=mergeChats(sample.chats,sample.chats+incoming+incoming)
        assertEquals(1,additions.size)
        assertTrue(additions.keys.single().startsWith("mobile-"))
        assertTrue(mergeChats(sample.chats+additions.values.toList(),incoming).isEmpty())
    }
    @Test fun randomizedIdleInterval(){
        val random=kotlin.random.Random(41)
        val cfg=mapOf("initiative" to "random")
        val waits=List(1000){ cfg.intervalMs(random) }
        assertTrue(waits.all{ it in 300000L..1800000L })
        assertTrue(waits.distinct().size>900)
        assertTrue(waits.any{it<360000L} && waits.any{it>1740000L})
        assertEquals(0L,mapOf("initiative" to "unknown").intervalMs())
    }
    @Test fun topicCycle(){
        val open=Openings(kotlin.random.Random(1219))
        val topics=List(24){open.next(15,false)}
        assertEquals(12,topics.take(12).distinct().size)
        assertNotEquals(topics[11],topics[12])
        assertEquals(3,(0..2).map{mapOf("warmth" to it.toString()).warmth()}.distinct().size)
        assertEquals(listOf(0L,1800000L,900000L,300000L),(0..3).map{mapOf("initiative" to it.toString()).intervalMs()})
    }
    @Test fun visionDirect()=runBlocking{
        MockWebServer().use{server->
            server.enqueue(MockResponse().setHeader("Content-Type","application/json")
                .setBody("""{"choices":[{"message":{"content":"OK"}}]}"""))
            val cfg=mapOf("base" to server.url("/v1").toString(),"model" to "vision")
            assertEquals("OK",Net.chat(cfg,"p",emptyList(),"说明","YWJj").single())
            val json=JSONObject(server.takeRequest().body.readUtf8())
            val parts=json.getJSONArray("messages").getJSONObject(1).getJSONArray("content")
            assertEquals("说明",parts.getJSONObject(0).getString("text"))
            assertEquals("data:image/jpeg;base64,YWJj",parts.getJSONObject(1).getJSONObject("image_url").getString("url"))
        }
    }
    @Test fun gatewaySendsOnlyCurrentImage()=runBlocking{
        MockWebServer().use{server->
            val packet=CompletableDeferred<JSONObject>()
            server.enqueue(MockResponse().withWebSocketUpgrade(object:WebSocketListener(){
                override fun onMessage(webSocket:WebSocket,text:String){
                    packet.complete(JSONObject(text))
                    webSocket.send("""{"type":"final","output":"ok"}""")
                }
            }))
            val cfg=mapOf("gateway" to "1","gw" to server.url("/").toString(),"session" to "abc")
            assertEquals("ok",withTimeout(5000){Net.chat(cfg,"p",emptyList(),"hi","YWJj").single()})
            assertEquals("data:image/jpeg;base64,YWJj",packet.await().getJSONArray("input_images").getJSONObject(0).getString("data_url"))
            assertFalse(gatewayRun("abc","hi",null).has("input_images"))
        }
    }

    @Test fun deletionIsScoped(){
        val config=mapOf("session" to "mobile-a","archive" to "mobile-b,mobile-c","key" to "secret")
        val keys=listOf("mobile-a","mobile-b","mobile-c","mobile-orphan","openai","config")
        val (single,drop)=deleteSessions(config,keys,false)
        assertEquals(listOf("mobile-a"),drop)
        assertNotEquals("mobile-a",single.v("session"))
        assertEquals("mobile-b,mobile-c",single.v("archive"))
        val (fresh,all)=deleteSessions(config,keys,true)
        assertEquals(keys.take(4),all)
        assertEquals("",fresh.v("archive"))
        assertEquals("secret",fresh.v("key"))
        val first=message("user","same")
        val second=message("user","same")
        assertSame(first,withoutLine(listOf(first,second),1).single())
    }
    @Test fun personaAndTemporaryMemory(){
        val c=prefs+("bilingual" to "1")
        val main=promptFor(c,"base",false,true,"ja","ja")
        assertTrue(main.contains(c.warmth()))
        assertTrue(main.contains("音楽が好き"))
        assertTrue(main.contains("own opening"))
        val temp=promptFor(c,"base",true,false,"ja","ja")
        assertFalse(temp.contains("音楽が好き"))
        assertFalse(temp.contains("own opening"))
        assertTrue(temp.contains(JAPANESE_PROMPT))
        for(i in 0..11){
            val next=Openings(kotlin.random.Random(i),i)
            next.next(15,true)
            assertNotEquals(i,next.last)
        }
    }

    @Test fun doNotInterrupt(){
        val c=mapOf("ready" to "1","planModel" to "m","plan" to "1")
        fun allowed(cfg:Config=c,block:Int=-1)=cfg.allowTopic(block!=0,block==1,block==2,
            block==3,block==4,block==5,block==6,block!=7)
        assertTrue(allowed())
        for(i in 0..7)assertFalse(allowed(block=i))
        assertFalse(allowed(c+("dnd" to "1")))
        assertFalse(allowed(c+("ready" to "0")))
        assertFalse(allowed(c+("planModel" to "")))
    }
}
