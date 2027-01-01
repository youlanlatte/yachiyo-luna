package luna

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

/** In-app Doubao web login. Captures doubao.com cookies after login and returns them to Companion. */
class DoubaoLoginActivity : Activity() {
    private lateinit var web: WebView
    private val handler = Handler(Looper.getMainLooper())
    private var finished = false

    private val poll = object : Runnable {
        override fun run() {
            if (finished) return
            if (tryFinish(false)) return
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
        }
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(24, 16, 24, 16)
            setBackgroundColor(Color.rgb(245, 245, 248))
        }
        val hint = TextView(this).apply {
            text = "在下方登录豆包，登录完成后会自动读取 Cookie"
            textSize = 14f
            setTextColor(Color.rgb(40, 40, 48))
        }
        val done = Button(this).apply {
            text = "完成并读取"
            setOnClickListener { tryFinish(true) }
        }
        val cancel = Button(this).apply {
            text = "取消"
            setOnClickListener { finish() }
        }
        bar.addView(hint, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bar.addView(done)
        bar.addView(cancel)

        web = WebView(this)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        }
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(web, true)
        }
        web.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
                handler.removeCallbacks(poll)
                handler.postDelayed(poll, 800)
            }
        }
        web.loadUrl("https://www.doubao.com/chat/")

        root.addView(bar)
        root.addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        handler.postDelayed(poll, 1500)
    }

    private fun collectCookie(): String {
        val cm = CookieManager.getInstance()
        val urls = listOf(
            "https://www.doubao.com/",
            "https://www.doubao.com/chat/",
            "https://www.doubao.com/chat/completion",
            "https://www.doubao.com/passport/",
            "https://doubao.com/",
            "https://www.doubao.com/login"
        )
        val map = LinkedHashMap<String, String>()
        for (url in urls) {
            val cookie = cm.getCookie(url).orEmpty()
            for (part in cookie.split(';')) {
                val p = part.trim()
                val i = p.indexOf('=')
                if (i <= 0) continue
                val k = p.substring(0, i).trim()
                val v = p.substring(i + 1).trim()
                if (k.isNotEmpty() && v.isNotEmpty()) map[k] = v
            }
        }
        return map.entries.joinToString("; ") { it.key + "=" + it.value }
    }

    private fun tryFinish(manual: Boolean): Boolean {
        val cookie = collectCookie()
        if (DoubaoApi.loggedIn(cookie)) {
            finished = true
            handler.removeCallbacksAndMessages(null)
            setResult(RESULT_OK, Intent().putExtra("cookie", cookie))
            finish()
            return true
        }
        if (manual) {
            val missing = DoubaoApi.missingCookies(cookie)
            val msg = when {
                cookie.isBlank() -> "还没有读到豆包 Cookie，请先完成登录"
                missing.isNotEmpty() -> "登录态不完整，缺少：" + missing.joinToString(", ") + "。请确认已登录成功，或下拉刷新页面后再试"
                else -> "登录正在完成，请稍候再试"
            }
            Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
        }
        return false
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (this::web.isInitialized && web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        if (this::web.isInitialized) {
            web.stopLoading()
            web.destroy()
        }
        super.onDestroy()
    }
}