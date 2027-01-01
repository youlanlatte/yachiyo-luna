package luna

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

internal data class PlanModel(val slug:String,val label:String)

internal fun planFailure(code:String,http:Int=0)=PlanError(when{
    code=="subscription_sharing_usage_limit_exceeded" -> "limit"
    code=="subscription_sharing_usage_unavailable" -> "unavailable"
    code=="invalid_grant" || http==401 -> "reauthorize"
    http==403 -> "forbidden"
    http==429 -> "rate"
    else -> "request"
})

internal class PlanClient(
    private val read:()->String,
    private val write:(String)->Unit,
    private val http:OkHttpClient=OkHttpClient.Builder()
        .connectTimeout(15,TimeUnit.SECONDS).readTimeout(100,TimeUnit.SECONDS)
        .followRedirects(false).retryOnConnectionFailure(false).build()
) {
    private val gate=Mutex()
    private fun record()=JSONObject(read())
    private fun store(p:JSONObject)=write(p.toString())
    private fun allowed(p:JSONObject)=p.optString("access").isNotEmpty() &&
        SHARE in p.optString("scopes").split(Regex("\\s+"))
    fun state():String=record().let{
        when {
            allowed(it)->"ready"
            it.optString("access").isNotBlank()->"identity"
            else->"out"
        }
    }
    private fun form(vararg fields:Pair<String,String>)=
        FormBody.Builder().apply{fields.forEach{add(it.first,it.second)}}.build()

    private fun json(url:String,body:RequestBody?=null,access:String=""):JSONObject {
        val req=Request.Builder().url(url).apply{
            if(body!=null)post(body)
            if(access.isNotEmpty())header("Authorization","Bearer $access")
        }.build()
        http.newCall(req).apply{timeout().timeout(22,TimeUnit.SECONDS)}.execute().use { r->
            val text=r.body?.string().orEmpty()
            if(!r.isSuccessful)throw httpError(r.code,text)
            return if(text.isBlank())JSONObject() else JSONObject(text)
        }
    }
    private fun httpError(code:Int,raw:String):PlanError {
        val data=runCatching{JSONObject(raw)}.getOrNull()
        return planFailure(data?.optJSONObject("error")?.optString("code")?:data?.optString("error").orEmpty(),code)
    }
    private fun endpoint(field:String):String {
        val discovery=json("$ISSUER/.well-known/openid-configuration")
        val value=discovery.getString(field).toHttpUrl()
        check(discovery.getString("issuer")==ISSUER && value.isHttps && value.host=="auth.openai.com" &&
            value.port==443 && value.username.isEmpty() && value.password.isEmpty() &&
            value.fragment==null && value.query==null)
        return value.toString()
    }
    private fun session(p:JSONObject,data:JSONObject,refresh:Boolean=false):JSONObject {
        val expires=data.getLong("expires_in")
        require(expires>0 && data.getString("token_type").equals("bearer",true))
        val access=data.getString("access_token")
        val renewable=(data.opt("refresh_token") as? String).orEmpty().ifBlank{if(refresh)p.optString("refresh") else ""}
        require(access.isNotBlank() && access!="null")
        return p.put("access",access).put("refresh",renewable)
            .put("until",System.currentTimeMillis()+expires*1000)
            .put("scopes",data.optString("scope",if(refresh)p.optString("scopes") else ""))
    }

    suspend fun login(onAttempt:suspend (BrowserLogin?)->Unit={},open:suspend (String)->Unit)=withContext(Dispatchers.IO) {
        gate.withLock {
            val p=record()
            val attempt=BrowserLogin(p)
            store(p.put("host",attempt.hostId))
            onAttempt(attempt)
            val grant=attempt.awaitGrant(open)
            onAttempt(null)
            ensureActive()
            store(p.put("client",grant.client))
            val result=json("$ISSUER/api/accounts/oauth/token",form(
                "grant_type" to "authorization_code","client_id" to grant.client,
                "code" to grant.code,"code_verifier" to attempt.verifier,
                "resource" to RESOURCE,"redirect_uri" to grant.redirect))
            val idToken=result.getString("id_token")
            val subject=checkedSubject(idToken,grant.client,attempt.nonce,json(endpoint("jwks_uri")))
            if(p.has("subject") && p.getString("subject")!=subject) throw PlanError("identity")
            ensureActive()
            store(session(p.put("subject",subject).put("idToken",idToken),result))
        }
    }

    // Rotation must finish as one serialized write even when speech cancels a request.
    private suspend fun credential()=withContext(Dispatchers.IO) {
        gate.withLock {
            val p=record()
            if(!allowed(p))throw PlanError(if(p.has("access"))"permission" else "reauthorize")
            if(p.getLong("until")<=System.currentTimeMillis()+60000) {
                if(p.optString("refresh").isEmpty())throw PlanError("reauthorize")
                val result=json("$ISSUER/api/accounts/oauth/token",form(
                    "grant_type" to "refresh_token","client_id" to p.getString("client"),
                    "refresh_token" to p.getString("refresh"),"resource" to RESOURCE))
                store(session(p,result,true))
                if(!allowed(p))throw PlanError("permission")
            }
            p.getString("access")
        }
    }

    suspend fun signOut():Boolean=withContext(Dispatchers.IO){
        gate.withLock {
            val p=record()
            val refresh=p.optString("refresh")
            var revoked=refresh.isEmpty()
            try {
                if(!revoked){
                    for(attempt in 0..1){
                        try {
                            json(endpoint("revocation_endpoint"),form("token" to refresh,
                                "token_type_hint" to "refresh_token","client_id" to p.getString("client")))
                            revoked=true
                            break
                        }catch(e:Exception){
                            if(e is CancellationException)throw e
                            if(attempt==0)delay(500)
                        }
                    }
                }
            } finally {
                for(key in listOf("access","refresh","until","scopes","idToken"))p.remove(key)
                store(p)
            }
            revoked
        }
    }

    suspend fun models()=withContext(Dispatchers.IO){
        val list=json("$RESOURCE/models",access=credential()).getJSONArray("models")
        val visible=buildList {
            for(i in 0 until list.length()){
                val row=list.getJSONObject(i)
                val slug=row.optString("slug")
                if(row.optString("visibility")=="list" && slug.matches(Regex("[a-zA-Z0-9_.-]{1,160}")))
                    add(PlanModel(slug,row.optString("display_name").take(100).ifBlank{slug}))
            }
        }
        if(visible.isEmpty())throw PlanError("models")
        visible
    }

    fun chat(model:String,instructions:String,history:List<JSONObject>,text:String,jpeg:String?=null)=flow {
        if(model.isBlank()) throw PlanError("models")
        val input=JSONArray()
        history.takeLast(16).forEach{input.put(message(it.getString("role"),it.getString("content")))}
        input.put(imageMessage(text,jpeg,true))
        val payload=obj("model" to model,"input" to input,"instructions" to instructions,"store" to false,"stream" to true)
        val req=Request.Builder().url("$RESOURCE/responses").header("Authorization","Bearer "+credential())
            .header("Accept","text/event-stream")
            .post(payload.toString().toRequestBody("application/json".toMediaType())).build()
        var completed=false
        Net.stream(req,true,http,::httpError).takeWhile { raw->
            val event=JSONObject(String(raw))
            when(event.optString("type")){
                "response.output_text.delta" -> emit(event.getString("delta"))
                "response.completed" -> completed=true
                "response.incomplete" -> throw PlanError("incomplete")
                "response.failed","error" -> {
                    val err=event.optJSONObject("response")?.optJSONObject("error")?:event.optJSONObject("error")?:event
                    throw planFailure(err.optString("code"))
                }
            }
            !completed
        }.collect()
        if(!completed)throw PlanError("incomplete")
    }
}
