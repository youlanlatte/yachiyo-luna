package luna

import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/** Only accepts this build's complete model, dictionary and voice, including external tensor data. */
internal class HayaFiles(private val root: File, index: String) {
    private val revision = digest(index.toByteArray())
    val dir = File(root,"haya-"+revision.take(16))
    private val pending = File(root,"haya-staging")
    private val required = index.lineSequence().filter { it.isNotBlank() }.associate {
        val (hash,size,name) = it.split(' ')
        require('/' !in name && '\\' !in name && name!=".." && name!=".")
        name to (hash to size.toLong())
    }
    init { require(required.isNotEmpty()) }
    fun ready() = File(dir,".verified").isFile && required.all { (name,entry) ->
        File(dir,name).length()==entry.second
    }
    private fun digest(bytes:ByteArray) = hex(MessageDigest.getInstance("SHA-256").digest(bytes))
    private fun hex(bytes:ByteArray) = bytes.joinToString(""){"%02x".format(java.util.Locale.ROOT,it)}

    // A partial copy never replaces a working install. Check the signed index once on extraction.
    fun prepare(open:()->InputStream, progress:(Int)->Unit) {
        if (ready()) return
        pending.deleteRecursively()
        val total=required.values.sumOf { it.second }
        check(root.usableSpace>total+32L*1024*1024){"HayaKoe · 900 MiB"}
        check(pending.mkdir())
        val todo=required.toMutableMap()
        var written=0L
        val buffer=ByteArray(256*1024)
        try {
            ZipInputStream(open().buffered(262144)).use { zip ->
                while (true) {
                    val entry=zip.nextEntry ?: break
                    val (hash,length)=requireNotNull(todo.remove(entry.name)){"Invalid HayaKoe ZIP"}
                    val md=MessageDigest.getInstance("SHA-256")
                    var count=0L
                    File(pending,entry.name).outputStream().buffered(262144).use { out ->
                        while (true) {
                            val n=zip.read(buffer)
                            if(n<0)break
                            count+=n
                            require(count<=length)
                            md.update(buffer,0,n)
                            out.write(buffer,0,n)
                            written+=n
                            progress((written*100/total).toInt())
                        }
                    }
                    require(count==length && hex(md.digest())==hash){"Invalid HayaKoe data: "+entry.name}
                }
            }
            require(todo.isEmpty()){"Incomplete HayaKoe ZIP"}
            File(pending,".verified").writeText(revision)
            if(dir.exists())check(dir.deleteRecursively())
            check(pending.renameTo(dir))
        } finally {
            pending.deleteRecursively()
        }
    }
}
