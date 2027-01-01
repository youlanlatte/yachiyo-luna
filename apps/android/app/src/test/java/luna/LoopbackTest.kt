package luna

import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

// Run explicitly with a self-hosted LLM and the authenticated voice service on loopback.
class LoopbackTest {
    @Test fun recognitionToSpeech() {
        assumeTrue(System.getenv("LUNA_INTEGRATION")=="1")
        val cfg=mapOf("voice" to "http://127.0.0.1:18765","token" to System.getenv("LUNA_TOKEN"),
            "base" to "http://127.0.0.1:18081/v1","key" to System.getenv("LUNA_TOKEN"),
            "model" to "local","profile" to System.getenv("LUNA_PROFILE"))
        runBlocking {
            val data=File(requireNotNull(System.getenv("LUNA_INPUT"))).readBytes()
            val input=JSONObject(String(Net.voice(cfg,"/asr?lang=auto&engine=sensevoice",data))).getString("text")
            assertTrue(input.isNotBlank())
            val prompt=File("src/main/assets/persona.txt").readText()+"\n只用一句不超过二十字的日语口语回答，不要解释。"
            val split=Sentences(false)
            var tokens=0
            val result=StringBuilder()
            val lines=mutableListOf<Line>()
            Net.chat(cfg,prompt,emptyList(),input).collect{token->
                result.append(token)
                tokens++
                lines.addAll(split.push(token))
            }
            lines.addAll(split.push("",true))
            assertTrue(tokens>1 && lines.isNotEmpty())
            val speech=lines.first().speech
            assertNotEquals(input,speech)
            val model=File(requireNotNull(System.getenv("LUNA_HAYA_DIR")))
            val pcm=HayaEngine(model).use{it.speakLine(speech){false}}
            val peak=(0..pcm.size/2 step 480).maxOf{Signal.meter(pcm,it).lip}
            assertTrue(peak>0)
            val file=File(requireNotNull(System.getenv("LUNA_OUTPUT")))
            file.writeBytes(pcm)
            val frames=org.json.JSONArray()
            for(i in 0..pcm.size/2 step 480){
                val m=Signal.meter(pcm,i)
                frames.put(obj("mode" to "speak","mood" to mood(speech),"quality" to 1,"lip" to m.lip,"bins" to m.bins))
            }
            file.resolveSibling("frames.json").writeText(frames.toString())
            file.resolveSibling("measure.json").writeText(obj("asr" to input,"chunks" to tokens,
                "reply" to result.toString(),"spoken" to speech,"peak" to peak,
                "seconds" to pcm.size/48000.0).toString(2))
        }
    }
}
