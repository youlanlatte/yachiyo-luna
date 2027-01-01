package luna

import android.content.Context
import android.net.Uri
import com.k2fsa.sherpa.onnx.*
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.ZipInputStream
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class LocalVoice(private val context:Context){
    private val lock=Mutex()
    private var lite: OnlineRecognizer?=null
    private var recognizer:OfflineRecognizer?=null
    private var lastLang=""
    private fun dir()=File(context.noBackupFilesDir,"sense")
    private fun file(name:String)=File(dir(),name).absolutePath
    private fun floats(bytes:ByteArray):FloatArray{
        val b=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        return FloatArray(bytes.size/2){b.short/32768f}
    }
    suspend fun install(uri:Uri)=withContext(Dispatchers.IO){
        lock.withLock {
            val target=dir()
            val tmp=File(context.noBackupFilesDir,"incoming")
            tmp.deleteRecursively()
            check(tmp.mkdirs())
            val names=setOf("model.int8.onnx","tokens.txt")
            ZipInputStream(requireNotNull(context.contentResolver.openInputStream(uri)).buffered()).use { z ->
                val buffer=ByteArray(65536)
                var total=0L
                var count=0
                while(true){
                    val e=z.nextEntry?:break
                    require(++count<3000)
                    val name=e.name
                    if(e.isDirectory)continue
                    require(name in names)
                    val dest=File(tmp,name)
                    require(dest.canonicalPath.startsWith(tmp.canonicalPath+"/"))
                    dest.parentFile?.mkdirs()
                    dest.outputStream().use{out->
                        while(true){
                            ensureActive()
                            val n=z.read(buffer)
                            if(n<0)break
                            total+=n
                            require(total<400_000_000L)
                            out.write(buffer,0,n)
                        }
                    }
                }
            }
            require(names.all{File(tmp,it).length()>0})
            release()
            val old=File(context.noBackupFilesDir,"previous")
            old.deleteRecursively()
            if(target.exists())check(target.renameTo(old))
            if(!tmp.renameTo(target)){
                old.renameTo(target)
                error("Import failed")
            }
            old.deleteRecursively()
        }
    }
    private fun release(){
        recognizer?.release();recognizer=null
        lite?.release()
        lite=null
    }
    suspend fun unload()=withContext(Dispatchers.IO){lock.withLock{release()}}
    fun hasSense() = File(file("model.int8.onnx")).isFile && File(file("tokens.txt")).isFile

    // Sherpa calls its streaming decoder OnlineRecognizer. All files are APK assets.
    suspend fun transcribeLite(raw: ByteArray) = withContext(Dispatchers.Default) {
        lock.withLock {
            val recognizer = lite ?: OnlineRecognizer(context.assets, OnlineRecognizerConfig().apply {
                enableEndpoint=false // Our recorder has already segmented this utterance.
                decodingMethod="modified_beam_search"
                maxActivePaths=4
                modelConfig.numThreads=2
                modelConfig.modelType="zipformer"
                modelConfig.tokens="asr/tokens.txt"
                modelConfig.transducer=OnlineTransducerModelConfig(
                    encoder="asr/encoder-epoch-99-avg-1.int8.onnx",
                    decoder="asr/decoder-epoch-99-avg-1.int8.onnx",
                    joiner="asr/joiner-epoch-99-avg-1.int8.onnx"
                )
            }).also { lite=it }
            val stream=recognizer.createStream()
            try {
                stream.acceptWaveform(floats(raw),16000)
                stream.acceptWaveform(FloatArray(9600),16000)
                stream.inputFinished()
                while(recognizer.isReady(stream)){
                    ensureActive()
                    recognizer.decode(stream)
                }
                recognizer.getResult(stream).text.trim()
            } finally { stream.release() }
        }
    }

    suspend fun recognize(raw:ByteArray,lang:String)=withContext(Dispatchers.Default){
        lock.withLock {
            check(File(file("model.int8.onnx")).isFile){"Import SenseVoice ZIP"}
            if(lastLang!=lang){recognizer?.release();recognizer=null;lastLang=lang}
            val model=recognizer?:OfflineRecognizer(config=OfflineRecognizerConfig().apply{
                modelConfig.numThreads=3
                modelConfig.tokens=file("tokens.txt")
                modelConfig.senseVoice=OfflineSenseVoiceModelConfig(model=file("model.int8.onnx"),
                    language=lang,useInverseTextNormalization=true)
            }).also{recognizer=it}
            val stream=model.createStream()
            try {
                stream.acceptWaveform(floats(raw),16000)
                model.decode(stream)
                model.getResult(stream).text.trim()
            } finally { stream.release() }
        }
    }
}
