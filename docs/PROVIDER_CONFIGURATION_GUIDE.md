# Provider 配置指南

本文说明 `Yachiyo Luna` 当前系统中 provider 的真实配置方式、字段约束、推荐写法，以及图形化配置页面的使用边界。

## 1. 适用范围

文本 Provider 使用 `openai_compatible` 配置，并通过 `protocol` 选择协议。旧 `tts_dashscope` 条目仅为用户配置兼容保留。语音输入在 Config v2 的 ASR 页独立配置。

文本模型可在现有 Provider 配置项下设置 `protocol: responses`。此时 `base_url` 填 API 根地址（例如 `https://api.openai.com/v1`），适配器会追加 `/responses`。可选的 `reasoning_effort: medium` 会映射到 Responses 的 `reasoning.effort`，可用取值取决于模型。省略 `protocol` 或设置 `chat_completions` 均使用原有 Chat Completions 接口。

### Anthropic Messages

在现有文本 Provider 下设置以下字段，并将 `active_provider` 指向该配置项。

```yaml
type: openai_compatible
protocol: anthropic_messages
base_url: https://api.anthropic.com/v1
model: claude-sonnet-4-6
api_key_env: ANTHROPIC_API_KEY
reasoning_effort: medium
```

自定义 Base URL 可以包含代理路径。以 `/v1` 结尾时追加 `/messages`，否则追加 `/v1/messages`。密钥沿用现有环境变量和内联配置规则，通过 `x-api-key` 发送。

`reasoning_effort` 可省略。已识别的自适应思考模型接收支持的 `output_config.effort`。已识别的旧版扩展思考模型将 `low`、`medium` 和 `high` 映射为 1024、2048 和 4096 token 的思考预算。未知模型及不支持的配置值使用服务端默认行为。签名和思考块仅用于同一 Reasoner 实例内的工具往返。

### Google Gemini

在现有文本 Provider 下设置以下字段，并将 `active_provider` 指向该配置项。

```yaml
type: openai_compatible
protocol: gemini
base_url: https://generativelanguage.googleapis.com/v1beta
model: gemini-3.1-pro-preview
api_key_env: GEMINI_API_KEY
reasoning_effort: medium
```

Base URL 支持自定义代理路径。若末尾没有 API 版本，适配器会追加 `/v1beta`。模型名可带 `models/` 前缀。密钥通过 `x-goog-api-key` 请求头发送。图片通过现有内联 Base64 data URL 输入。

已识别的 Gemini 3/4 模型按各自支持的级别发送 `thinkingLevel`。Gemini 2.5 Pro、Flash 和 Flash-Lite 将 `low`、`medium`、`high` 映射为 1024、4096、8192 token 的 `thinkingBudget`。未知模型或不支持的级别使用服务端默认设置。

工具调用等待完整响应和 `STOP`，随后进行整批校验。思考签名仅在同一 Reasoner、模型和会话的内存消息链内回传。成功结果保留服务端返回的 `usageMetadata`。适配器支持常规完整函数参数和内联图片。

### 厂商预设与模型能力

```yaml
active_provider: qwen-cn
providers:
  qwen-cn:
    preset: qwen
    region: cn
    model: qwen-plus
    model_capabilities:
      qwen-plus:
        streaming: true
```

| 预设 | 默认协议 | 可选区域 |
| --- | --- | --- |
| `openai` | Chat Completions | `intl` |
| `anthropic` | Anthropic Messages | `intl` |
| `gemini` | Gemini | `intl` |
| `deepseek` | Chat Completions | `intl` |
| `qwen`、`kimi`、`glm`、`minimax`、`stepfun` | Chat Completions | `intl`、`cn` |
| `doubao` | Chat Completions | `cn`、`intl`（BytePlus） |
| `openrouter` | Chat Completions | `intl` |
| `xai` | Chat Completions | `intl`、`us` |

可以覆盖预设的 `base_url`、`protocol`、`api_key_env`，也可继续直接配置自定义 Provider。区域切换时请使用该地区签发的密钥。通过 `GET /api/config/providers/presets` 查看默认地址、环境变量名和认证请求头。切换 `active_provider` 或 `model` 并保存后，下一次运行使用新配置。

`GET /api/config/providers/models?provider=qwen-cn` 查询指定已配置 Provider 的模型目录，省略参数时使用当前 Provider。目录不可用时返回 `source: manual` 和已配置的模型。可以直接填写模型 ID（例如账号专用的推理接入点）。目录查询不改写配置。

可在 `model_capabilities` 按模型 ID 声明布尔值 `vision`、`tool_calling`、`streaming` 和 `reasoning`。设为 `false` 时分别拒绝图片输入、省略工具声明、改用非流式和省略推理强度。预设的 Chat Completions 模型需要声明 `reasoning: true` 才发送已配置的 `reasoning_effort`。原有手动 Provider 沿用既有默认行为。模型目录可展示 OpenRouter 返回的能力信息，运行时使用保存的声明。

### 连接测试与密钥存储

在 Provider 配置页保存后点 **Test Saved Provider**，再次点击可取消。也可向 `POST /api/config/providers/test` 提交 `{"provider":"配置项名称"}`。测试仅读取模型目录，报告目录可达、模型是否列出，以及可识别的认证、限流、余额、网络、超时或取消状态。模型目录可能公开或不完整，成功时推理能力和鉴权成功仍为未验证。测试不会调用生成接口。余额和密钥错误只能按服务端提供的状态或机器可读错误码识别。

桌面内置 Gateway 通过私有父子进程 IPC 使用 Electron 主进程的 `safeStorage`。配置页可录入新密钥，也可点 **Migrate Stored Keys** 迁移旧 YAML 中的明文。迁移会先验证加解密，再替换整个配置文件。系统加密不可用、Linux 仅提供 `basic_text`、端点未授权或配置发生并发变更时，迁移失败并保留原文件。独立 Node Gateway 可继续使用 `api_key_env`。配置读取和 YAML 导出提供脱敏内容，旧配置 Git 历史不会自动清除。

官方预设地址已允许访问。自定义 Base URL 需由启动 Gateway 的用户在 `YACHIYO_PROVIDER_ALLOWED_ORIGINS` 显式允许，使用逗号分隔的精确 origin，例如 `https://proxy.example.org,http://127.0.0.1:4100`。代理须使用 HTTPS，本机回环可以使用 HTTP。更换密钥绑定的 Provider 名称、协议或完整 Base URL 时需重新录入密钥。环境变量密钥继续由运行环境提供。

## 2. 生效配置文件在哪里

默认情况下，系统实际读取的不是仓库里的模板，而是运行时目录下的配置文件：

- `~/yachiyo/config/providers.yaml`

如果设置了环境变量 `YACHIYO_HOME`，则实际路径会变成：

- `$YACHIYO_HOME/config/providers.yaml`

也就是说：

- 仓库里的 `config/providers.yaml` 更像模板或样例
- 真正生效的是运行时目录里的 `providers.yaml`

## 3. 配置文件结构

标准结构如下：

```yaml
active_provider: qwen35_plus

providers:
  qwen35_plus:
    type: openai_compatible
    display_name: Qwen 3.5 Plus
    base_url: https://dashscope.aliyuncs.com/compatible-mode/v1
    model: qwen3.5-plus
    api_key_env: DASHSCOPE_API_KEY
    timeout_ms: 20000

  openai:
    type: openai_compatible
    display_name: OpenAI
    base_url: https://api.openai.com/v1
    model: gpt-4o-mini
    api_key_env: OPENAI_API_KEY
    timeout_ms: 20000

```

## 4. `active_provider` 是什么

`active_provider` 只决定当前文本模型默认使用哪个 provider。

例如：

```yaml
active_provider: qwen35_plus
```

表示 Runtime 会把 `qwen35_plus` 作为当前 LLM provider。

重要约束：

- `active_provider` 必须指向 `providers` 里已存在的 key
- 在当前系统里，它应该指向一个 `openai_compatible` provider
- 不要把 `active_provider` 指到 `tts_dashscope` 类型上

原因是当前 LLM manager 读取 `active_provider` 时，要求目标 provider 具备：

- `base_url`
- `model`
- `api_key` 或 `api_key_env`

而 `tts_dashscope` 主要字段是 `tts_model` 和 `tts_voice`，不是给文本推理链路用的。

## 5. 文本模型 provider 配置

### 5.1 必填字段

`type: openai_compatible` 时，至少需要：

- `type`
- `base_url`
- `model`
- `api_key` 或 `api_key_env`

推荐同时配置：

- `display_name`
- `timeout_ms`

可选增强字段：

- `max_retries`
- `retry_delay_ms`

示例：

```yaml
qwen35_plus:
  type: openai_compatible
  display_name: Qwen 3.5 Plus
  base_url: https://dashscope.aliyuncs.com/compatible-mode/v1
  model: qwen3.5-plus
  api_key_env: DASHSCOPE_API_KEY
  timeout_ms: 20000
  max_retries: 2
  retry_delay_ms: 300
```

### 5.2 当前系统如何消费这些字段

当前 LLM provider manager 实际消费的核心字段是：

- `base_url`
- `model`
- `api_key` / `api_key_env`
- `timeout_ms`
- `max_retries`
- `retry_delay_ms`

也就是说，provider 里就算还有其他扩展字段，只有对应适配器显式读取了，才会生效。

## 6. 历史语音配置

语音输出已退役。原 `tts.json`、Qwen 配置、密钥及模型可以留在原位置。桌面和 Gateway 使用 ASR 完成语音输入，聊天回复使用文字。

## 8. `api_key` 和 `api_key_env` 怎么选

系统允许两种方式：

- 直接写 `api_key`
- 写 `api_key_env`，运行时从环境变量读取

推荐优先使用环境变量：

```yaml
api_key_env: DASHSCOPE_API_KEY
```

不推荐把真实密钥直接写进仓库里的配置文件，原因很直接：

- 容易进 Git 历史
- 容易被误传
- 更难切换环境

本地 shell 示例：

```bash
export DASHSCOPE_API_KEY="your_key_here"
export OPENAI_API_KEY="your_key_here"
```

## 9. 图形化配置页面怎么用

当前 Gateway 提供以下配置入口：

- `/config.html`
- `/api/config/providers/config`
- `/api/config/providers/raw`

图形化页面支持两种编辑模式：

1. Graph Config
2. Raw YAML

### 9.1 Graph Config 适合什么

Graph Config 主要适合维护 `openai_compatible` 类型的文本 provider。

它能编辑的核心字段是：

- provider key
- display name
- base_url
- model
- api_key_env / api_key
- timeout_ms

### Config v2

在 `/config-v2.html` 打开 Providers 管理文本模型。ASR 页配置麦克风与转写。Live2D 控制页管理动作权限和冷却时间。[桌面配置参考](modules/desktop-live2d/desktop-live2d-config-reference.md)

## 11. 保存后何时生效

当前配置保存后，会刷新 provider manager 的内部缓存。

可以理解为：

- 后续请求会读取新配置
- 新会话会使用新配置
- 不需要重启整个项目才能让 provider 切换生效

但如果你改的是环境变量本身，而不是 YAML 文件，通常仍需要让运行进程重新加载环境。

## 12. 常见错误

### 12.1 `active_provider not found in providers`

原因：

- `active_provider` 指向了不存在的 key

修复：

- 确认 `active_provider` 名字和 `providers` 中的 key 完全一致

### 12.2 `provider xxx must define api_key or api_key_env`

原因：

- provider 没有配置密钥来源

修复：

- 增加 `api_key`
- 或增加 `api_key_env`

### 12.3 `provider xxx must define model`

原因：

- `openai_compatible` provider 缺少 `model`

修复：

- 补充 `model`

### 12.5 文本模型突然不可用

优先排查：

- `active_provider` 是否错误切到了 TTS provider
- `base_url` 是否写错
- `api_key_env` 对应的环境变量是否真的存在
- Graph Config 是否误覆盖了原有 YAML

## 13. 维护

使用文本模型作为 `active_provider`。保存后可在 Config v2 查看连接状态和密钥存储状态。

## 套餐与余额

在「设置 → 套餐与余额」或「用量统计 → 额度与余额」进入。DeepSeek 需要先在「模型连接」保存官方预设或使用官方地址的兼容连接。选择已保存的连接，点击「查询余额」后才会调用 [DeepSeek 官方余额接口](https://api-docs.deepseek.com/api/get-user-balance/)。支持官方根地址及 /v1，密钥仅在网关端使用，不向自定义中转地址发送余额查询。

Claude 的个人套餐使用量请在 [官方用量页](https://claude.ai/settings/usage) 查看。遵循 [Anthropic 凭据使用要求](https://code.claude.com/docs/en/legal-and-compliance)，应用不接管 Claude.ai 登录或读取订阅凭据。Claude Code 本地 Token 统计与订阅剩余额度分别展示。
