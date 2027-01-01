package luna

import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class GatewayTest {
    @Test fun liveGateway() {
        assumeTrue(System.getenv("LUNA_GATEWAY")=="1")
        val cfg=mapOf("gateway" to "1","session" to "mobile-"+UUID.randomUUID(),"gw" to "http://127.0.0.1:18080")
        val output=runBlocking {
            withTimeout(60000){Net.chat(cfg,"请用中文简短打个招呼",emptyList(),"你好").toList().joinToString("")}
        }
        println(output)
        assertTrue(output.isNotBlank())
        assertFalse(output.contains("Error",ignoreCase=true))
    }
}
