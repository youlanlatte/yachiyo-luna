# Agent Gateway API

所有路径以 `/api/agent` 开头，使用本机 Gateway 的 Origin 和地址检查。返回 `{ ok, data }` 或错误码。Renderer 通过接口访问数据库与系统能力。

| 路径 | 用途 |
|---|---|
| GET `/status`、PUT `/settings` | 权限、预算、活动数与工具声明 |
| GET、POST `/tasks` | 任务列表、创建；POST 可提供手动 plan 和 `Idempotency-Key` |
| GET、DELETE `/tasks/:id` | 详情与记录；终态清理要求 `confirm: true` |
| POST `/tasks/:id/{plan,pause,resume,retry,cancel}` | 规划和任务操作 |
| GET `/approvals` | 待审任务 |
| POST `/tasks/:id/{approve,deny,revoke}` | 审批；approve 必须提交本次 `id` 和 `binding` |
| POST `/tasks/:id/suggest-memory` | 对已完成且有关联会话的任务创建记忆候选 |
| GET、POST `/schedules` | 查询和创建时间提醒 |
| GET、PATCH、DELETE `/schedules/:id` | 查询历史、修改、暂停与删除 |

复用 `/ws?activity=1` 的 `agent.activity` 事件。任务事件含计数、状态、时间与错误码。任务内容与预览经本机详情 API 读取。
