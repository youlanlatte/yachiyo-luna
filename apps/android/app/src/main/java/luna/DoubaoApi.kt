package luna

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.TimeUnit

data class DoubaoModel(
    val name: String,
    val key: String,
    val work: Boolean,
    val modeId: String,
    val memoryProfile: String = "",
    val totalWindow: String = "",
    val display: String = name,
    val description: String = ""
)

/**
 * In-app port of doubao2api's upstream protocol. It talks directly to
 * https://www.doubao.com/chat/completion using cookies captured from the in-app
 * WebView login, so there is no local HTTP server and no PC dependency.
 */
object DoubaoApi {
    const val BASE = "https://www.doubao.com"
    private const val BOT_ID = "7338286299411103781"
    private const val PC_VERSION = "2.38.8"
    private const val CHROMIUM_VERSION = "147.0.7727.149"
    private const val RUNTIME_VERSION = "3.41.2"
    private const val UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/$CHROMIUM_VERSION Safari/537.36 SamanthaDoubao/$PC_VERSION"

    private val REQUIRED_COOKIES = listOf(
        "sessionid", "sessionid_ss", "sid_tt", "sid_guard",
        "uid_tt", "uid_tt_ss", "ttwid", "passport_csrf_token"
    )

    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(180, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    val CATALOG = listOf(
        DoubaoModel("doubao-fast", "0", false, "1", display = "豆包 快速", description = "快速对话"),
        DoubaoModel("doubao-expert", "3", false, "1", display = "豆包 专家", description = "专家模式"),
        DoubaoModel("auto", "9", true, "3", "256k", "256000", "自动", "工作模式·自动"),
        DoubaoModel("doubao-2.1-lite", "seed-lite-7b", true, "3", "256k", "256000", "豆包 2.1 Lite", "轻量"),
        DoubaoModel("doubao-2.1-pro", "5", true, "3", "256k", "256000", "豆包 2.1 Pro", "工作模式"),
        DoubaoModel("deepseek-v4-flash", "person-deepseek-v4-1-flash-261017", true, "3", "300k_230", "300000", "DeepSeek V4.1 Flash", "推荐"),
        DoubaoModel("deepseek-v4-pro", "person-deepseek-v4-pro-ga-260813", true, "3", "300k_230", "300000", "DeepSeek V4 Pro", "深度推理"),
        DoubaoModel("kimi-k3", "person-kimi-k3-261111", true, "3", "300k_230", "300000", "Kimi K3", "长文本"),
        DoubaoModel("kimi-k3.1-pro", "person-kimi-k3-1-pro-261111", true, "3", "300k_230", "300000", "Kimi K3.1 Pro", "长文本"),
        DoubaoModel("kimi-k3.1-pro-fast", "person-kimi-k3-1-pro-highspeed-261111", true, "3", "300k_230", "300000", "Kimi K3.1 Pro 高速", "高速"),
        DoubaoModel("glm-5.3", "person-glm-5-3-261111", true, "3", "300k_230", "300000", "GLM 5.3", "通用"),
        DoubaoModel("glm-5.3-flash", "person-glm-5-3-flash-261111", true, "3", "300k_230", "300000", "GLM 5.3 Flash", "极速")
    )

    fun models(): List<ApiModel> = CATALOG.map { ApiModel(it.name, it.display) }

    fun resolveModel(name: String): DoubaoModel {
        val raw = name.trim()
        return CATALOG.firstOrNull { it.name == raw }
            ?: CATALOG.firstOrNull { it.key == raw }
            ?: CATALOG.firstOrNull { it.name == "deepseek-v4-flash" }
            ?: CATALOG.first()
    }

    private fun parseCookies(cookie: String): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for (part in cookie.split(';')) {
            val p = part.trim()
            val i = p.indexOf('=')
            if (i <= 0) continue
            val name = p.substring(0, i).trim()
            val value = p.substring(i + 1).trim()
            if (name.isNotEmpty() && value.isNotEmpty()) out[name] = value
        }
        return out
    }

    fun missingCookies(cookie: String): List<String> {
        val map = parseCookies(cookie)
        return REQUIRED_COOKIES.filter { map[it].isNullOrBlank() }
    }

    fun loggedIn(cookie: String): Boolean = cookie.isNotBlank() && missingCookies(cookie).isEmpty()

    private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun buildQuery(device: String, web: String): String {
        val pairs = listOf(
            "aid" to "582478", "real_aid" to "582478", "channel" to "win",
            "chromium_version" to CHROMIUM_VERSION, "client_platform" to "pc_client",
            "device_id" to device, "device_platform" to "web",
            "doubao_device_platform" to "desktop", "doubao_pc_version" to PC_VERSION,
            "fp" to "verify_$device", "language" to "zh", "pc_version" to PC_VERSION,
            "pkg_type" to "release_version", "region" to "CN", "runtime" to "web",
            "runtime_version" to RUNTIME_VERSION, "samantha_web" to "1",
            "sys_region" to "CN", "tea_uuid" to device, "tz_name" to "Asia/Shanghai",
            "use-olympus-account" to "1", "version_code" to "20800",
            "web_id" to web, "web_platform" to "desktop", "web_tab_id" to UUID.randomUUID().toString()
        )
        return pairs.joinToString("&") { "${enc(it.first)}=${enc(it.second)}" }
    }

    private fun textFromBlocks(blocks: JSONArray?): List<String> {
        val out = ArrayList<String>()
        if (blocks == null) return out
        for (i in 0 until blocks.length()) {
            val block = blocks.optJSONObject(i) ?: continue
            if (block.optInt("block_type", -1) != 10000) continue
            val content = block.optJSONObject("content") ?: continue
            val textBlock = content.optJSONObject("text_block") ?: continue
            if (textBlock.isNull("text")) continue
            val text = textBlock.optString("text", "")
            if (text.isNotEmpty() && text != "null") out.add(text)
        }
        return out
    }

    private fun compact(o: JSONObject): String = o.toString()

    private fun buildBody(text: String, spec: DoubaoModel, device: String): JSONObject {
        val now = System.currentTimeMillis()
        val localConv = "local_" + (now * 1000)
        val messageId = UUID.randomUUID().toString()
        val block = JSONObject()
            .put("block_type", 10000)
            .put("content", JSONObject()
                .put("text_block", JSONObject()
                    .put("text", text).put("icon_url", "").put("icon_url_dark", "").put("summary", ""))
                .put("pc_event_block", ""))
            .put("block_id", UUID.randomUUID().toString())
            .put("parent_id", "")
            .put("meta_info", JSONArray())
            .put("append_fields", JSONArray())

        val permissions = JSONArray()
            .put(JSONObject().put("permission_name", "ACCESS_COARSE_LOCATION").put("status", 1))
            .put(JSONObject().put("permission_name", "ACCESS_FINE_LOCATION").put("status", 1))
            .put(JSONObject().put("permission_name", "ACCESS_BACKGROUND_LOCATION").put("status", 1))
        val clientMeta = JSONObject()
            .put("local_conversation_id", localConv)
            .put("conversation_id", "")
            .put("bot_id", BOT_ID)
            .put("last_section_id", "")
            .put("last_message_index", JSONObject.NULL)
            .put("local_permissions", permissions)
        val messages = JSONArray().put(JSONObject()
            .put("local_message_id", messageId)
            .put("content_block", JSONArray().put(block))
            .put("message_status", 0))
        val body = JSONObject().put("client_meta", clientMeta).put("messages", messages)

        val deepThink = if (spec.work) 10001 else 0
        val option = JSONObject()
            .put("create_time_ms", now)
            .put("answer_with_suggest", false)
            .put("agent_mode", if (spec.work) 1 else 2)
            .put("need_deep_think", deepThink)
            .put("unique_key", UUID.randomUUID().toString())
            .put("start_seq", 0)
            .put("need_create_conversation", true)
            .put("conversation_init_option", JSONObject().put("need_ack_conversation", true))
            .put("sse_recv_event_options", JSONObject().put("support_chunk_delta", true))
            .put("support_lazy_fetch_stream", true)
            .put("is_old_user", true)
            .put("message_storage_type", 0)
            .put("conversation_mode", if (spec.work) 2 else 1)

        val taskParam = JSONObject()
            .put("runtime_type", 2)
            .put("sandbox_auth_type", 1)
            .put("device_name", "")
            .put("folder_name", "")
            .put("local_app_id", "582478")
            .put("local_device_id", device)
            .put("workspace", "")
        val initExt = JSONObject()
            .put("model_item_key", spec.key)
            .put("reasoning_effort", "3")
            .put("mode_id", spec.modeId)
            .put("agent_task_param", compact(taskParam))
        option.put("conversation_init_ext", initExt)

        option.put("model_config", JSONObject()
            .put("model_item_key", spec.key)
            .put("model_extra_params", JSONObject()
                .put("memory_profile", spec.memoryProfile)
                .put("total_window_size", spec.totalWindow))
            .put("reasoning_effort", 3))
        option.put("aggregate_params", JSONObject()
            .put("mention_skill_list", "[]")
            .put("mention_plugin_list", "[]")
            .put("mention_ext", "[{}]")
            .put("conversation_mode", (if (spec.work) 2 else 1).toString())
            .put("mode_id", spec.modeId)
            .put("model_item_key", spec.key)
            .put("agent_mode", (if (spec.work) 1 else 2).toString())
            .put("reasoning_effort", "3")
            .put("provider_id", ""))

        if (spec.work) {
            val clientOption = JSONObject()
                .put("enable_sandbox", false)
                .put("os", "Windows")
                .put("shared_folder_path", JSONArray())
                .put("agent_workspace", JSONObject().put("agent_workspace", "").put("local_skill_paths", JSONArray()))
                .put("client_env_id", UUID.randomUUID().toString())
                .put("sandbox_id", "sandbox-" + UUID.randomUUID().toString())
                .put("sandbox_auth_type", 1)
            val taskInput = JSONObject()
                .put("agents_md", JSONObject().put("files", JSONArray()).put("state", 2))
                .put("schema_version", 1)
                .put("home_dir", "")
                .put("project_context", JSONObject())
                .put("localConnectors", JSONArray())
            val generalTaskParam = JSONObject()
                .put("action", 0)
                .put("thread_local_message_id", JSONArray().put(messageId))
                .put("client_option", clientOption)
                .put("runtime_type", 2)
                .put("agent_task_param", taskParam)
                .put("agent_task_param_change", JSONObject()
                    .put("runtime_changed", false)
                    .put("device_changed", false)
                    .put("sandbox_auth_type_changed", false))
                .put("need_modify_conversation", false)
                .put("task_input_json", compact(taskInput))
            option.put("general_task_param", generalTaskParam)
            option.put("ext", JSONObject()
                .put("general_task_param", compact(generalTaskParam))
                .put("use_deep_think", deepThink.toString())
                .put("agent_mode", (if (spec.work) 1 else 2).toString())
                .put("is_finish", "1")
                .put("conversation_init_option", "{\"need_ack_conversation\":true}")
                .put("commerce_credit_config_enable", "0"))
        }

        body.put("option", option)
        body.put("user_context", JSONArray())
        if (!option.has("ext")) {
            body.put("ext", JSONObject().put("use_deep_think", deepThink.toString()).put("is_finish", "1"))
        }
        return body
    }

    private fun flatten(prompt: String, history: List<JSONObject>, input: String): String {
        val system = ArrayList<String>()
        val dialogue = ArrayList<Pair<String, String>>()
        if (prompt.isNotBlank()) system.add(prompt)
        for (m in history.takeLast(16)) {
            val role = m.optString("role", "user")
            val text = m.optString("content", "").trim()
            if (text.isBlank()) continue
            dialogue.add((if (role == "assistant") "助手" else "用户") to text)
        }
        val last = input.trim()
        if (dialogue.isEmpty()) {
            return if (system.isEmpty()) last else "系统：" + system.joinToString("\n") + "\n用户：" + last
        }
        val lines = ArrayList<String>()
        if (system.isNotEmpty()) lines.add("系统：" + system.joinToString("\n"))
        for ((role, text) in dialogue) lines.add("$role：$text")
        lines.add("用户：$last")
        return lines.joinToString("\n")
    }

    private fun httpError(code: Int, body: String): String {
        val snippet = body.trim().take(180)
        if (code == 401 || code == 403) return "豆包登录已失效，请重新登录"
        return "豆包接口 HTTP $code" + if (snippet.isNotBlank()) "：$snippet" else ""
    }

    private fun streamError(data: JSONObject, logId: String): String {
        val code = data.optString("error_code", "").ifBlank { data.optString("code", "") }
        val raw = data.optString("error_msg", "").ifBlank { data.optString("message", "豆包流式接口错误") }
        val msg = when (code) {
            "710012000" -> "豆包登录已失效，请重新登录"
            "710022004" -> "豆包风控要求验证，请打开登录页完成验证后重试"
            "710022002" -> "豆包接口限流，请稍后重试"
            else -> "豆包接口错误 $code：$raw"
        }
        return if (logId.isBlank()) msg else "$msg（logid $logId）"
    }

    private fun randomDigits(high: Long, span: Long) = (high + kotlin.random.Random.nextLong(span)).toString()

    fun newDeviceId(): String = randomDigits(100_000_000_000_000L, 900_000_000_000_000L)
    fun newWebId(): String = randomDigits(7_000_000_000_000_000_000L, 1_000_000_000_000_000_000L)

    fun chat(c: Config, prompt: String, history: List<JSONObject>, input: String): Flow<String> = flow {
        val cookie = c.v("dbCookie")
        val missing = missingCookies(cookie)
        if (missing.isNotEmpty()) throw IOException("请先登录豆包（缺少 Cookie：${missing.joinToString(", ")}）")
        val spec = resolveModel(c.v("dbModel"))
        val device = c.v("dbDevice").ifBlank { newDeviceId() }
        val web = c.v("dbWeb").ifBlank { newWebId() }
        val text = flatten(prompt, history, input)
        val url = "$BASE/chat/completion?${buildQuery(device, web)}"
        val payload = buildBody(text, spec, device)
        val req = Request.Builder()
            .url(url)
            .header("content-type", "application/json")
            .header("agw-js-conv", "str")
            .header("user-agent", UA)
            .header("accept", "*/*")
            .header("accept-encoding", "identity")
            .header("accept-language", "zh-CN,zh;q=0.9")
            .header("origin", BASE)
            .header("referer", "$BASE/")
            .header("cookie", cookie)
            .header("priority", "u=1, i")
            .post(payload.toString().toRequestBody(jsonType))
            .build()
        val call = http.newCall(req)
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) {
                    throw IOException(httpError(response.code, response.body?.string().orEmpty()))
                }
                val body = response.body ?: throw IOException("豆包接口返回空响应")
                val logId = response.header("x-tt-logid").orEmpty()
                val source = body.source()
                var event = ""
                val data = StringBuilder()
                var done = false
                while (!done) {
                    val line = source.readUtf8Line() ?: break
                    when {
                        line.isEmpty() -> {
                            if (event.isNotEmpty()) {
                                val raw = data.toString()
                                if (event == "STREAM_MSG_NOTIFY") {
                                    val obj = runCatching { JSONObject(raw) }.getOrNull()
                                    val content = obj?.optJSONObject("content")
                                    textFromBlocks(content?.optJSONArray("content_block")).forEach { emit(it) }
                                } else if (event == "CHUNK_DELTA") {
                                    val obj = runCatching { JSONObject(raw) }.getOrNull()
                                    val t = obj?.optString("text", "").orEmpty()
                                    if (t.isNotEmpty() && t != "null") emit(t)
                                } else if (event == "STREAM_CHUNK") {
                                    val obj = runCatching { JSONObject(raw) }.getOrNull()
                                    val ops = obj?.optJSONArray("patch_op")
                                    if (ops != null) for (i in 0 until ops.length()) {
                                        val op = ops.optJSONObject(i) ?: continue
                                        if (op.optInt("patch_object", -1) != 1) continue
                                        val value = op.optJSONObject("patch_value")
                                        textFromBlocks(value?.optJSONArray("content_block")).forEach { emit(it) }
                                    }
                                } else if (event == "SSE_REPLY_END") {
                                    val obj = runCatching { JSONObject(raw) }.getOrNull()
                                    if (obj?.optInt("end_type", 0) == 3) done = true
                                } else if (event == "STREAM_ERROR" || event == "gateway-error") {
                                    val obj = runCatching { JSONObject(raw) }.getOrNull() ?: JSONObject()
                                    throw IOException(streamError(obj, logId))
                                }
                            }
                            event = ""
                            data.setLength(0)
                        }
                        line.startsWith(":") -> Unit
                        line.startsWith("event:") -> event = line.substring(6).trim()
                        line.startsWith("data:") -> {
                            if (data.isNotEmpty()) data.append('\n')
                            data.append(line.substring(5).trim())
                        }
                    }
                }
            }
        } finally {
            call.cancel()
        }
    }.flowOn(Dispatchers.IO)
}