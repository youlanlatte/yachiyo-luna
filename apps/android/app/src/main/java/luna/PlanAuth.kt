package luna

import kotlinx.coroutines.*
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import java.io.IOException
import java.math.BigInteger
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.security.*
import java.security.spec.RSAPublicKeySpec
import java.util.Base64
import java.util.UUID

internal const val ISSUER="https://auth.openai.com"
internal const val RESOURCE="https://api.openai.com/v1"
internal const val SHARE="chatgpt.tokens.use.direct"
internal const val USAGE="https://chatgpt.com/settings/usage"
internal class PlanError(val kind:String):IOException(kind)

private val encoder=Base64.getUrlEncoder().withoutPadding()
private val decoder=Base64.getUrlDecoder()
private val rng=SecureRandom()
private fun randomSecret()=encoder.encodeToString(ByteArray(32).also(rng::nextBytes))
private fun same(a:String,b:String)=MessageDigest.isEqual(a.toByteArray(),b.toByteArray())

internal fun checkedSubject(jwt:String,client:String,nonce:String,keys:JSONObject):String {
    try {
        val parts=jwt.split('.')
        require(parts.size==3)
        val header=JSONObject(String(decoder.decode(parts[0])))
        require(header.getString("alg")=="RS256" && !header.has("crit"))
        val kid=header.getString("kid")
        val list=keys.getJSONArray("keys")
        val jwk=(0 until list.length()).map { list.getJSONObject(it) }.single {
            it.optString("kid")==kid && it.optString("kty")=="RSA" &&
                it.optString("use","sig")=="sig" && it.optString("alg","RS256")=="RS256"
        }
        fun number(name:String)=BigInteger(1,decoder.decode(jwk.getString(name)))
        val key=KeyFactory.getInstance("RSA").generatePublic(RSAPublicKeySpec(number("n"),number("e")))
        val ok=Signature.getInstance("SHA256withRSA").run {
            initVerify(key)
            update((parts[0]+"."+parts[1]).toByteArray())
            verify(decoder.decode(parts[2]))
        }
        require(ok)
        val payload=JSONObject(String(decoder.decode(parts[1])))
        val aud=payload.optJSONArray("aud")?.let { a->List(a.length()){a.getString(it)} }
            ?:listOf(payload.getString("aud"))
        require(payload.getString("iss")==ISSUER && client in aud)
        if(aud.size>1 || payload.has("azp")) require(payload.getString("azp")==client)
        val now=System.currentTimeMillis()/1000
        require(payload.getLong("exp")>now && payload.optLong("nbf",0)<=now)
        require(same(nonce,payload.getString("nonce")))
        val sub=payload.get("sub")
        require(sub is String && sub.isNotBlank())
        return sub
    } catch(_:Exception){throw PlanError("identity")}
}

internal class BrowserLogin(private val profile:JSONObject) {
    val verifier=randomSecret()
    val nonce=randomSecret()
    private val state=randomSecret()
    private val prior=profile.optString("client")
    private val host=profile.optString("host").ifBlank { "urn:uuid:"+UUID.randomUUID() }
    val hostId get()=host

    fun url(redirect:String):HttpUrl {
        val digest=MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray())
        return "$ISSUER/api/accounts/authorize".toHttpUrl().newBuilder().apply {
            addQueryParameter("client_id",prior.ifBlank{"dynamic_agent_client"})
            if(prior.isBlank())addQueryParameter("agent_name_hint","Yachiyo Luna")
            addQueryParameter("ext_agent_host_id",host)
            addQueryParameter("response_type","code")
            addQueryParameter("resource",RESOURCE)
            addQueryParameter("redirect_uri",redirect)
            addQueryParameter("scope","openid profile email offline_access resource.invoke $SHARE")
            addQueryParameter("code_challenge_method","S256")
            addQueryParameter("code_challenge",encoder.encodeToString(digest))
            addQueryParameter("state",state)
            addQueryParameter("nonce",nonce)
        }.build()
    }

    class Grant(val client:String,val code:String,val redirect:String)
    fun parse(callback:HttpUrl,redirect:String):Grant? {
        if(callback.newBuilder().query(null).build().toString()!=redirect ||
            !same(state,callback.queryParameterValues("state").singleOrNull().orEmpty())) return null
        if("error" in callback.queryParameterNames)throw PlanError("declined")
        val issued=callback.queryParameterValues("client_id")
        val id=if(issued.isEmpty())prior else issued.singleOrNull().orEmpty()
        if(!id.matches(Regex("oaiapp_[A-Za-z0-9_-]{4,256}")) || prior.isNotBlank() && prior!=id)
            throw PlanError("registration")
        val code=callback.queryParameterValues("code").singleOrNull()
        if(code.isNullOrBlank()) throw PlanError("registration")
        return Grant(id,code,redirect)
    }

    // Only this one attempt can consume the URL. Never persist or send it to another activity.
    private val received=CompletableDeferred<Grant>()
    @Volatile private var pending:String?=null
    fun resumeFromBrowser(text:String):Boolean {
        val redirect=pending ?: return false
        val value=text.trim()
        if(value.length>16384 || !value.startsWith("$redirect?"))return false
        val parsed=runCatching {parse(value.toHttpUrl(),redirect)}.getOrNull() ?: return false
        return received.complete(parsed)
    }

    private fun respond(socket:java.net.Socket,authority:String,redirect:String){
        socket.soTimeout=1800
        val reader=socket.getInputStream().bufferedReader(Charsets.US_ASCII)
        val buf=StringBuilder()
        while(buf.length<16384 && !buf.endsWith("\r\n\r\n")){
            val c=reader.read()
            if(c<0)return
            buf.append(c.toChar())
        }
        val lines=buf.toString().split("\r\n")
        val host=lines.singleOrNull{it.startsWith("Host:",true)}?.substringAfter(':')?.trim()
        val target=lines.first().split(' ')
        val callback=if(target.size==3 && target[0]=="GET" && target[1].startsWith("/auth/callback?") &&
            host==authority && buf.endsWith("\r\n\r\n"))
            runCatching {("http://"+authority+target[1]).toHttpUrl()}.getOrNull() else null
        var error:PlanError?=null
        val grant=try{callback?.let{parse(it,redirect)}}catch(e:PlanError){error=e;null}
        val ok=grant!=null
        val status=if(ok)"200 OK" else "400 Bad Request"
        val message=if(ok)"已收到授权，正在验证账号" else "授权未完成，请返回应用检查"
        // The app link carries no code, state or token. Browsers can require a user gesture.
        val link="intent://auth/return#Intent;scheme=yachiyoluna;package=dev.yachiyo.luna;end"
        val back=if(ok)"setTimeout(()=>location.replace('$link'),250)" else ""
        val page="""<!doctype html><html lang="zh"><meta charset="utf-8">
          <meta name="viewport" content="width=device-width,initial-scale=1">
          <title>Yachiyo Luna</title>
          <script>history.replaceState(null,'',location.pathname);$back</script>
          <style>body{margin:16vh 20px;text-align:center;background:#232138;color:#fff7f2;font:17px system-ui}
          a{display:inline-block;margin:16px;padding:14px 26px;background:#9aece3;color:#143635;border-radius:32px;text-decoration:none}
          small{display:block;color:#dcd5e5}</style>
          <h2>Yachiyo Luna</h2><p>$message</p><a href="$link">返回应用 · Return to Luna</a>
          <small>若未自动返回，请切回应用查看进度。<br>Switch back to the app to check progress.</small></html>""".toByteArray()
        val headers="HTTP/1.1 $status\r\nContent-Type: text/html; charset=utf-8\r\n"+
            "Referrer-Policy: no-referrer\r\nCache-Control: no-store\r\n"+
            "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'\r\n"+
            "Content-Length: ${page.size}\r\nConnection: close\r\n\r\n"
        runCatching {socket.getOutputStream().apply{write(headers.toByteArray());write(page);flush()}}
        if(grant!=null)received.complete(grant)
        error?.let {received.completeExceptionally(it)}
    }

    suspend fun awaitGrant(open:suspend (String)->Unit):Grant=withContext(Dispatchers.IO){
        ServerSocket(0,16,InetAddress.getByName("127.0.0.1")).use { server->
            server.soTimeout=180
            val authority="127.0.0.1:"+server.localPort
            val redirect="http://$authority/auth/callback"
            val sockets=java.util.concurrent.ConcurrentHashMap.newKeySet<java.net.Socket>()
            pending=redirect
            try{
                open(url(redirect).toString())
                val start=System.nanoTime()
                while(!received.isCompleted){
                    ensureActive()
                    if(System.nanoTime()-start>=300_000_000_000L)throw PlanError("timeout")
                    val socket=try{server.accept()}catch(_:SocketTimeoutException){continue}
                    if(sockets.size>=12){socket.close();continue}
                    sockets.add(socket)
                    launch {
                        try {socket.use{respond(it,authority,redirect)}}
                        catch(_:IOException){} // A speculative browser connection may simply disappear.
                        finally {sockets.remove(socket)}
                    }
                }
                received.await()
            }finally{
                pending=null
                received.cancel()
                sockets.forEach{runCatching{it.close()}}
            }
        }
    }
}
