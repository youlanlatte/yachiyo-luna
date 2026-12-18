# Memory Gateway API

接口根路径 `/api/memory`，使用现有 Gateway 本机地址与 Origin 检查。响应形如 `{ "ok": true, "data": ... }`。管理入口由桌面或本机 Config v2 使用。

| 方法与路径 | 用途 |
|---|---|
| GET `/status` | 开关、加密可用性、表版本、用量和诊断 |
| PUT `/settings` | 通过 `config` 保存设置 |
| POST `/reset-settings` | 恢复默认设置 |
| PUT `/session-project` | 设置 `sessionId` 对应的 `project`，`null` 清除 |
| GET `/list` 或 `/search` | 支持 `q`、`category`、`sort`、`limit`、`offset` |
| GET `/:id` | 详情、修订号及最近版本 |
| POST 根路径 | 增加手动记忆 |
| PATCH `/:id` | 提交 `{ revision, draft }` 编辑 |
| POST `/confirm` | 提交 `{ id, revision }`，处理冲突时另附旧记忆 ID `supersede` |
| DELETE `/:id` 或 POST `/delete` | 删除单条或提交 `{ ids, confirm: true }` 批量删除 |
| DELETE `/all` | 提交 `{ confirm: "DELETE ALL MEMORIES" }` 清空 |
| POST `/export` | 提交 `{ confirm: true }` 获取 JSON |
| POST `/import` | 提交 `{ version: 1, records: [...] }` 导入待审候选 |

记忆草稿接受 `content`、`summary`、`category`、`scope`、`owner`、`key`、`importance` 和 `expires_at`。指定项目或会话范围时，`owner` 为对应 ID。

模型只能使用 `memory_search`、`memory_get`、`memory_suggest_save`。详情读取限当前轮已经召回的 ID。建议内容须与本轮合格用户陈述一致，仍需用户确认写入。模型没有管理接口权限。
