package luna

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.Assume.assumeTrue
import org.junit.rules.TemporaryFolder
import java.io.*
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import java.util.concurrent.CancellationException

class HayaFilesTest {
    @get:Rule val root=TemporaryFolder()
    private val bytes="example".toByteArray()
    private val sha=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){"%02x".format(it)}
    private fun zip(name:String="voice.data",data:ByteArray=bytes):InputStream {
        val b=ByteArrayOutputStream()
        ZipOutputStream(b).use {
            it.putNextEntry(ZipEntry(name))
            it.write(data)
            it.closeEntry()
        }
        return b.toByteArray().inputStream()
    }
    @Test fun cancelRetryReuseAndRepair() {
        val storage=HayaFiles(root.root,"$sha 7 voice.data")
        assertThrows(CancellationException::class.java){storage.prepare({zip()}){throw CancellationException()}}
        assertFalse(storage.ready())
        assertTrue(root.root.listFiles()!!.isEmpty())
        storage.prepare({zip()}){}
        storage.prepare({error("must not extract again")}){}
        assertTrue(storage.ready())
        val f=File(storage.dir,"voice.data")
        f.writeText("x")
        assertFalse(storage.ready())
        storage.prepare({zip()}){}
        assertArrayEquals(bytes,f.readBytes())
    }
    @Test fun tamperedOrUnlistedFilesAreRejected(){
        val files=HayaFiles(root.root,"$sha 7 voice.data")
        for(stream in listOf(zip("../voice.data"),zip(data=ByteArray(7)),zip(data=ByteArray(8)))) {
            assertThrows(IllegalArgumentException::class.java){files.prepare({stream}){}}
            assertFalse(files.ready())
            assertTrue(root.root.listFiles()!!.isEmpty())
        }
    }
    @Test fun privatePackIsCompleteAndReusable(){
        val path=System.getenv("LUNA_HAYA_DIR")
        assumeTrue(path!=null)
        val file=File(File(requireNotNull(path)).parentFile,"haya-ja.zip")
        val files=HayaFiles(root.root,File(file.parentFile,"haya.sha256").readText())
        var progress=0
        files.prepare({file.inputStream()}) { require(it>=progress);progress=it }
        assertEquals(100,progress)
        assertTrue(files.ready())
        files.prepare({error("unnecessary second copy")}){}
        assertEquals(520437760L,File(files.dir,"bert_q8.data").length())
    }
}
