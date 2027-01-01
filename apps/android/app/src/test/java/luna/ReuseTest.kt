package luna

import org.junit.Assert.*
import org.junit.Test
import pet.p1.*
import kotlin.math.*

class ReuseTest {
    @Test fun shortWindowsDoNotLeakEarlierPcm(){
        val raw=ByteArray(4096){(it*33).toByte()}
        val target=Signal.meter(raw,89)
        Signal.meter(raw,1700)
        assertEquals(target,Signal.meter(raw,89))
        assertEquals(Meter(),Signal.meter(ByteArray(2048),900))
        for (n in listOf(64,89,767,768,1024)) {
            val w=min(n,768)
            val vals=DoubleArray(w){ i->
                val j=(n-w+i)*2
                (((raw[j].toInt() and 255) or (raw[j+1].toInt() shl 8))/32768.0)*(.5-.5*cos(2*PI*i/w))
            }
            val bins=Signal.meter(raw,n).bins
            repeat(18){ b->
                val k=2*PI*(95.0*1.26.pow(b))/24000
                val x=vals.indices.sumOf{vals[it]*cos(k*it)}
                val y=vals.indices.sumOf{vals[it]*sin(k*it)}
                assertEquals((ln(1+hypot(x,y)*800/w)/4).coerceIn(0.0,1.0),bins[b].toDouble(),1e-5)
            }
        }
    }
    @Test fun tablesDoNotCacheAnswersOrCallbacks(){
        val tables=P1SystemLayer.Tables("","{}")
        for (answer in listOf("こんにちは。","おやすみ。")) {
            val layer=P1SystemLayer(tables,0){_,_->answer}
            assertEquals(answer,layer.answer(emptyList(),"星を見よう",96).reply)
        }
    }
}
