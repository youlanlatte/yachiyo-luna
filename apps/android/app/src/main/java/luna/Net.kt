package luna

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.*

typealias Config = Map<String,String>
fun Config.v(name:String)=get(name).orEmpty()
fun Config.on(name:String)=v(name)=="1"
fun obj(vararg pairs:Pair<String,Any>)=JSONObject(mapOf(*pairs))
data class ApiModel(val id:String,val label:String=id)
fun message(role:String,text:String)=obj("role" to role,"content" to text)
fun language(s:String)=when {
    Regex("[ぁ-ヿ]").containsMatchIn(s)->"ja"
    Regex("[一-鿿]").containsMatchIn(s)->"zh"
    else->"en"
}

object Net {
    private val http=OkHttpClient.Builder().connectTimeout(12,TimeUnit.SECONDS)
        .readTimeout(125,TimeUnit.SECONDS).followRedirects(false).build()
    private val json="application/json; charset=utf-8".toMediaType()

    fun request(base:String,path:String,key:String):Request.Builder {
        val url=(base.trim().trimEnd('/')+path).toHttpUrl()
        val h=url.host
        require(url.isHttps || h=="localhost" || h=="::1" ||
            Regex("""(127|10)\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+""").matches(h)) { "HTTPS required" }
        require(url.username.isEmpty() && url.password.isEmpty())
        return Request.Builder().url(url).apply {
            if(key.isNotBlank()) header("Authorization","Bearer "+key.trim())
        }
    }

    internal fun stream(req:Request,lines:Boolean,transport:OkHttpClient=http,
                        errorHandler:((Int,String)->Exception)?=null)=callbackFlow<ByteArray> {
        val call=transport.newCall(req)
        call.enqueue(object:Callback {
            override fun onFailure(call:Call,e:IOException){close(e)}
            override fun onResponse(call:Call,response:Response){
                try {
                    response.use { r ->
                        if(!r.isSuccessful && errorHandler!=null) throw errorHandler(r.code,r.body?.string().orEmpty())
                        check(r.isSuccessful){"HTTP ${r.code} · ${req.url.encodedPath}"}
                        val body=requireNotNull(r.body)
                        if(lines && body.contentType()?.subtype!="json") {
                            val source=body.source()
                            while(isActive) {
                                val line=source.readUtf8Line()?:break
                                if(line.startsWith("data:")) {
                                    val data=line.substring(5).trim()
                                    if(data=="[DONE]") break
                                    if(data.isNotEmpty()) trySend(data.toByteArray()).getOrThrow()
                                }
                            }
                        } else trySend(body.bytes()).getOrThrow()
                    }
                    close()
                } catch(e:Exception){close(e)}
            }
        })
        awaitClose {call.cancel()}
    }.buffer(kotlinx.coroutines.channels.Channel.UNLIMITED)

    suspend fun voice(c:Config,path:String,bytes:ByteArray,asJson:Boolean=false):ByteArray {
        val body=bytes.toRequestBody(if(asJson) json else "application/octet-stream".toMediaType())
        return stream(request(c.v("voice"),path,c.v("token")).post(body).build(),false).first()
    }
    private fun apiError(code:Int,body:String):Exception{
        val detail=runCatching{
            val e=JSONObject(body).optJSONObject("error")
            e?.optString("message").orEmpty().ifBlank{e?.optString("type").orEmpty()}
        }.getOrDefault("")
        return IOException("HTTP $code"+(if(detail.isNotBlank())" · "+detail.take(140) else ""))
    }

    suspend fun models(base:String,key:String):List<ApiModel> {
        val req=request(base,"/models",key).get().build()
        val raw=stream(req,false,errorHandler=::apiError).first()
        val data=JSONObject(String(raw)).optJSONArray("data")?:JSONArray()
        return List(data.length()){i->
            val item=data.getJSONObject(i)
            val id=item.optString("id").trim()
            ApiModel(id,item.optString("display_name").trim().ifBlank{id})
        }.filter{it.id.isNotBlank()}.distinctBy{it.id}
    }

    fun chat(c:Config,prompt:String,history:List<JSONObject>,input:String,jpeg:String?=null):Flow<String> {
        check(!c.on("device")){"Local chats cannot use network providers"}
        check(!c.on("plan")){"ChatGPT requires plan authorization"}
        if(c.on("gateway"))return gateway(c,prompt+"\n"+input,jpeg)
        if(c.on("db"))return DoubaoApi.chat(c,prompt,history,input)
        val messages=JSONArray().put(message("system",prompt.replace("\r\n","\n")))
        history.takeLast(16).forEach{messages.put(it)}
        messages.put(imageMessage(input,jpeg,false))
        val body=obj("model" to c.v("model"),"stream" to true,"messages" to messages)
        val payload=if(c.on("schema") && prompt.contains(c.japanesePrompt()))
            body.toString().dropLast(1)+",\"response_format\":"+c.replySchema()+"}"
        else body.toString()
        val req=request(c.v("base"),"/chat/completions",c.v("key"))
            .post(payload.toRequestBody(json)).build()
        return stream(req,true,errorHandler=::apiError).mapNotNull {
            val data=JSONObject(String(it))
            check(!data.has("error")){"LLM error"}
            val choice=data.optJSONArray("choices")?.optJSONObject(0)
            (choice?.optJSONObject("delta")?:choice?.optJSONObject("message"))?.optString("content")?.takeIf { s->s.isNotEmpty() && s!="null" }
        }
    }

    private fun gateway(c:Config,input:String,jpeg:String?)=callbackFlow<String> {
        val req=request(c.v("gw"),"/ws",c.v("gwKey")).build()
        val socket=http.newWebSocket(req,object:WebSocketListener(){
            private val received=StringBuilder()
            override fun onOpen(webSocket:WebSocket,response:Response){
                webSocket.send(gatewayRun(c.v("session"),input,jpeg).toString())
            }
            override fun onMessage(webSocket:WebSocket,text:String){
                try{
                    val m=JSONObject(text)
                    when(m.optString("type")){
                        "delta"->{val part=m.getString("delta");received.append(part);trySend(part)}
                        "error"->close(IOException("Gateway error"))
                        "final"->{
                            val final=m.optString("output")
                            if(final.startsWith(received))trySend(final.drop(received.length))
                            close()
                        }
                    }
                } catch(e:Exception){ close(e) }
            }
            override fun onFailure(webSocket:WebSocket,t:Throwable,response:Response?){close(t)}
            override fun onClosed(webSocket:WebSocket,code:Int,reason:String){close()}
        })
        awaitClose {socket.cancel()}
    }.buffer(kotlinx.coroutines.channels.Channel.UNLIMITED)
}