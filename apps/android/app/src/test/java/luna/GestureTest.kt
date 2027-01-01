package luna

import org.junit.Assert.assertEquals
import org.junit.Test

class GestureTest {
    @Test fun wideSleeveCues(){
        assertEquals("prayer",gestureFor("双手合十",""))
        assertEquals("cheer",gestureFor("请举起双手","谢谢你"))
        assertEquals("reach",gestureFor("reach for the stars",""))
        assertEquals("prayer",gestureFor("","ありがとう！"))
        assertEquals("cheer",gestureFor("","やったね"))
    }
    @Test fun conversationalRequests(){
        assertEquals("echo",gestureFor("可以表演分身吗","おはよう"))
        assertEquals("dance",gestureFor("踊ってみて",""))
        assertEquals("wave",gestureFor("Can you wave to me?",""))
        assertEquals("beat",gestureFor("给我打拍子",""))
    }
    @Test fun responsesAndBoundaries(){
        assertEquals("moon",gestureFor("","月明かりがきれいだね"))
        assertEquals("comfort",gestureFor("今天好累","お疲れさま！"))
        assertEquals("bashful",gestureFor("","ちょっと照れちゃう"))
        assertEquals("",gestureFor("不要跳舞","一起跳舞"))
        assertEquals("",gestureFor("","今日は晴れです"))
    }
}
