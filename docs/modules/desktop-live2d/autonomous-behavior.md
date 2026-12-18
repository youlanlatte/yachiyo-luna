# Live2D 自主行为

Config v2 → **自主行为**默认关闭。启用总开关后，可分别开启情绪、模型建议、自主动作、自主表情和待机。保存写入运行时 `desktop-live2d.json` 的 `behavior`。桌宠通常在一秒内收到更新，模型工具在下一次工具查询读取设置。

## 模型映射

在同一页面刷新诊断，复制当前模型名称以及动作和表情名称。按模型名称填写 JSON；每个状态的数组包含可选行为。动作同名时填写动作组。以下名称为占位符，需要换成自己的资源名称。

```json
{
  "模型名称": {
    "happy": [{"group":"动作组","motion":"动作名","expression":"表情名"}],
    "thinking": [{"expression":"表情名"}],
    "idle": [{"motion":"动作名一"},{"motion":"动作名二"}]
  }
}
```

情绪状态包括 neutral、happy、curious、surprised、concerned、thinking、focused、shy、sleepy。资源缺失时可继续使用映射中仍存在的动作或表情。没有可用映射的事件保留默认表现。

## 决策与执行

- Runtime Tool Pipeline 校验 `live2d_set_mood`，每轮最多一次。工具只接受情绪枚举及可选时长 500–15000 毫秒。桌面 RPC 校验当前 Session 和模型版本。原有四个动作工具沿用各自的控制开关。
- Gateway 将当前桌面 Session 的确认 Activity 状态传到底层。思考对应 thinking，生成和工具执行对应 focused，完成对应 happy，失败和限流对应 concerned。等待批准、录音与转写期间保留系统优先权。取消与会话切换回收临时行为。
- 渲染器的 Emotion State Manager 管理状态、来源、时间、有效期、优先级、Session、模型和使用的资源。Behavior Engine 根据映射决策，复用 Live2D 控制器和动作互斥锁。用户直接操作和系统关键状态优先，其次为明确请求、Runtime、模型建议、自主待机和模型默认 Idle。同级并发请求由先进入执行的请求占用，同一情绪受到去重与冷却约束。
- Idle Scheduler 每秒检查一次，仅在启用时存在。默认等待 60 秒，待机动作冷却 30 秒。空闲窗口按配置挑选动作，优先避开上一次动作，主动操作时交回控制。窗口关闭清理计时器和状态。
- 行为诊断通过同一 Config v2 页面查看。内存最多保留 48 条元数据和原因计数，可清空。诊断读取本机桌宠，不写 SQLite。情绪表示虚拟角色表现。历史记录表现状态、动作、表情、来源、时间和执行结果。

## Windows Shell 审批

已审批、需要 Shell 运算符的命令在 Windows 使用本机 Git Bash，优先读取 `YACHIYO_BASH_PATH` 绝对路径，或从系统安装记录与 Program Files 中查找。缺少 Git Bash 时报告配置错误。Linux 和 macOS 延用 `/bin/bash`。Git 的 `usr/bin` 加入进程 PATH 可供现有 Unix 命令测试使用。
