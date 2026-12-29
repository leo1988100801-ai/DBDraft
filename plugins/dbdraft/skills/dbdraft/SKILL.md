---
name: dbdraft
description: 读取和查询 DBDraft 数据库设计项目（.dbm 文件）：看表结构、按业务说法找表、看项目规范、在用户授权的连接上执行只读查询、导出数据或 DDL 或数据字典、比较设计与真实库、新建项目。用户提到数据库表结构、表设计、.dbm、DBDraft，或要查询、导出数据库里的数据时使用。
---

<!-- dbdraft-skill-version: 3.1.0-beta.1（DBDraft 插件包自带，随插件更新） -->

# DBDraft

DBDraft 是数据库表结构设计工具。项目文件（`.dbm`）里有表结构设计、项目规范、库表地图（按业务整理的表目录）和数据库连接（不含密码）。

## 找到项目

1. 先看工作区里 `AGENTS.md` 的 DBDraft 段落（由 `dbdraft agent-init` 生成），里面写了项目文件、数据库类型、连接和业务域；
2. 没有时在工作区里找 `.dbm` 文件；有多个时问用户用哪个；
3. 都没有时问用户项目文件在哪里，或用 `new_project`（`dbdraft new`）新建。

## 调用方式

- 优先用 `dbdraft` MCP 服务的工具。每次调用都要传 `project`，写 `.dbm` 的绝对路径；`out` 等相对路径按项目文件所在的目录解析。
- 没有 MCP 工具时在终端执行 `dbdraft <命令>`，加 `--project <项目.dbm>`，默认输出 JSON。找不到 `dbdraft` 命令时，请用户在 DBDraft 菜单“帮助 → 命令行与 Agent 工具”里安装到 PATH。
- 详细参数用 `dbdraft guide` 或 `dbdraft <命令> --help` 查看。

| MCP 工具 | 命令 | 作用 |
| --- | --- | --- |
| `get_diagram_overview` | `info`、`tables` | 项目概况和表清单 |
| `search_schema` | `search` | 按业务说法找表 |
| `get_tables` | `table` | 表的字段、类型、备注、索引、关系 |
| `get_rules`、`search_memory` | `rules` | 项目规范和长期记忆 |
| `list_connections` | `info` | 项目里的连接和本机是否可用 |
| `get_db_schema` | `schema` | 真实库的结构 |
| `run_query` | `query` | 执行一条只读查询 |
| `explain_query` | `explain` | 看执行计划，不执行语句 |
| `export_query` | `query --out` | 把查询的全部结果导出到文件 |
| `compare_db` | `diff` | 比较设计与真实库，给出增量 DDL |
| `export_ddl`、`export_dict` | `ddl`、`dict` | 导出建表 DDL、Word 数据字典 |
| `new_project` | `new` | 新建项目 |
| `open_project` | `open` | 在 DBDraft 界面里打开项目 |

## 典型流程

1. 看项目概况；用户用业务说法提到表时（如“会员”“下单记录”），先按业务说法找表，再看表的完整字段；
2. 写 SQL 或讨论改结构前，先看项目规范；
3. 要看真实数据时，先列出连接，选本机可用的连接执行只读查询；先用 count 或 limit 控制行数，大量结果导出到文件，把文件路径告诉用户；
4. 要确认真实库和设计是否一致时比较，按输出的增量 DDL 由用户决定是否执行；
5. 需要建表脚本或文档时导出 DDL、数据字典；需要用户在界面里查看或授权时打开项目。

## 限制（不要尝试绕过）

- 只能用用户在 DBDraft 里勾选过“允许命令行使用”、并在本机保存了密码的连接。连接不可用时，告诉用户去 DBDraft 的连接设置里授权或填写密码；不要向用户要密码，也不要把密码写进命令、环境变量或文件。
- 任何连接都只执行只读语句，一次一条。需要写数据或改表结构时，给出 SQL 或修改建议，由用户在 DBDraft 或数据库客户端里处理。
- 不能修改关系图；只有新建项目和加连接会写项目文件，项目正在 DBDraft 里打开时会被拒绝。
- 导出到已有的文件要加 `force`（命令行 `--force`）才覆盖，覆盖前先问用户。
- 命令行的退出码：0 成功，1 执行出错，2 命令或参数写错，3 被拒绝（连接没有授权、执行写语句等）；出错原因在标准错误里。
