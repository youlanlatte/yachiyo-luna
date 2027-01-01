# Yachiyo Luna Android 0.9.6

月见八千代的非官方 Android 桌宠。用 Kotlin 和 Jetpack Compose 实现交互界面，在 WebView 中通过 Three.js 和 three-vrm 显示用户导入的角色。

**公开版资源范围**　请自备有使用权的 VRM。演示中的专属音色和私人定制大语言模型（LLM）不随公开源码及 CI 调试包分发。未经作者同意，任何个人或组织均不得将该私人 LLM 用于商业用途。此声明仅针对该模型。

## 从这里开始

1. 在 Android Studio 打开 [apps/android](./)。使用 JDK 17、Android SDK 35 和 Build Tools 35.0.0。最低系统版本为 Android 8.0。
2. 连接网络，等待 Gradle 同步并运行 app。首次构建会下载语音识别依赖，版本、文件名和 SHA-256 固定在 [dependencies.gradle](dependencies.gradle)。
3. 首次启动按设备配置完成引导，选择可用的联网智能体。可以先跳过授权。打开「设置 → 舞台」，导入自己有权使用的 VRM 或包含该模型的 ZIP。
4. 轻触舞台后点「输入」或「对话」。打字无需麦克风。语音识别默认可选离线普通话，日语可使用系统识别或导入兼容的 SenseVoice ZIP。

| 功能 | 默认构建 | 自备本地资源 |
| --- | --- | --- |
| 3D 角色 | 支持导入 VRM，动作与表情效果取决于骨骼、表情绑定和模型权重 | 可预装模型与预览图 |
| 对话 | 兼容接口、Gateway 等联网路径 | 可选 LiteV3B 和 ARM64 JNI |
| 识别 | 内置普通话 Zipformer，也可选系统识别 | 可导入兼容模型 |
| 日语语音 | 可显示文字和双语字幕，不含专属发声模块 | 可接入 HayaKoe、Open JTalk 和 120 条待机语音 |

在输入框单独发送 `#比耶`、`#拂袖` 或 `#分身` 预览动作。在「互动」里设置主动搭话和打断灵敏度。在「历史」里切换会话、开启临时会话或导出加密备份。悬浮模式需要系统授权。

## 构建和测试

在仓库根目录运行。Windows 使用 `gradlew.bat`。Node.js 用于动作测试，Python 3.11 或更高版本用于检查发布内容。

```sh
node --test apps/android/app/src/test/gestures.test.cjs
cd apps/android
./gradlew testDebugUnitTest assembleDebug
cd ../..
python apps/android/scripts/check_public.py apps/android/app/build/outputs/apk/debug/app-debug.apk
```

Gradle Wrapper 固定在 8.9。公开构建可在 [GitHub Actions](../../.github/workflows/android.yml) 运行。依赖缓存默认位于 Gradle 用户目录下的 `caches/luna/v1`，可将 `LUNA_DEPENDENCY_CACHE` 指向外部绝对路径。完整缓存就绪后可用 `--offline` 构建。外部服务和专用模型测试按环境跳过。

## 可选离线构建

仅在本机使用获准的资源。将专用文件放在仓库以外。普通构建不会扫描桌面或自动搜索模型。

- `-PlunaResources` 指向包含 `haya.sha256`、`haya-ja.zip`、`idle/`、`jni/arm64-v8a/libluna_jtalk.so` 及可选 `rest.png` 的外部目录。`-PlunaVrm` 指向 VRM 文件。两者使用绝对路径。
- 若使用本地对话，同时传入 `-PlunaModel` 指向兼容的 v25 Q5_K_M GGUF，`-PlunaLib` 指向包含 `arm64-v8a/libluna_llm.so` 的目录。JNI 源码见 [cpp](app/src/main/cpp)，配置 CMake 时指定 `LLAMA_SOURCE`。
- 本地资源构建输出在资源目录的 `android-build/`。语音工具见 [tools](tools)，只适用于匹配的导出格式。构建时不会训练或获取角色音色。
- 不向 CI 添加模型、密钥、登录信息、会话备份或签名。将数据发送到外部服务前，请确认数据范围和服务设置。项目中的非官方登录适配可能触发服务限制。

来源与授权范围见 [NOTICE.md](NOTICE.md)。本项目与原作制作方无隶属关系。
