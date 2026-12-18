# Agent 工具注册表

每个定义含严格 JSON Schema、权限、风险、超时、平台、取消和幂等元数据。ToolExecutor 复用现有校验与策略中间件。Agent Registry 不注册 Shell 或 eval。

| 级别 | 工具 |
|---|---|
| READ_ONLY | `fs_list_directory`、`fs_read_file`、`fs_search_files`、`fs_get_metadata`、`compose_report`、`app_list_available` |
| REVERSIBLE_WRITE | `fs_create_file`、`fs_copy_file` |
| MODIFY_EXISTING | `fs_write_file` |
| DESTRUCTIVE | `fs_move_file`、`fs_delete_file` |
| EXTERNAL_SIDE_EFFECT | `app_open`、`app_open_file` |

文件内容限定至 64 KiB 及支持的 UTF-8 文本类型。目录搜索仅限一个选定层级，最多检查 200 个项目并返回 60 条。报告仅使用已经读取的依赖步骤数据和授权的文件摘录。任务控制由用户界面/API 执行，不作为模型工具发布。
