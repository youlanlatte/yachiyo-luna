package luna

import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AvatarFileTest {
    @get:Rule val folder=TemporaryFolder()
    private fun glb(external:Boolean=false,modern:Boolean=false):ByteArray{
        val names=listOf("hips","head")+listOf("UpperArm","LowerArm","Hand","UpperLeg","LowerLeg","Foot").flatMap{listOf("left$it","right$it")}
        val bones=names.joinToString(","){"""{"bone":"$it"}"""}
        val image=if(external)"""{"uri":"https://example.org/a"}""" else """{"bufferView":0}"""
        val map=names.mapIndexed{i,name->""""$name":{"node":$i}"""}.joinToString(",")
        val extension=if(modern)""""VRMC_vrm":{"specVersion":"1.0","meta":{"name":"new"},"humanoid":{"humanBones":{$map}}}"""
            else """"VRM":{"meta":{"title":"test"},"humanoid":{"humanBones":[$bones]}}"""
        val json="""{"extensions":{$extension},"buffers":[{"byteLength":4}],"images":[$image],"meshes":[{}]}"""
        val bytes=json.padEnd((json.length+3)/4*4).toByteArray()
        val size=bytes.size+32
        return ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN).putInt(0x46546c67).putInt(2).putInt(size)
            .putInt(bytes.size).putInt(0x4e4f534a).put(bytes).putInt(4).putInt(0x004e4942).putInt(0).array()
    }
    private fun zip(vararg entries:String):ByteArray{
        val out=ByteArrayOutputStream()
        ZipOutputStream(out).use{z->entries.forEach{
            z.putNextEntry(ZipEntry(it));z.write(glb());z.closeEntry()
        }}
        return out.toByteArray()
    }
    @Test fun zipOnlyReadsOneModel(){
        val dir=folder.root
        assertEquals("test",AvatarFile.install(dir,zip("path/data.pmx","モデル/モデル.vrm","../junk").inputStream()))
        assertEquals(listOf("custom-ft.vrm"),dir.list()!!.toList())
        assertArrayEquals(glb(),AvatarFile.model(dir).readBytes())
    }
    @Test fun invalidInputKeepsPreviousModel(){
        val dir=folder.root
        AvatarFile.install(dir,glb().inputStream())
        for(bad in listOf(glb(true),glb().copyOf(45),zip("a.pmx"),zip("a.vrm","b.vrm"))){
            assertTrue(runCatching{AvatarFile.install(dir,bad.inputStream())}.isFailure)
            assertArrayEquals(glb(),AvatarFile.model(dir).readBytes())
            assertEquals(1,dir.list()!!.size)
        }
    }
    @Test fun replacementNeedsSuccessfulPreview(){
        val dir=folder.root
        AvatarFile.install(dir,glb().inputStream())
        val updated=glb(modern=true)
        assertEquals("new",AvatarFile.install(dir,updated.inputStream(),preview=true))
        assertArrayEquals(glb(),AvatarFile.model(dir).readBytes())
        AvatarFile.commit(dir)
        assertArrayEquals(updated,AvatarFile.model(dir).readBytes())
        assertFalse(AvatarFile.pending(dir).exists())
    }
    @Test fun optionalLocalArchive(){
        val path=System.getenv("LUNA_AVATAR_TEST")
        assumeTrue(!path.isNullOrBlank())
        val name=File(requireNotNull(path)).inputStream().use{AvatarFile.install(folder.root,it)}
        assertTrue(name.isNotBlank())
    }
}
