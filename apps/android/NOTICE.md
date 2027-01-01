# 资源与使用范围

这是非官方、非营利的同人学习项目。公开源码不包含电影片段、专用模型、录音、训练集或角色语音包。仓库不会为第三方作品、角色、程序及模型授予额外许可。

- [Yachiyo Luna](https://github.com/youlanlatte/yachiyo-luna/tree/a42a40a395aa14f57a4ff7f520b7095ac14aae62) 为原始项目，提供应用图标、角色设定资料和 Gateway 协议参考。人物介绍参考[作品官网](https://www.cho-kaguyahime.com/)。
- 角色舞台使用 Three.js 0.175.0、GLTFLoader 和 @pixiv/three-vrm 3.4.2。浏览器运行库位于 [assets](app/src/main/assets)，保留 [Three.js 许可](app/src/main/assets/three.LICENSE)和 [three-vrm 许可](app/src/main/assets/three-vrm.LICENSE)。
- 构建时下载 [sherpa-onnx Android 1.13.3](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v1.13.3)、[Zipformer 中文 14M INT8](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23) 和 [ONNX Runtime Android 1.24.3](https://github.com/microsoft/onnxruntime/blob/v1.24.3/LICENSE)。两个 Android 依赖中按 ABI 提供的 libonnxruntime.so 一致，打包时各选一份。
- 可选端侧对话通过 JNI 调用 [llama.cpp](https://github.com/ggml-org/llama.cpp)，保留[许可文本](app/src/main/assets/llama.LICENSE)。可选日语前端使用 Open JTalk 和 UTF-8 v1.11 词典，配套工具将 OPEN_JTALK_LICENSE 和 COPYING 放入本机构建的资源包。
- Gradle Wrapper 的脚本和启动器来自 [Gradle](https://github.com/gradle/gradle/tree/v8.9.0)，适用 Apache License 2.0。

发布应用或二次分发依赖前，请核对各自的授权范围。
