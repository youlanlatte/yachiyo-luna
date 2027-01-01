package luna

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties.*
import android.util.Base64
import org.json.*
import java.security.KeyStore
import javax.crypto.*
import javax.crypto.spec.GCMParameterSpec

class Vault(context:Context) {
    private val prefs=context.getSharedPreferences("vault",0)
    private val key:SecretKey by lazy {
        val ks=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
        ks.getKey("luna",null) as? SecretKey ?: KeyGenerator.getInstance(KEY_ALGORITHM_AES,"AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("luna",PURPOSE_ENCRYPT or PURPOSE_DECRYPT)
                .setBlockModes(BLOCK_MODE_GCM).setEncryptionPaddings(ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }
    private fun encrypt(name:String,text:String):String{
        val cipher=Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE,key)
        cipher.updateAAD(name.toByteArray())
        val bytes=cipher.iv+cipher.doFinal(text.toByteArray())
        return Base64.encodeToString(bytes,Base64.NO_WRAP)
    }
    fun chatKeys()=prefs.all.keys.filter{it.startsWith("mobile-")}
    fun change(config:Config,remove:Collection<String>,add:Map<String,List<JSONObject>>){
        require((remove+add.keys).all{it.startsWith("mobile-")})
        val editor=prefs.edit()
        remove.forEach{editor.remove(it)}
        add.forEach{(id,rows)->editor.putString(id,encrypt(id,JSONArray(rows).toString()))}
        editor.putString("config",encrypt("config",JSONObject(config).toString()))
        editor.apply()
    }
    fun save(name:String,text:String){
        val editor=prefs.edit().putString(name,encrypt(name,text))
        if (name=="openai") check(editor.commit()) else editor.apply()
    }
    fun read(name:String, fallback:String):String{
        val data=prefs.getString(name,null)?:return fallback
        val bytes=Base64.decode(data,Base64.NO_WRAP)
        val cipher=Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE,key,GCMParameterSpec(128,bytes,0,12))
        cipher.updateAAD(name.toByteArray())
        return String(cipher.doFinal(bytes,12,bytes.size-12))
    }
    fun load():Map<String,String>{
        val config=JSONObject(read("config","{}"))
        val lang=java.util.Locale.getDefault().language
        return mapOf("ui" to (if(lang in listOf("zh","ja","en"))lang else "zh"),
            "base" to "https://api.openai.com/v1","model" to "gpt-4o-mini",
            "gw" to "http://127.0.0.1:3000","voice" to "http://127.0.0.1:8765",
            "db" to "0","dbModel" to "deepseek-v4-flash","dbCookie" to "","dbDevice" to "","dbWeb" to "",
            "asr" to "lite","asrLang" to "auto","spoken" to "auto","sub" to "auto",
            "bilingual" to "1","captionMode" to "both","captionSize" to "19","captionHeight" to "28",
            "captionOpacity" to "45","rate" to "100","idleLines" to "1",
            "interruptMs" to "140","autoActions" to "1","touchActions" to "1","warmth" to "1","initiative" to "0","greet" to "1","tapGreet" to "1","aiGreet" to "0","quality" to "1","captions" to "1","keep" to "1",
            "session" to "mobile-"+java.util.UUID.randomUUID())+
            config.keys().asSequence().filterNot{it in setOf("pocket","useImportedVrm","sovSteps","ttsMode","profile","refLang")}.associateWith {config.getString(it)} +
            deviceDefaults(BuildConfig.BUNDLED_LLM,config.has("device"))
    }
    fun history(id:String):List<JSONObject>{
        val arr=JSONArray(read(id,"[]"))
        return List(arr.length()){arr.getJSONObject(it)}
    }
}
