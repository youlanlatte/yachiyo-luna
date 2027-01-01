package luna

import java.io.*
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.*
import org.json.*

internal data class Snapshot(val settings:Config,val chats:List<List<JSONObject>>){
    val size get()=chats.sumOf{it.size}
}

// Port only user-facing preferences. Never restore credentials, routes or permission to initiate calls.
internal object Backup {
    private val magic="LUNA-BACKUP-1\n".toByteArray()
    private const val limit=8*1024*1024
    private val fields=setOf("nick","title","memory","persona","ui","warmth","quality","fullBody","captionMode",
        "captionSize","captionHeight","captionOpacity","captions","rate","bilingual","spoken","sub","mute",
        "pins","autoActions","touchActions","interruptMs")
    private val choices=mapOf(
        "ui" to setOf("zh","ja","en"),"warmth" to setOf("0","1","2"),
        "interruptMs" to setOf("60","140","240","400"),
        "quality" to setOf("0","1","2"),"captionMode" to setOf("ja","zh","both"),
        "spoken" to setOf("auto","zh","ja","en"),"sub" to setOf("auto","zh","ja","en"))
    private val ranges=mapOf("captionSize" to 14..28,"captionHeight" to 8..96,
        "captionOpacity" to 0..90,"rate" to 75..130)
    private fun safeSettings(config:Config):Config = config.filterKeys{it in fields}.onEach{(key,value)->
        require(value.length<=65536)
        choices[key]?.let{require(value in it)}
        ranges[key]?.let{require(value.toInt() in it)}
        if(key=="pins")require(value==config.pins().joinToString(","))
        if(key in setOf("mute","captions","bilingual","fullBody","autoActions","touchActions"))require(value=="0" || value=="1")
    }
    private fun key(password:CharArray,salt:ByteArray):SecretKeySpec{
        val spec=PBEKeySpec(password,salt,210000,256)
        try {
            val data=SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
            return SecretKeySpec(data,"AES").also{data.fill(0)}
        }finally{spec.clearPassword()}
    }
    private fun clean(row:JSONObject):JSONObject{
        val role=row.getString("role")
        val content=row.get("content") as String
        require(role=="assistant" || role=="user")
        require(content.length<=262144)
        return message(role,content)
    }
    fun encode(data:Snapshot,password:CharArray):ByteArray{
        require(password.size in 8..256)
        val chats=JSONArray()
        data.chats.forEach{chat->chats.put(JSONArray(chat.map(::clean)))}
        val raw=obj("settings" to JSONObject(safeSettings(data.settings)),"chats" to chats).toString().toByteArray()
        require(raw.size<=limit-128 && chats.length()<=1000 && data.size<=50000){"8 MiB"}
        val salt=ByteArray(16).also{SecureRandom().nextBytes(it)}
        val cipher=Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE,key(password,salt))
        check(cipher.iv.size==12)
        cipher.updateAAD(magic)
        return magic+salt+cipher.iv+cipher.doFinal(raw)
    }
    fun decode(input:InputStream,password:CharArray):Snapshot{
        val data=limitedRead(input,limit)
        val n=magic.size
        require(data.size>n+44 && data.copyOfRange(0,n).contentEquals(magic))
        val cipher=Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE,key(password,data.copyOfRange(n,n+16)),GCMParameterSpec(128,data,n+16,12))
        cipher.updateAAD(magic)
        val root=JSONObject(String(cipher.doFinal(data,n+28,data.size-n-28),Charsets.UTF_8))
        val prefs=root.getJSONObject("settings")
        val settings=safeSettings(prefs.keys().asSequence().associateWith{prefs.get(it) as String})
        val chats=root.getJSONArray("chats")
        require(chats.length()<=1000)
        var total=0
        return Snapshot(settings,List(chats.length()){i->
            val rows=chats.getJSONArray(i)
            total+=rows.length()
            require(total<=50000)
            List(rows.length()){clean(rows.getJSONObject(it))}
        })
    }
}

internal fun limitedRead(input:InputStream,max:Int):ByteArray{
    val out=ByteArrayOutputStream()
    val buf=ByteArray(16384)
    while(true){
        val n=input.read(buf)
        if(n<0)break
        require(out.size()+n<=max){"File too large"}
        out.write(buf,0,n)
    }
    return out.toByteArray()
}

internal fun newSession()="mobile-"+java.util.UUID.randomUUID()

internal fun mergeChats(existing:List<List<JSONObject>>,incoming:List<List<JSONObject>>):Map<String,List<JSONObject>>{
    fun signature(chat:List<JSONObject>)=chat.map{it.getString("role") to it.getString("content")}
    val seen=existing.map(::signature).toMutableSet()
    return incoming.filter{it.isNotEmpty() && seen.add(signature(it))}.associateBy{newSession()}
}


internal fun withoutLine(history:List<JSONObject>,index:Int)=history.filterIndexed{i,_->i!=index}

internal fun deleteSessions(c:Config,keys:List<String>,all:Boolean):Pair<Config,List<String>>{
    val deleted=if(all)keys.filter{it.startsWith("mobile-")} else listOf(c.v("session"))
    val remaining=if(all)"" else c.v("archive").split(",").filter{it.isNotBlank() && it !in deleted}.joinToString(",")
    return (c+("session" to newSession())+("archive" to remaining)) to deleted
}
