package luna

import android.Manifest
import android.app.Application
import android.content.Intent
import android.content.pm.PackageManager
import android.media.*
import android.media.audiofx.*
import android.os.Bundle
import android.os.SystemClock
import android.speech.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class Audio(private val app: Application, private val local:LocalVoice) {
    val meter=MutableStateFlow(Meter())
    @Volatile private var playing:AudioTrack?=null
    fun interrupt() {
        val current=playing
        runCatching { current?.pause();current?.flush() }
        meter.value=Meter()
    }

    suspend fun play(pcm:ByteArray,speed:Float=1f,onStart:()->Unit={})=withContext(Dispatchers.IO) {
        val min=AudioTrack.getMinBufferSize(24000,AudioFormat.CHANNEL_OUT_MONO,AudioFormat.ENCODING_PCM_16BIT)
        val track=AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .setUsage(AudioAttributes.USAGE_MEDIA).build())
            .setAudioFormat(AudioFormat.Builder().setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .setSampleRate(24000).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(maxOf(min,14400)).build()
        try {
            ensureActive()
            // Prime before starting (setting PlaybackParams can also start playback).
            var offset=track.write(pcm,0,minOf(pcm.size,track.bufferSizeInFrames*2),AudioTrack.WRITE_NON_BLOCKING)
            check(offset>0){"AudioTrack prefill $offset"}
            ensureActive()
            playing=track
            if(speed!=1f)track.playbackParams=PlaybackParams().setSpeed(speed.coerceIn(.75f,1.3f)).setPitch(1f)
            track.play()
            val cue=PlaybackCue(pcm)
            var last=-1
            var nextMeter=0L
            var progress=SystemClock.elapsedRealtime()
            while(isActive){
                if(offset<pcm.size){
                    val n=track.write(pcm,offset,pcm.size-offset,AudioTrack.WRITE_NON_BLOCKING)
                    check(n>=0){"AudioTrack $n"}
                    offset+=n
                }
                val head=track.playbackHeadPosition
                if(head!=last){
                    progress=SystemClock.elapsedRealtime()
                    // Poll writes independently. The stage consumes at most one spectrum per 16 ms.
                    if(head>0 && progress>=nextMeter){
                        var show=false
                        val frame=cue.tick(head){show=true}
                        nextMeter=progress+16
                        if(show)withContext(Dispatchers.Main.immediate){ensureActive();onStart()}
                        meter.value=frame
                    }
                    last=head
                }
                if(head>=pcm.size/2) break
                check(SystemClock.elapsedRealtime()-progress<3000){"AudioTrack stalled"}
                delay(8)
            }
        } finally {
            if(playing===track){playing=null;meter.value=Meter()}
            track.release()
        }
    }

    suspend fun listen(c:Config,onStart:()->Unit,onText:(String)->Unit) {
        check(app.checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED){"RECORD_AUDIO"}
        val lang=c.v("asrLang")
        if(c.v("asr")=="system"){
            check(SpeechRecognizer.isRecognitionAvailable(app)){"SpeechRecognizer unavailable"}
            while(currentCoroutineContext().isActive) {
                val result=system(lang,onStart)
                if(!result.isNullOrBlank())onText(result)
                delay(380)
            }
        } else coroutineScope {
            val chunks=Channel<Pair<Long,ByteArray>>(Channel.CONFLATED)
            val epoch=java.util.concurrent.atomic.AtomicLong()
            launch(Dispatchers.IO){
                val size=AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT)
                val mic=AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,16000,
                    AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,maxOf(size*2,6400))
                val aec=runCatching{AcousticEchoCanceler.create(mic.audioSessionId)?.apply{enabled=true}}.getOrNull()
                val ns=runCatching{NoiseSuppressor.create(mic.audioSessionId)?.apply{enabled=true}}.getOrNull()
                val vad=Vad(c.interruptMs())
                try {
                    mic.startRecording()
                    while(isActive) {
                        val frame=ByteArray(640)
                        check(mic.read(frame,0,640,AudioRecord.READ_BLOCKING)==640){"AudioRecord"}
                        val segment=vad.feed(frame,playing!=null){
                            epoch.incrementAndGet()
                            launch(Dispatchers.Main){onStart()}
                        }
                        if(segment!=null) chunks.trySend(epoch.get() to segment)
                    }
                } finally {
                    aec?.release();ns?.release();mic.release();chunks.close()
                }
            }
            for((id,pcm) in chunks) {
                val result=when(val engine=c.v("asr")){
                    "lite" -> local.transcribeLite(pcm)
                    "local" -> local.recognize(pcm,lang)
                    "whisper","sensevoice" -> {
                        val raw=Net.voice(c,"/asr?engine=$engine&lang=$lang",Signal.wav(pcm))
                        org.json.JSONObject(String(raw)).getString("text").trim()
                    }
                    else -> error("Unknown ASR")
                }
                if(result.isNotEmpty() && id==epoch.get()) onText(result)
            }
        }
    }

    private suspend fun system(lang:String,start:()->Unit)=suspendCancellableCoroutine<String?> { cont ->
        val recognizer=SpeechRecognizer.createSpeechRecognizer(app)
        fun finish(text:String?,error:Int=0){
            if(!cont.isActive)return
            recognizer.destroy()
            if(error==0 || error==6 || error==7)cont.resume(text)
            else cont.resumeWithException(IOException("SpeechRecognizer $error"))
        }
        cont.invokeOnCancellation {
            android.os.Handler(app.mainLooper).post {recognizer.cancel();recognizer.destroy()}
        }
        recognizer.setRecognitionListener(object:RecognitionListener{
            override fun onBeginningOfSpeech(){if(cont.isActive)start()}
            override fun onResults(results:Bundle?){finish(results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull())}
            override fun onError(error:Int)=finish(null,error)
            override fun onReadyForSpeech(params:Bundle?){}
            override fun onRmsChanged(rmsdB:Float){}
            override fun onBufferReceived(buffer:ByteArray?){}
            override fun onEndOfSpeech(){}
            override fun onPartialResults(partialResults:Bundle?){}
            override fun onEvent(eventType:Int,params:Bundle?){}
        })
        recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply{
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            if(lang!="auto")putExtra(RecognizerIntent.EXTRA_LANGUAGE,mapOf("zh" to "zh-CN","ja" to "ja-JP","en" to "en-US")[lang])
            if(android.os.Build.VERSION.SDK_INT>=34 && lang=="auto"){
                putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION,true)
                putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH,RecognizerIntent.LANGUAGE_SWITCH_BALANCED)
            }
        })
    }
}
