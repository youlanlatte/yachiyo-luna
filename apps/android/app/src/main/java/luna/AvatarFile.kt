package luna

import java.io.*
import java.nio.file.Files
import java.nio.file.StandardCopyOption.*
import java.util.zip.ZipFile
import org.json.JSONObject

/** Candidates are promoted only after WebGL has rendered their first frame. */
internal object AvatarFile {
    private const val LIMIT=128L*1024*1024
    fun model(dir:File)=File(dir,"custom-ft.vrm")
    fun pending(dir:File)=File(dir,"preview-ft.vrm")
    fun open(dir:File,preview:Boolean)=(if(preview)pending(dir) else model(dir)).inputStream()
    fun commit(dir:File){Files.move(pending(dir).toPath(),model(dir).toPath(),ATOMIC_MOVE,REPLACE_EXISTING)}

    private fun copy(input:InputStream,file:File)=file.outputStream().buffered().use{out->
        val buf=ByteArray(65536)
        var size=0L
        while(true){
            val n=input.read(buf)
            if(n<0)break
            size+=n
            require(size<=LIMIT)
            out.write(buf,0,n)
        }
    }

    private fun inspect(file:File):String=DataInputStream(file.inputStream().buffered()).use{src->
        fun int()=Integer.reverseBytes(src.readInt())
        require(int()==0x46546c67 && int()==2 && int().toLong()==file.length())
        val length=int()
        require(length in 4..(8*1024*1024) && int()==0x4e4f534a)
        val gltf=JSONObject(String(ByteArray(length).also{src.readFully(it)},Charsets.UTF_8))
        for(key in listOf("buffers","images")){
            val entries=gltf.optJSONArray(key)?:continue
            repeat(entries.length()){require(!entries.getJSONObject(it).has("uri"))}
        }
        val ext=gltf.getJSONObject("extensions")
        val vrm=ext.optJSONObject("VRMC_vrm")?:ext.getJSONObject("VRM")
        val humanoid=vrm.getJSONObject("humanoid")
        val bones=humanoid.optJSONObject("humanBones")?.keys()?.asSequence()?.toSet()
            ?: humanoid.getJSONArray("humanBones").let{list->(0 until list.length()).map{list.getJSONObject(it).getString("bone")}.toSet()}
        val limbs=listOf("UpperArm","LowerArm","Hand","UpperLeg","LowerLeg","Foot")
        require(bones.containsAll(listOf("hips","head")+limbs.flatMap{listOf("left$it","right$it")}))
        val meta=vrm.getJSONObject("meta")
        meta.optString("name",meta.optString("title","VRM")).take(50)
    }

    fun install(dir:File,input:InputStream,preview:Boolean=false):String {
        val tmp=File.createTempFile("vrm-", ".tmp",dir)
        val raw=File.createTempFile("glb-", ".tmp",dir)
        try {
            copy(input,tmp)
            val result=if(tmp.inputStream().use{it.read()}==80){
                ZipFile(tmp).use{z->
                    require(z.size() in 1..512)
                    val entry=z.entries().asSequence().single{!it.name.startsWith("__MACOSX/") && it.name.endsWith(".vrm",true)}
                    require(entry.size in 1..LIMIT)
                    z.getInputStream(entry).use{copy(it,raw)}
                }
                raw
            }else tmp
            val label=inspect(result)
            Files.move(result.toPath(),pending(dir).toPath(),ATOMIC_MOVE,REPLACE_EXISTING)
            if(!preview)commit(dir)
            return label
        }finally{tmp.delete();raw.delete()}
    }
}
