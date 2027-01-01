# Yachiyo Luna

## Android 0.9.6 · [源码与构建指南](apps/android/README.md)

[Android Studio 工程](apps/android/) · [构建与测试](https://github.com/youlanlatte/yachiyo-luna/actions/workflows/android.yml) · [第三方组件](apps/android/NOTICE.md)

Android 8.0+。支持导入 VRM、语音或文字对话、日中双语字幕、桌面悬浮窗和会话备份。公开构建需自备 VRM，不含专属音色和私人 LLM。

Bring your own VRM. The public Android build excludes the custom voice and language model.

Android 版は VRM をご用意ください。専用音声と非公開の言語モデルは含まれません。

## Windows 26.12.20 · VRM 3D + Pocket TTS JP

**月见八千代 · 月見 るなみ ヤチヨ**　｜　Windows x64

[简体中文](#zh-cn) · [English](#en) · [日本語](#ja)　｜　[下载 · Download · ダウンロード](https://github.com/youlanlatte/yachiyo-luna/releases/download/v26.12.20/Yachiyo-Luna-26.12.20-VRM-x64.exe)

**公开安装包需自备 VRM，日语语音包可选。** · Bring your own VRM and optional Japanese voice pack. · VRM は各自でご用意ください。日本語音声パックは任意です。

<details>
<summary>26.12.18 旧版快照 · Previous release · 旧バージョンの画面</summary>

<table>
  <tr>
    <td rowspan="2" width="56%"><a href="docs/previews/26.12.18/companion.jpg"><img src="docs/previews/26.12.18/companion.jpg" width="100%" alt="桌宠、快捷聊天与 Codex 用量面板 · Desktop companion, quick chat and Codex usage · デスクトップキャラクター、ミニチャット、Codex 使用状況"></a></td>
    <td width="44%"><a href="docs/previews/26.12.18/chat.jpg"><img src="docs/previews/26.12.18/chat.jpg" width="100%" alt="聊天窗口 · Chat window · チャット画面"></a></td>
  </tr>
  <tr>
    <td><a href="docs/previews/26.12.18/settings.jpg"><img src="docs/previews/26.12.18/settings.jpg" width="100%" alt="模型连接设置 · Model connection settings · モデル接続設定"></a></td>
  </tr>
</table>
</details>

<a id="zh-cn"></a>
## 简体中文

桌面角色已从 Live2D 切换为 VRM 3D。公开安装包不含私人角色、参考录音或训练后的音色。请仅使用获得许可的资源。

1. 将内嵌贴图的 VRM 放到 `%USERPROFILE%\yachiyo\models\avatar.vrm`，或用 `YACHIYO_VRM_PATH` 指定文件。已设置 `YACHIYO_HOME` 时，用该目录替代 `%USERPROFILE%\yachiyo`。
2. 需要日语朗读时，按[本机目录](#local-files)放好兼容的 ONNX 音色包和 Python 环境，再重启桌宠。资源齐全时默认启用。没有语音包也能聊天。
3. 在桌面快捷聊天顶部点「日语」或「语音」试听、开关朗读。角色会朗读回复中的日语短句，中文保留为文字。点击「停止」、开始录音或发送新消息均可打断。

**套餐默认启用**　首次设置优先显示 ChatGPT。本人完成授权并允许套餐调用后，八千代会沿用账号仍可用的上次套餐模型，或选择可用列表的第一项。可在授权前取消勾选。已有 API 连接保留，发送消息才会使用套餐额度。

**月读的八千代**　按[电影官网](https://www.cho-kaguyahime.com/?cid=1)和[Netflix 角色介绍](https://about.netflix.com/ja/news/cosmic-princess-kaguya-announcement)调整了角色提示词。日常聊天更轻快，遇到难题先给结论。桌面版附带默认人设，保留自定义人设，剧情备忘不进入对话。

**ChatGPT 套餐授权修复**　桌面版连接 OpenAI 时会沿用系统网络设置。登录时遇到 403 会区分网络拒绝和授权问题，回调页加载后会从地址栏移除一次性授权码。

**Open Yachiyo 现更名为 Yachiyo Luna。** 在角色脚下查看 Codex 的工作阶段和剩余额度，点中间打开用量面板，点左侧打开 Windows 版 ChatGPT。

- **对话**　聊天与设置共用一张插画，背景随浅色或深色主题调整。将鼠标移到最近对话上，点击删除并确认。长期记忆、工作区文件和用量统计会保留。
- **输入**　在「设置 → 语音输入」启用识别。默认按住 Alt+V 说话，松开后可修改转写文字，确认后发送。
- **账户**　在「设置 → 套餐与余额」单击打开 ChatGPT 授权页。保存官方 DeepSeek 连接后，可手动查询 API 余额。Claude 订阅用量在其官网查看。

**安装**　退出旧版，下载并运行上方 Windows x64 安装包。安装包未签名。快照中的连接状态和用量来自截图时的本机环境。额度未知时显示「—」。

<a id="en"></a>
## English

The desktop companion now uses a 3D VRM avatar. The installer excludes the private avatar, reference recording and trained voice. Use assets you have permission to use.

1. Save a self-contained VRM as `%USERPROFILE%\yachiyo\models\avatar.vrm` or set `YACHIYO_VRM_PATH`. If set, `YACHIYO_HOME` replaces `%USERPROFILE%\yachiyo`.
2. For optional Japanese speech, add a compatible ONNX pack and Python environment as shown [below](#local-files), then restart. Speech starts enabled when the files are present. Chat works without them.
3. Use **日语** or **语音** in desktop quick chat to preview or toggle local Japanese speech. Translations stay on screen. Press **停止**, record or send another message to interrupt playback.

**ChatGPT by default**　The setup wizard starts with ChatGPT. Once you grant plan access, Luna selects your last available plan model or the first visible model. You can opt out before sign-in. Saved API connections are retained. Sending messages uses your plan allowance.

**Yachiyo of Tsukuyomi**　The [film site](https://www.cho-kaguyahime.com/?cid=1) and [Netflix cast introduction](https://about.netflix.com/ja/news/cosmic-princess-kaguya-announcement) informed the new persona. The desktop app now bundles her conversational style, respects custom profiles and keeps spoiler notes out of the prompt.

**ChatGPT sign-in fix**　The desktop app now follows your system network settings when connecting to OpenAI. It distinguishes network blocks from authorization errors and removes the one-time code from the address bar once the callback page loads.

**Open Yachiyo is now Yachiyo Luna.** The capsule below the character shows the current Codex activity and remaining quota. Click the center for usage details or the left button to open ChatGPT for Windows.

- **Chat**　The chat and settings screens share an illustration that adapts to light and dark themes. Hover over a recent chat and confirm deletion to remove its history. Long-term memory, workspace files and usage statistics are retained.
- **Voice input**　Enable speech recognition in Settings. Hold Alt+V to speak, then review or edit the transcript before sending.
- **Accounts**　Open ChatGPT authorization with one click in Settings. Save an official DeepSeek connection to check your API balance on demand. View Claude subscription usage on the official Claude website.

**Install**　Quit the previous version and run the Windows x64 installer linked above. The installer is unsigned. The screenshots show connection status and usage at the time of capture. A dash means quota data is unavailable.

<a id="ja"></a>
## 日本語

デスクトップキャラクターを Live2D から 3D VRM に切り替えました。個人用のモデル、元音声、学習済みの声は公開版に含まれません。利用許諾のある素材をお使いください。

1. テクスチャを内蔵した VRM を `%USERPROFILE%\yachiyo\models\avatar.vrm` に置くか、`YACHIYO_VRM_PATH` で指定してください。`YACHIYO_HOME` を設定した場合はそちらが基準になります。
2. 読み上げを使う場合は、[下記の構成](#local-files)で互換 ONNX パックと Python 環境を用意して再起動してください。ファイルが揃うと初期状態で有効になります。音声なしでもチャットできます。
3. ミニチャット上部の「日语」または「语音」で試聴と切り替えができます。日本語の短い返答を読み上げ、翻訳は文字で表示します。「停止」、録音開始、新規送信で中断できます。

**ChatGPT プランを優先**　初期設定では ChatGPT を先に表示します。プランの利用を許可すると、前回のモデルが利用可能ならそのまま使い、それ以外は利用可能な一覧の先頭を選びます。認証前に自動切り替えをオフにできます。既存の API 設定は残ります。送信時にプランの利用枠を消費します。

**ツクヨミの月見ヤチヨ**　[映画公式サイト](https://www.cho-kaguyahime.com/?cid=1)と[Netflix のキャスト紹介](https://about.netflix.com/ja/news/cosmic-princess-kaguya-announcement)を参考に、会話の口調を調整しました。標準の人物設定を同梱し、独自の設定を優先します。ネタバレを含む制作メモはプロンプトから除外しました。

**ChatGPT 認証の修正**　デスクトップ版は OpenAI への接続にシステムのネットワーク設定を使用します。ネットワークによる接続拒否と認証エラーを区別し、認証ページの読み込み後にアドレスバーからワンタイム認証コードを取り除きます。

**Open Yachiyo は Yachiyo Luna に名称を変更しました。** キャラクターの足元には、Codex の作業状況と残りの利用枠が表示されます。中央をクリックすると使用量パネルが開き、左のボタンで Windows 版 ChatGPT を起動できます。

- **チャット**　チャットと設定画面に同じイラストを採用し、テーマに合わせて背景の明るさを調整しました。履歴にカーソルを合わせ、削除ボタンを押して確認すると、その会話を削除できます。長期記憶、作業ファイル、使用量の記録は残ります。
- **音声入力**　設定で音声認識を有効にし、Alt+V を押しながら話します。キーを離すと、認識結果を確認・修正してから送信できます。
- **アカウント**　設定からワンクリックで ChatGPT の認証画面を開けます。DeepSeek の公式接続を保存すると、必要なときに API 残高を確認できます。Claude の利用状況は公式サイトで確認してください。

**インストール**　旧バージョンを終了し、上記の Windows x64 用インストーラーを実行してください。インストーラーは未署名です。画像の接続状態と使用量は撮影時のものです。利用枠を取得できない場合は「—」と表示されます。

<a id="local-files"></a>
### 本机目录 · Local files · ローカルファイル

```text
%USERPROFILE%\yachiyo\
  models\avatar.vrm
  models\pocket-ja\
    step.onnx
    decoder.onnx
    vocab.tsv
    voice.bin
  pocket-ja-venv\Scripts\python.exe
```

[Pocket TTS JP](https://huggingface.co/takuma104/pocket-tts-ja) · CPU · 24 kHz · Python 3.11 · `numpy` + `onnxruntime` · 自定义解释器 / Python override / Python の指定　`YACHIYO_POCKET_PYTHON`

仅适用匹配的 ONNX 导出和音色文件。原始录音不能直接改名使用。<br>
Use a matching ONNX export and speaker embedding. Renaming a recording will not work.<br>
互換性のある ONNX と話者埋め込みが必要です。録音ファイルの名前を変えるだけでは使用できません。

---

**SHA-256** · `Yachiyo-Luna-26.12.20-VRM-x64.exe`

```text
0ef16caca370a01a94845640ce6f4226003d3115dca8e141fdd1e2de41733b24
```

[上游项目 · Upstream project · ベースプロジェクト](https://github.com/sdyzjx/open-yachiyo/tree/f2c065bd25527c89dea27405b931104c005e462d)
