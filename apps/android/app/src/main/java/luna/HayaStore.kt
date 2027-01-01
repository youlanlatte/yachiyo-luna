package luna

import android.app.Application
import android.net.Uri
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Keep one pair of ORT sessions. Never open a model or initialize JNI on the UI thread. */
internal class HayaStore(private val app:Application) {
    private val files by lazy {
        HayaFiles(app.noBackupFilesDir,app.assets.open("haya.sha256").bufferedReader().use { it.readText() })
    }
    private val lock=Mutex()
    private var engine:HayaEngine?=null
    // -1 idle, 0..100 unpacking, 101 opening both ONNX sessions.
    val progress=MutableStateFlow(-1)
    fun ready()=BuildConfig.BUNDLED_HAYA || (BuildConfig.HAYA_NATIVE && files.ready())
    suspend fun unload()=withContext(Dispatchers.IO) {
        lock.withLock {
            val old=engine
            engine=null
            old?.close()
        }
    }

    private suspend fun prepare(uri:Uri?)=withContext(Dispatchers.IO) {
        val job=coroutineContext.job
        try {
            files.prepare({
                if(uri==null)app.assets.open("haya-ja.zip")
                else requireNotNull(app.contentResolver.openInputStream(uri))
            }) {
                job.ensureActive()
                progress.value=it
            }
        } finally {
            progress.value=-1
        }
    }
    suspend fun install(uri:Uri)=lock.withLock { prepare(uri) }

    suspend fun synth(text:String,speed:Float)=withContext(Dispatchers.Default) {
        val job=coroutineContext.job
        lock.withLock {
            ensureActive()
            val active=engine ?: run {
                check(ready()){"HayaKoe ZIP"}
                prepare(null)
                ensureActive()
                progress.value=101
                try { HayaEngine(files.dir).also { engine=it } }
                finally { progress.value=-1 }
            }
            ensureActive()
            val pcm=active.speakLine(text,speed.coerceIn(.75f,1.30f)){!job.isActive}
            ensureActive()
            check(pcm.isNotEmpty() && pcm.size%2==0){"HayaKoe · empty PCM"}
            pcm
        }
    }
}
