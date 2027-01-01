package luna;

import java.io.File;
import org.junit.Before;
import org.junit.Test;
import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

/** Desktop JNI fixtures from HayaKoe's clean_text and text_to_sep_kata, JP-Extra. */
public class HayaJapaneseTest {
    private HayaJapanese ja;

    @Before public void open() {
        String dir = System.getenv("LUNA_HAYA_DIR");
        assumeTrue(dir != null && System.getProperty("luna.jtalk.test") != null);
        ja = new HayaJapanese(new File(dir));
    }

    @Test public void nameAndAccent() {
        HayaJapanese.Result g = ja.process("ねぇ、彩葉？");
        assertEquals("ねぇ,いろは?", g.normalized);
        assertArrayEquals("_ n e e , i r o h a ? _".split(" "), g.phones);
        assertArrayEquals(new int[]{0,1,1,0,0,0,1,1,0,0,0,0}, g.tones);
        assertArrayEquals(new int[]{1,2,1,1,2,2,1,1,1}, g.word2ph);
    }

    @Test public void longVowelsAndRepeatedPunctuation() {
        HayaJapanese.Result g = ja.process("コーヒー飲む？？");
        assertEquals("コーヒー飲む??", g.normalized);
        assertArrayEquals("_ k o o h i i n o m u ? ? _".split(" "), g.phones);
        assertArrayEquals(new int[]{0,0,0,1,1,1,0,1,1,0,0,0,0,0}, g.tones);
        assertArrayEquals(new int[]{1,2,2,1,1,2,2,1,1,1}, g.word2ph);
    }

    @Test public void numbersAndLoanwords() {
        assertEquals("千円です.", ja.process("1,000円です。").normalized);
        assertEquals("それはブレックファーストだよ.", ja.process("それはbreakfastだよ。").normalized);
        assertThrows(IllegalArgumentException.class, () -> ja.process("✨"));
    }
}
