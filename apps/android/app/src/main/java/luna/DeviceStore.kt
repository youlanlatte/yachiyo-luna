package luna

import android.content.Context
import java.io.File
import java.security.MessageDigest
import java.util.function.BooleanSupplier
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.*
import org.json.JSONObject
import pet.p1.*

internal class DeviceStore(private val context:Context){
    private val lock=Mutex()
    @Volatile private var engine:NativeLlama?=null
    val ready get()=engine!=null
    private val digest=BuildConfig.MODEL_SHA.lowercase()
    private val modelLen=BuildConfig.MODEL_LEN
    private val model=File(context.noBackupFilesDir,"lite-$digest.gguf")
    val installed get()=model.length()==modelLen
    private fun read(name:String)=context.assets.open(name).bufferedReader().use{it.readText()}
    private val tables by lazy { P1SystemLayer.Tables(read("fact_blocks.jsonl"), read("alias_flat.json")) }

    private fun copyModel(job:Job,report:(Int,Float,Int)->Unit){
        val total=modelLen
        val tmp=File(model.parentFile,model.name+".part")
        try{
            val md=MessageDigest.getInstance("SHA-256")
            val start=android.os.SystemClock.elapsedRealtime()
            var copied=0L;var last=0L
            context.assets.open("lite-v25.gguf").use{input->
                tmp.outputStream().use{out->
                    val buffer=ByteArray(512*1024)
                    while(true){
                        job.ensureActive()
                        val n=input.read(buffer)
                        if(n<0)break
                        md.update(buffer,0,n)
                        out.write(buffer,0,n)
                        copied+=n
                        val now=android.os.SystemClock.elapsedRealtime()
                        if(now-last>=200){
                            last=now
                            val el=(now-start).coerceAtLeast(1)
                            val frac=(copied.toFloat()/total).coerceIn(0f,1f)
                            val eta=if(copied>0)((total-copied)*el/(1000L*copied)).toInt() else -1
                            report(1,frac,eta)
                        }
                    }
                    out.fd.sync()
                }
            }
            report(1,1f,0)
            check(md.digest().joinToString(""){"%02x".format(it)}==digest){"LiteV3B SHA-256"}
            check(tmp.renameTo(model)){"LiteV3B storage"}
        }finally{tmp.delete()}
    }

    private fun open(job:Job):NativeLlama {
        job.ensureActive()
        engine?.let{return it}
        check(BuildConfig.BUNDLED_LLM)
        if(!installed)copyModel(job){_,_,_->}
        job.ensureActive()
        return NativeLlama(model.absolutePath,BuildConfig.MMAP).also{engine=it}
    }

    // Steps reported to the loading panel:
    // 0 checking files, 1 writing model file (first run), 2 loading weights, 3 creating context, 4 ready
    suspend fun warm(report:(Int,Float,Int)->Unit={_,_,_->})=withContext(Dispatchers.IO){
        val t0=android.os.SystemClock.elapsedRealtime()
        lock.withLock{
            if(engine==null){
                val job=coroutineContext.job
                report(0,0f,-1)
                if(!installed)copyModel(job,report) else report(1,1f,0)
                job.ensureActive()
                report(2,0f,-1)
                val loadStart=android.os.SystemClock.elapsedRealtime()
                val loading=java.util.concurrent.atomic.AtomicBoolean(true)
                val poller=Thread{
                    while(loading.get()){
                        try{
                            val stage=NativeLlama.engineStage()
                            val p=NativeLlama.engineProgress()
                            if(stage==1){
                                val el=(android.os.SystemClock.elapsedRealtime()-loadStart).coerceAtLeast(1)
                                val eta=if(p>0.05f)((el*(1f-p)/p)/1000f).toInt() else -1
                                report(2,p.coerceIn(0f,1f),eta)
                            }else if(stage==2)report(3,0.5f,1)
                        }catch(_:Exception){}
                        try{Thread.sleep(70)}catch(_:InterruptedException){break}
                    }
                }
                poller.isDaemon=true
                poller.start()
                try{
                    engine=NativeLlama(model.absolutePath,BuildConfig.MMAP)
                    report(4,1f,0)
                }finally{
                    loading.set(false)
                    poller.interrupt()
                    poller.join(300)
                }
            }else report(4,1f,0)
        }
        android.util.Log.i("LunaPerf","warm done "+(android.os.SystemClock.elapsedRealtime()-t0)+"ms")
    }
    suspend fun answer(history:List<JSONObject>,text:String,preview:((String)->Unit)?=null):P1Result=withContext(Dispatchers.IO){
        primeCancel=true
        val t0=android.os.SystemClock.elapsedRealtime()
        val job=coroutineContext.job
        val out=lock.withLock{
            // Keep P1 corrections and injected material out of live previews.
            var first=true
            val layer=P1SystemLayer(tables,maxRetry=1){messages,budget->
                val live=if(first && messages.last().content==text)preview else null
                first=false
                open(job).chat(messages,budget,BooleanSupplier{!job.isActive},preview=live)

            }
            val rows=history.mapNotNull{
                val role=it.optString("role")
                if(role=="assistant" || role=="user")P1Msg(role,it.optString("content")) else null
            }
            layer.answer(rows,text,96)
        }
        android.util.Log.i("LunaPerf","answer total "+(android.os.SystemClock.elapsedRealtime()-t0)+"ms actions="+out.actions.size+" len="+out.reply.length+" bilingual="+out.bilingual.size)
        check(out.reply.isNotBlank()){"Empty local response"}
        out
    }

    // Repeated lines (greetings, stock phrases) should not pay for another translation pass.
    private val lines=object:LinkedHashMap<String,Line>(16,0.75f,true){
        override fun removeEldestEntry(e:MutableMap.MutableEntry<String,Line>?)=size>64
    }

    suspend fun line(source:String,spoken:String,sub:String)=withContext(Dispatchers.IO){
        primeCancel=true
        val key=spoken+"\u0000"+sub+"\u0000"+source
        synchronized(lines){lines[key]}?.let{return@withContext it}
        val t0=android.os.SystemClock.elapsedRealtime()
        val job=coroutineContext.job
        val out=lock.withLock{
            localizedLine(source,spoken,sub){text->
                open(job).chat(listOf(P1Msg("user",text)),(source.length*2+12).coerceIn(32,96),BooleanSupplier{!job.isActive},auxiliary=true)
            }
        }
        synchronized(lines){lines[key]=out}
        android.util.Log.i("LunaPerf","line total "+(android.os.SystemClock.elapsedRealtime()-t0)+"ms spoken=$spoken sub=$sub chars=${out.speech.length}")
        out
    }
    // Subtitle translations that run while the voice is already playing.
    private val captions=object:LinkedHashMap<String,String>(32,0.75f,true){
        override fun removeEldestEntry(e:MutableMap.MutableEntry<String,String>?)=size>128
    }
    suspend fun caption(source:String,target:String):String=withContext(Dispatchers.IO){
        primeCancel=true
        val key=target+"\u0000"+source
        synchronized(captions){captions[key]}?.let{return@withContext it}
        val t0=android.os.SystemClock.elapsedRealtime()
        val job=coroutineContext.job
        val out=lock.withLock{
            captionFor(source,target){text->
                open(job).chat(listOf(P1Msg("user",text)),(source.length*2+12).coerceIn(32,96),BooleanSupplier{!job.isActive},auxiliary=true)
            }
        }
        if(out.isNotBlank())synchronized(captions){captions[key]=out}
        android.util.Log.i("LunaPerf","caption total "+(android.os.SystemClock.elapsedRealtime()-t0)+"ms chars=${out.length}")
        out
    }
    @Volatile private var primeCancel=true

    /** Pre-evaluate the stored chat history into the KV cache in the background, in small chunks,
     *  so the first user message after launch only has to prefill its own tokens. */
    suspend fun prime(history:List<JSONObject>)=withContext(Dispatchers.IO){
        val rows=history.mapNotNull{
            val role=it.optString("role")
            if(role=="assistant" || role=="user")P1Msg(role,it.optString("content")) else null
        }
        if(rows.isEmpty())return@withContext
        primeCancel=false
        try{
            val t0=android.os.SystemClock.elapsedRealtime()
            val ids=lock.withLock{
                val llama=engine?:return@withContext
                DeviceContext({s,special->llama.tokens(s,special)}).historyPrefix(rows)
            }
            if(ids.isEmpty())return@withContext
            var pos=0
            while(pos<ids.size && !primeCancel && currentCoroutineContext().isActive){
                val chunk=minOf(32,ids.size-pos)
                val r=lock.withLock{if(primeCancel)0 else engine?.prefillChunk(ids,pos,chunk) ?: 0}
                if(r<0)break
                if(r==0)break
                pos+=r
                yield()
            }
            android.util.Log.i("LunaPerf","prime ${pos}/${ids.size} ms="+(android.os.SystemClock.elapsedRealtime()-t0))
        }catch(e:CancellationException){throw e}
        catch(e:Exception){android.util.Log.i("LunaPerf","prime failed "+e.message)}
    }
    suspend fun unload()=withContext(Dispatchers.IO+NonCancellable){
        primeCancel=true
        lock.withLock{
            engine?.close()
            engine=null
            synchronized(lines){lines.clear()}
            synchronized(captions){captions.clear()}
        }
    }
}
