package luna

import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CancellationException
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class HayaEngineTest {
    @Test fun splitKeepsSentenceMarksAndUnicode() {
        assertEquals(5, HayaEngine.split("そうだ！？次。", 36))
        assertEquals(4, HayaEngine.split("あいう、えおかきくけこ", 7))
        assertEquals(4, HayaEngine.split("あい🌙えお", 3))
        assertEquals(3, HayaEngine.split("あ？？？？？？？", 3))
    }

    @Test fun hiddenRowsRepeatPerPhoneAndTranspose() {
        val input = HayaTokenizer.Input(longArrayOf(1, 20, 40, 2), 3)
        intArrayOf(3, 2, 0, 2).copyInto(input.repeats)
        val expanded = input.expand(floatArrayOf(1f,5f, 2f,6f, 3f,7f, 4f,8f), 2)
        assertArrayEquals(floatArrayOf(1f,1f,1f,2f,2f,4f,4f, 5f,5f,5f,6f,6f,8f,8f), expanded, 0f)
        assertThrows(IOException::class.java) { input.expand(floatArrayOf(1f), 2) }
    }

    @Test fun downsamplePreservesVoiceAndFiltersFrequenciesAboveNyquist() {
        // The 17 kHz component would alias to 7 kHz after naive 44.1 -> 24 kHz conversion.
        val samples = FloatArray(44100) {
            (.45 * sin(2 * PI * 440 * it / 44100) + .45 * sin(2 * PI * 17000 * it / 44100)).toFloat()
        }
        val pcm = HayaPcm.convert(samples)
        assertEquals(48000, pcm.size)
        val buf = ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN)
        val output = ShortArray(24000) { buf.short }
        assertEquals(0, output.first().toInt())
        assertEquals(0, output.last().toInt())
        assertTrue(output.all { abs(it.toInt()) <= 29190 })
        fun level(hz: Int) = abs((1200 until 22800).sumOf {
            output[it] * sin(2 * PI * hz * it / 24000)
        })
        assertTrue(level(440) > 1e8)
        assertTrue(level(7000) < level(440) * .001)
        assertThrows(IOException::class.java) { HayaPcm.convert(FloatArray(100)) }
        assertThrows(IOException::class.java) { HayaPcm.convert(floatArrayOf(Float.NaN, .5f)) }
    }

    @Test fun realJapaneseVoiceCancellationAndSessionReuse() {
        val path = System.getenv("LUNA_HAYA_DIR")
        assumeTrue(!path.isNullOrBlank() && !System.getenv("LUNA_HAYA_ORT").isNullOrBlank()
                && !System.getProperty("luna.jtalk.test").isNullOrBlank())
        val root = File(requireNotNull(path))
        val first = "こんばんは、月見ヤチヨです。"
        val g = HayaJapanese(root).process(first)
        val x = HayaTokenizer(root).encode(g)
        // Golden ids from this export's BertJapaneseTokenizer and JP-Extra front end.
        assertArrayEquals(longArrayOf(1,37,57,155,57,18,169,86,161,363,127,634,13,23,53,2), x.tokens)
        assertArrayEquals(intArrayOf(3,4,4,4,2,2,2,6,6,4,4,4,4,4,2,2), x.repeats)
        assertEquals(x.phones.size, x.repeats.sum())
        assertTrue(x.languages.indices.all { x.languages[it] == (it % 2).toLong() })
        assertTrue(x.tones.indices.all { if (it % 2 == 0) x.tones[it] == 0L else x.tones[it] in 6L..7L })
        HayaEngine(root).use { engine ->
            assertThrows(CancellationException::class.java) { engine.speakLine(first) { true } }
            assertThrows(IOException::class.java) { engine.speakLine("…！") { false } }
            assertThrows(IllegalArgumentException::class.java) { engine.speakLine(first, Float.NaN) { false } }
            val a = engine.speakLine(first) { false }
            val start = System.nanoTime()
            assertThrows(CancellationException::class.java) {
                engine.speakLine(first.repeat(4)) { System.nanoTime() - start >= 70_000_000L }
            }
            val b = engine.speakLine("今日はどんな一日だった？", 1.1f) { false }
            for (wave in listOf(a, b)) {
                assertTrue(wave.size in 12000..480000 && wave.size % 2 == 0)
                val samples = ByteBuffer.wrap(wave).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                var peak = 0
                while (samples.hasRemaining()) peak = maxOf(peak, abs(samples.get().toInt()))
                assertTrue(peak in 1000..29190)
            }
            assertFalse(a.contentEquals(b))
        }
    }
}
