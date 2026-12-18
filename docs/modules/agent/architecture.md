# Desktop Agent 架构

`/agent.html` 从聊天、Config v2 和 Usage 进入。用户选择授权目录和目标后，可以提交手写计划或让当前 Provider 规划。聊天中的 `/agent` 显式创建任务，普通聊天走原 Runtime。

Agent Runtime 独立调度，复用 Provider Manager、Reasoner、ToolExecutor 的 schema 和策略中间件、Activity WebSocket 和已有 Memory/Live2D 接口。计划只接受 Agent Registry 中注册的工具。工具调用不依赖模型解释审批结果。

| 模块 | 内容 |
|---|---|
| [Agent Runtime](runtime.md) | 规划、预算、检查点和数据库 |
| [任务状态机](task-state.md) | 状态转移和重启恢复 |
| [审批安全](approval.md) | 审批绑定、文件边界和预览 |
| [工具注册表](registry.md) | 已实现工具、模式与范围 |
| [桌面集成](desktop.md) | Electron 和 Live2D |
| [工作流](workflow.md) | 顺序、分支、并行读取和验证 |
| [提醒计划](scheduler.md) | 时间、重复、错过及通知 |
| [Gateway API](api.md) | 路由、权限、参数和事件 |

长期记忆可按任务选择，仅用于已授权端点的规划。任务完成后可手动将项目进展提交为候选，沿用现有审批与范围规则。TTS 维持退役。

## Agent 生态

Gateway 的 MCP stdio Client 负责连接与发现。动态注册表将逐任务选用的工具交给现有 ToolExecutor，每次 MCP 操作沿用单次审批与检查点。声明式技能约束工具选择，模板执行创建新任务。MCP 调用单独统计。agent.sqlite v3 新增生态记录、MCP 审计和模板任务索引。

[客户端](../ecosystem/client.md) · [安全](../ecosystem/security.md) · [工具发现](../ecosystem/discovery.md) · [技能](../ecosystem/skills.md) · [插件](../ecosystem/plugins.md) · [工作流](../ecosystem/workflows.md)
