package luna

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.Proxy
import java.security.*
import java.security.interfaces.RSAPublicKey
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger

class PlanTest {
    private val clientId="oaiapp_unitTests"
    private val sample="unit-access"
    private var cache="{}"
    private fun authorized(expiration:Long=System.currentTimeMillis()+900000)=
        obj("client" to clientId,"access" to sample,"scopes" to "openid $SHARE",
            "refresh" to "unit-refresh","until" to expiration)
    private fun plan(handle:(Request)->String):PlanClient{
        val http=OkHttpClient.Builder().addInterceptor { chain->
            val req=chain.request()
            check(req.url.host in setOf("api.openai.com","auth.openai.com"))
            val output=handle(req)
            val mime=if(output.startsWith("data:"))"text/event-stream" else "application/json"
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(output.toResponseBody(mime.toMediaType())).build()
        }.build()
        return PlanClient({cache},{cache=it},http)
    }
    private fun encode(bytes:ByteArray)=Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    private val rsa by lazy { KeyPairGenerator.getInstance("RSA").apply{initialize(2048)}.generateKeyPair() }
    private fun keys():JSONObject{
        val key=rsa.public as RSAPublicKey
        val jwk=obj("kty" to "RSA","kid" to "test","alg" to "RS256",
            "e" to encode(key.publicExponent.toByteArray()),"n" to encode(key.modulus.toByteArray()))
        return obj("keys" to listOf(jwk))
    }
    private fun signed(nonce:String,exp:Long=System.currentTimeMillis()/1000+100):String{
        val header=encode(obj("alg" to "RS256","kid" to "test").toString().toByteArray())
        val claims=obj("nonce" to nonce,"iss" to ISSUER,"aud" to clientId,"sub" to "alice","exp" to exp)
        val unsigned=header+"."+encode(claims.toString().toByteArray())
        val sig=Signature.getInstance("SHA256withRSA").run {
            initSign(rsa.private);update(unsigned.toByteArray());sign()
        }
        return unsigned+"."+encode(sig)
    }

    @Test fun rejectInvalidIdentity(){
        val jwt=signed("one")
        assertEquals("alice",checkedSubject(jwt,clientId,"one",keys()))
        for(bad in listOf<()->String>(
            {checkedSubject(jwt,"wrong","one",keys())},
            {checkedSubject(jwt,clientId,"two",keys())},
            {checkedSubject(signed("one",1),clientId,"one",keys())},
            {checkedSubject(jwt.dropLast(15),clientId,"one",keys())})){
            assertTrue(runCatching{bad()}.exceptionOrNull() is PlanError)
        }
    }

    @Test fun callbackAndCodeExchange()=runBlocking{
        var nonce=""
        var challenge=""
        var redirect=""
        val client=plan{req->
            when(req.url.encodedPath){
                "/api/accounts/oauth/token"->{
                    val form=req.body as FormBody
                    val data=(0 until form.size).associate {form.name(it) to form.value(it)}
                    assertEquals(clientId,data["client_id"])
                    assertEquals(redirect,data["redirect_uri"])
                    assertEquals("test-code",data["code"])
                    assertEquals(challenge,encode(MessageDigest.getInstance("SHA-256").digest(data.getValue("code_verifier").toByteArray())))
                    assertEquals(clientId,JSONObject(cache).getString("client"))
                    obj("id_token" to signed(nonce),"access_token" to sample,"token_type" to "Bearer",
                        "refresh_token" to "unit-refresh","expires_in" to 3600,"scope" to SHARE).toString()
                }
                "/.well-known/openid-configuration" ->obj("issuer" to ISSUER,"jwks_uri" to "$ISSUER/keys").toString()
                "/keys" ->keys().toString()
                else ->error("unexpected request")
            }
        }
        val browser=OkHttpClient.Builder().proxy(Proxy.NO_PROXY).build()
        withTimeout(12000){
            client.login {auth->
                val u=auth.toHttpUrl()
                assertEquals("dynamic_agent_client",u.queryParameter("client_id"))
                assertTrue(u.queryParameter("ext_agent_host_id")!!.startsWith("urn:uuid:"))
                assertTrue(u.queryParameter("scope")!!.contains(SHARE))
                challenge=u.queryParameter("code_challenge")!!
                nonce=u.queryParameter("nonce")!!
                redirect=u.queryParameter("redirect_uri")!!
                val state=u.queryParameter("state")!!
                launch(Dispatchers.IO){
                    fun visit(s:String)=browser.newCall(Request.Builder()
                        .url("$redirect?state=$s&client_id=$clientId&code=test-code").build()).execute().use{it.code}
                    assertEquals(400,visit("unrelated"))
                    assertEquals(200,visit(state))
                }
            }
        }
        assertEquals("ready",client.state())
    }

    @Test fun browserPreconnectDoesNotBlockOrLeak()=runBlocking{
        val attempt=BrowserLogin(authorized())
        val browser=OkHttpClient.Builder().proxy(Proxy.NO_PROXY).build()
        val grant=withTimeout(5000){
            attempt.awaitGrant{auth->
                val request=auth.toHttpUrl()
                val target=request.queryParameter("redirect_uri")!!.toHttpUrl()
                val state=request.queryParameter("state")!!
                launch(Dispatchers.IO){
                    val idle=List(4){java.net.Socket(target.host,target.port)}
                    try{
                        val url=target.newBuilder().addQueryParameter("state",state).addQueryParameter("code","unit-only-code").build()
                        browser.newCall(Request.Builder().url(url).build()).execute().use{
                            assertEquals(200,it.code)
                            val body=it.body!!.string()
                            assertTrue(body.contains("package=dev.yachiyo.luna"))
                            assertFalse(body.contains(state) || body.contains("unit-only-code"))
                            assertEquals("no-store",it.header("Cache-Control"))
                        }
                    }finally{idle.forEach{it.close()}}
                }
            }
        }
        assertEquals("unit-only-code",grant.code)
    }

    @Test fun manualRecoveryIsSingleUseAndBoundToThisAttempt()=runBlocking{
        val attempt=BrowserLogin(authorized())
        var url=""
        val grant=attempt.awaitGrant{auth->
            val request=auth.toHttpUrl()
            val redirect=request.queryParameter("redirect_uri")!!
            val state=request.queryParameter("state")!!
            url="$redirect?state=$state&code=sample"
            assertFalse(attempt.resumeFromBrowser(url.replace(state,"wrong")))
            assertFalse(attempt.resumeFromBrowser(url.replace("127.0.0.1","localhost")))
            assertFalse(attempt.resumeFromBrowser(url+"&code=other"))
            assertTrue(attempt.resumeFromBrowser(url))
            assertFalse(attempt.resumeFromBrowser(url))
        }
        assertFalse(attempt.resumeFromBrowser(url))
        assertEquals("sample",grant.code)
    }

    @Test fun cancellingClosesListener()=runBlocking{
        val attempt=BrowserLogin(authorized())
        val bound=CompletableDeferred<HttpUrl>()
        val job=launch{
            attempt.awaitGrant{auth->bound.complete(auth.toHttpUrl().queryParameter("redirect_uri")!!.toHttpUrl())}
        }
        val url=withTimeout(3000){bound.await()}
        withTimeout(2000){job.cancelAndJoin()}
        assertTrue(runCatching{java.net.Socket(url.host,url.port).use{}}.isFailure)
    }

    @Test fun returningRegistration(){
        val redirect="http://127.0.0.1:41729/auth/callback"
        val auth=BrowserLogin(authorized())
        val u=auth.url(redirect)
        assertEquals(clientId,u.queryParameter("client_id"))
        assertNull(u.queryParameter("agent_name_hint"))
        val callback=redirect.toHttpUrl().newBuilder().addQueryParameter("state",u.queryParameter("state"))
            .addQueryParameter("code","c").build()
        assertEquals(clientId,auth.parse(callback,redirect)?.client)
        assertTrue(runCatching{auth.parse(callback.newBuilder().addQueryParameter("client_id","oaiapp_other").build(),redirect)}.isFailure)
    }

    @Test fun identityOnlyCannotSpend()=runBlocking{
        cache=authorized().put("scopes","openid email").toString()
        val client=plan{error("No call expected")}
        assertEquals("identity",client.state())
        val ex=runCatching { client.chat("x","",emptyList(),"hello").toList() }.exceptionOrNull()
        assertEquals("permission",(ex as PlanError).kind)
        assertTrue(runCatching{Net.chat(mapOf("plan" to "1","base" to "https://example.org"),"",emptyList(),"x")}.isFailure)
    }

    @Test fun refreshOnceAndKeepCatalogOrder()=runBlocking{
        cache=authorized(0).toString()
        val calls=AtomicInteger()
        val client=plan{req->
            when(req.url.encodedPath){
                "/api/accounts/oauth/token"->{
                    calls.incrementAndGet()
                    obj("access_token" to "new","refresh_token" to "new-refresh",
                        "expires_in" to 3600,"token_type" to "bearer").toString()
                }
                "/v1/models"->{
                    assertEquals("Bearer new",req.header("Authorization"))
                    """{"models":[{"visibility":"hidden","slug":"hidden"},{"visibility":"list","slug":"b","display_name":"Beta"},{"visibility":"list","slug":"a"}]}"""
                }
                else->error("unexpected request")
            }
        }
        val catalogs=List(3){async {client.models()}}.awaitAll()
        assertEquals(1,calls.get())
        assertEquals(listOf("b","a"),catalogs.first().map{it.slug})
        assertEquals("new-refresh",JSONObject(cache).getString("refresh"))
    }

    @Test fun successfulStream()=runBlocking{
        cache=authorized().toString()
        val client=plan{req->
            assertEquals("$RESOURCE/responses",req.url.toString())
            assertEquals("Bearer $sample",req.header("Authorization"))
            val buf=Buffer()
            req.body!!.writeTo(buf)
            val body=JSONObject(buf.readUtf8())
            assertFalse(body.getBoolean("store"))
            assertTrue(body.getBoolean("stream"))
            assertEquals("test",body.getString("model"))
            assertEquals(2,body.getJSONArray("input").length())
            """data: {"type":"response.output_text.delta","delta":"你好"}

data: {"type":"response.completed"}

"""
        }
        assertEquals(listOf("你好"),client.chat("test","p",listOf(message("assistant","a")),"u").toList())
    }

    @Test fun interruptedAndExhaustedAreNotSuccess()=runBlocking{
        cache=authorized().toString()
        for((end,expected) in listOf("" to "incomplete",
            """data: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}""" to "limit")){
            val client=plan{"""data: {"type":"response.output_text.delta","delta":"part"}

$end

"""}
            val ex=runCatching{client.chat("x","",emptyList(),"u").toList()}.exceptionOrNull()
            assertEquals(expected,(ex as PlanError).kind)
        }
    }

    @Test fun logoutPreservesRegistration()=runBlocking{
        cache=authorized().toString()
        val client=plan{if(it.url.encodedPath=="/revoke")"" else
            obj("issuer" to ISSUER,"revocation_endpoint" to "$ISSUER/revoke").toString()}
        assertTrue(client.signOut())
        assertEquals("out",client.state())
        assertEquals(clientId,JSONObject(cache).getString("client"))
        assertFalse(cache.contains(sample))
        assertFalse(cache.contains("unit-refresh"))
    }
    @Test fun onePhotoWithResponses()=runBlocking{
        cache=authorized().toString()
        val client=plan{req->
            val buf=Buffer()
            req.body!!.writeTo(buf)
            val body=JSONObject(buf.readUtf8())
            val parts=body.getJSONArray("input").getJSONObject(0).getJSONArray("content")
            assertEquals("input_text",parts.getJSONObject(0).getString("type"))
            assertEquals("input_image",parts.getJSONObject(1).getString("type"))
            assertEquals("data:image/jpeg;base64,YWJj",parts.getJSONObject(1).getString("image_url"))
            """data: {"type":"response.output_text.delta","delta":"OK"}

data: {"type":"response.completed"}

"""
        }
        assertEquals("OK",client.chat("test","p",emptyList(),"Describe","YWJj").single())
    }
}
