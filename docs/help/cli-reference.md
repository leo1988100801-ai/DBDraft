<!-- 本文由 npm run build:cli-docs 根据命令和工具的定义生成，请改代码里的定义，不要直接改本文 -->

# 命令行参考

每条命令的参数、输出和示例。安装和使用方法见 [命令行和 MCP](./cli.md)。终端里用 `dbdraft <命令> --help` 查看同样的说明，`dbdraft capabilities` 输出 JSON 格式的完整定义。

## 通用选项

| 选项 | 说明 |
| --- | --- |
| `--project <项目.dbm>` | 项目文件；不写时使用当前目录里唯一的 .dbm |
| `--format <json\|table>` | 输出格式，默认 json；table 给人看 |
| `--help` | 显示这条命令的说明 |

## 退出码

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 执行出错 |
| 2 | 命令或参数写错 |
| 3 | 被拒绝（连接没有授权、执行写语句等） |

出错时原因写在标准错误里，标准输出为空。

## 限制

- 只有 `new`、`conn add` 会写项目文件，其余命令只读取；项目正在 DBDraft 界面里打开时拒绝写入（先在界面里关闭项目）；`new --force` 覆盖前在同目录留一份带时间的备份。--out 只写导出文件，已有同名文件时要加 --force 才覆盖。
- 数据库连接只能用用户在 DBDraft 界面里勾选过“允许命令行使用”、并在本机保存了密码的；命令行不能自己开启授权，不接受用参数或配置文件传入密码，桌面版也不接受环境变量里的密码。`conn add`、`conn password`、`new --conn-file` 只在交互终端里让用户亲手输入密码，不是交互终端时只加连接、之后在界面里填写。
- Linux 服务器版没有界面：“允许命令行使用”由用户在交互终端里执行 `dbdraft conn allow <连接名>` 并输入连接名确认，脚本和 Agent 不能代为确认；密码用 `dbdraft conn password <连接名>` 加密保存，或由用户设置环境变量 `DBDRAFT_PASSWORD_<连接标识>`（变量名见 `dbdraft info` 里的 passwordEnv）。
- `new --from-conn --project <旧项目>` 复制连接时，密码和仍有效的“允许命令行使用”一起复制，“允许 AI 使用”不复制。
- `diff` 只输出增量 DDL，不执行；其中的 DROP 语句只保留为注释。
- `query` 一次只执行一条只读语句（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN 等），任何连接都不执行写语句和 DDL，并按只读会话执行；默认最多返回 1000 行，全部结果用 --out 导出到文件。每次执行都会记进项目的执行历史，标注“命令行”。
- 输出默认是 JSON；出错时退出码不为 0，原因写在标准错误里。

## 命令

| 命令 | 作用 |
| --- | --- |
| [`info`](#info) | 项目概况：数据库类型、表数量、连接和授权状态 |
| [`tables`](#tables) | 表清单，带注释、分组和库表地图里的业务说明 |
| [`table`](#table) | 一张或几张表的完整结构：字段、类型、备注、索引、关系 |
| [`search`](#search) | 按业务说法在库表地图里找表（如“会员”“下单记录”） |
| [`rules`](#rules) | 项目规范和长期记忆（写 SQL、改结构前应先看） |
| [`ddl`](#ddl) | 导出建表 DDL，与界面“导出 SQL”的结果相同（不经过 AI） |
| [`dict`](#dict) | 导出 Word 数据字典，与界面“导出数据字典”相同（不含 AI 生成的业务说明） |
| [`schema`](#schema) | 读取真实库的结构：不写表名时列出全部表，写表名时给出字段、索引和关系 |
| [`diff`](#diff) | 比较设计与真实库，输出差异和把库改成设计的增量 DDL（只输出，不执行） |
| [`query`](#query) | 在真实库上执行一条只读查询（任何连接都不执行写语句）；--out 把全部结果导出到文件 |
| [`explain`](#explain) | 看一条语句在真实库上的执行计划（不带 ANALYZE，不执行语句）；写语句也只看计划，ClickHouse 只能看查询 |
| [`new`](#new) | 新建项目：空白、从建表语句（--from-ddl）或从数据库读结构（--from-conn） |
| [`conn`](#conn) | 管理项目里的连接。conn add：加一个连接，密码只能在终端里输入；conn password：在终端里输入并加密保存密码；服务器版用 conn allow、conn deny 开启或关闭“允许命令行使用”（要在终端里确认），桌面版在 DBDraft 里勾选 |
| [`open`](#open) | 用 DBDraft 图形界面打开项目（已经开着时在现有窗口里打开） |
| [`agent-init`](#agent-init) | 在项目所在目录的 AGENTS.md 里写入 DBDraft 段落（项目文件、数据库类型、业务域、连接名），让在这个目录工作的 Agent 知道怎么用 DBDraft；原有内容不变，重复执行只更新这一段 |
| [`mcp`](#mcp) | 以 MCP 服务运行（标准输入输出；--http 时为 HTTP 方式，给远程的 Agent 用），给 Cursor、Claude Code 等 Agent 调用；工具：get_diagram_overview、get_tables、search_schema、search_memory、get_rules、list_connections、get_db_schema、run_query、explain_query、export_query、compare_db、export_ddl、export_dict、new_project、open_project |
| [`capabilities`](#capabilities) | 输出 JSON 格式的能力说明：命令、参数、输出格式、限制和当前项目的连接（给 Agent 读） |
| [`guide`](#guide) | 输出给 Agent 看的使用说明（Markdown）：能做什么、典型流程、限制和示例 |
| [`skill`](#skill) | 输出给 Cursor 等 Agent 工具用的 Skill（SKILL.md）：什么时候用 DBDraft、怎么找到项目、MCP 工具和命令的对照、限制 |
| [`agent-config`](#agent-config) | 输出接入 Agent 工具的配置写法：不写工具名时给出标准 MCP 配置和 Skill 位置，写工具名时给出这个工具的配置文件位置和要加入的内容。只输出，不改动任何文件 |
| [`help`](#help) | 显示帮助；dbdraft help <命令> 显示这条命令的说明 |

### info

项目概况：数据库类型、表数量、连接和授权状态

```text
dbdraft info [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

输出：`{ project, file, databaseType, tableCount, viewCount, relationshipCount, groups, connections: [{ name, env, readOnly, host, port, database, allowCli, passwordSaved, usable }], ai: { enabled, hasRules, memoryCount, schemaMapEntries, domains } }`

示例：

```bash
dbdraft info --project 订单.dbm
```

### tables

表清单，带注释、分组和库表地图里的业务说明

```text
dbdraft tables [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 选项 | 说明 |
| --- | --- |
| `--group <分组>` | 只列这个分组的表 |
| `--domain <业务域>` | 只列库表地图里这个业务域的表 |

输出：`{ databaseType, tableCount, tables: [{ name, kind, comment, group, fieldCount, domain, summary }] }`

示例：

```bash
dbdraft tables --project 订单.dbm
dbdraft tables --domain 会员
```

### table

一张或几张表的完整结构：字段、类型、备注、索引、关系

```text
dbdraft table <表名...> [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `表名...` | 是 | 可以带模式名，如 public.orders；可写多个 |

输出：`{ databaseType, tables: [{ name, kind, comment, fields: [{ name, type, nullable, primaryKey, unique, default, comment }], indexes }], relationships, notFound }`

示例：

```bash
dbdraft table orders --project 订单.dbm
dbdraft table public.orders public.order_item
```

### search

按业务说法在库表地图里找表（如“会员”“下单记录”）

```text
dbdraft search [业务说法] [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `业务说法` | 否 | 用户的原话或关键词；只按业务域列表时可以不写 |

| 选项 | 说明 |
| --- | --- |
| `--domain <业务域>` | 限定业务域 |
| `--limit <数量>` | 最多返回几张，默认 8 |

输出：`{ results: [{ table, why, comment, domain, summary, terms, primaryKey, timeFields, statusFields, softDelete, relations }], notes }`

示例：

```bash
dbdraft search "角色有多少个" --project 权限.dbm
dbdraft search --domain 订单
```

### rules

项目规范和长期记忆（写 SQL、改结构前应先看）

```text
dbdraft rules [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

输出：`{ rules, memories: [文本] }`

示例：

```bash
dbdraft rules --project 订单.dbm
```

### ddl

导出建表 DDL，与界面“导出 SQL”的结果相同（不经过 AI）

```text
dbdraft ddl [表名...] [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `表名...` | 否 | 只导出这些表；不写时导出全部 |

| 选项 | 说明 |
| --- | --- |
| `--dialect <方言>` | 目标数据库，默认是项目的数据库类型；PostgreSQL 项目还可以导出为 mysql、mariadb、sql_server，任何项目都可以导出为 generic（可选：generic、postgresql、mysql、sql_server、mariadb、sqlite、clickhouse、cockroachdb、oracle） |
| `--out <文件.sql>` | 写到文件，不输出 SQL |
| `--force` | --out 的文件已存在时覆盖 |

输出：`{ databaseType, dialect, tableCount, sql }；用 --out 时为 { file, dialect, tableCount, bytes }；--format table 时直接输出 SQL`

示例：

```bash
dbdraft ddl --project 订单.dbm
dbdraft ddl orders order_item --format table
dbdraft ddl --dialect mysql --out 建表.sql
```

### dict

导出 Word 数据字典，与界面“导出数据字典”相同（不含 AI 生成的业务说明）

```text
dbdraft dict [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 选项 | 说明 |
| --- | --- |
| `--out <文件.docx>` | 保存位置（必填） |
| `--group <分组>` | 只导出这个分组；“未分组”表示没有分组的表 |
| `--views` | 包含视图 |
| `--no-indexes` | 不写索引 |
| `--no-relations` | 不写关联关系 |
| `--force` | --out 的文件已存在时覆盖 |

输出：`{ file, title, tableCount, groups, bytes }`

示例：

```bash
dbdraft dict --out 数据字典.docx --project 订单.dbm
dbdraft dict --group 会员 --out 会员.docx
```

### schema

读取真实库的结构：不写表名时列出全部表，写表名时给出字段、索引和关系

```text
dbdraft schema [表名...] [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `表名...` | 否 | 要看完整结构的表，可带模式名；可写多个 |

| 选项 | 说明 |
| --- | --- |
| `--conn <连接名>` | 项目里的连接（须在 DBDraft 里勾选过“允许命令行使用”） |
| `--schema <模式>` | 只列这个模式的表 |

输出：`不写表名：{ connection, database, tableCount, tables: [{ name, kind, comment, fieldCount }] }；写表名：{ connection, database, tables: [与 table 命令相同], relationships, notFound }`

示例：

```bash
dbdraft schema --conn 测试库 --project 订单.dbm
dbdraft schema orders --conn 测试库
```

### diff

比较设计与真实库，输出差异和把库改成设计的增量 DDL（只输出，不执行）

```text
dbdraft diff [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 选项 | 说明 |
| --- | --- |
| `--conn <连接名>` | 项目里的连接（须在 DBDraft 里勾选过“允许命令行使用”） |
| `--ignore-case` | 表名、字段名忽略大小写 |
| `--ignore-comments` | 忽略注释差异 |
| `--ignore-defaults` | 忽略默认值差异 |
| `--ignore-indexes` | 忽略索引差异 |
| `--out <文件.sql>` | 把增量 DDL 写到文件 |
| `--force` | --out 的文件已存在时覆盖 |

输出：`{ connection, database, summary: { designOnlyTables, dbOnlyTables, designOnlyFields, dbOnlyFields, changedFields, changedTables }, tables: [{ table, status, designOnlyFields, dbOnlyFields, changedFields: [{ name, changes, design, db }], indexesChanged, commentChanged }], sql, file? }；status 为 changed（两边不同）、designOnly（库里没有）、dbOnly（设计里没有）`

示例：

```bash
dbdraft diff --conn 测试库 --project 订单.dbm
dbdraft diff --conn 测试库 --ignore-comments --out 变更.sql
```

### query

在真实库上执行一条只读查询（任何连接都不执行写语句）；--out 把全部结果导出到文件

```text
dbdraft query [SQL] [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `SQL` | 否 | 一条只读语句，含空格时加引号；也可以用 --sql-file |

| 选项 | 说明 |
| --- | --- |
| `--conn <连接名>` | 项目里的连接（须在 DBDraft 里勾选过“允许命令行使用”） |
| `--sql-file <文件.sql>` | 从文件读 SQL（语句复杂、引号难转义时用） |
| `--limit <行数>` | 最多返回几行，默认 1000，最多 50000；--out 时不限 |
| `--out <文件>` | 把全部结果流式导出到文件，格式按扩展名：.csv、.xlsx、.json、.jsonl、.md、.sql |
| `--force` | --out 的文件已存在时覆盖 |

输出：`{ connection, database, columns, rowCount, more, ms, rows: [[按 columns 顺序的值]] }；more 为 true 表示还有更多行没返回。--out 时为 { connection, database, file, format, rows, bytes, ms }`

示例：

```bash
dbdraft query "select count(*) from orders" --conn 测试库
dbdraft query "select * from orders where created_at >= current_date" --conn 测试库 --out 今日订单.xlsx
dbdraft query --sql-file 统计.sql --conn 测试库 --format table
```

### explain

看一条语句在真实库上的执行计划（不带 ANALYZE，不执行语句）；写语句也只看计划，ClickHouse 只能看查询

```text
dbdraft explain [SQL] [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `SQL` | 否 | 一条语句，含空格时加引号；也可以用 --sql-file |

| 选项 | 说明 |
| --- | --- |
| `--conn <连接名>` | 项目里的连接（须在 DBDraft 里勾选过“允许命令行使用”） |
| `--sql-file <文件.sql>` | 从文件读 SQL（语句复杂、引号难转义时用） |

输出：`{ connection, database, ms, plan, fullScans }；plan 是缩进的步骤树文字（操作、表或索引、估算行数和成本，全表扫描标为 [全表扫描]），解析不了时是数据库返回的原文`

示例：

```bash
dbdraft explain "select * from orders where user_id = 42" --conn 测试库
dbdraft explain --sql-file 统计.sql --conn 测试库
```

### new

新建项目：空白、从建表语句（--from-ddl）或从数据库读结构（--from-conn）

```text
dbdraft new <文件.dbm> [选项]
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `文件.dbm` | 是 | 新项目的路径 |

| 选项 | 说明 |
| --- | --- |
| `--db <类型>` | 数据库类型：generic、postgresql、mysql、sql_server、mariadb、sqlite、clickhouse、cockroachdb、oracle；从连接新建时可不写 |
| `--name <项目名>` | 默认用文件名 |
| `--from-ddl <文件.sql>` | 从建表语句（CREATE TABLE）导入表结构 |
| `--from-conn <连接名>` | 读这个连接的库结构建出设计。连接来自 --project 指定的已有项目（须已允许命令行使用，密码和命令行授权一并复制），或来自 --conn-file（在终端输入密码） |
| `--conn-file <连接.ini>` | 手写的连接配置文件，每段一个连接（段名即连接名），不能写密码；格式见 dbdraft guide |
| `--force` | 文件已存在时覆盖（覆盖前在同目录留一份带时间的备份） |

输出：`{ file, name, databaseType, tableCount, relationshipCount, connections: [{ name, env, readOnly, host, port, database, allowCli, passwordSaved }], backup?, notes }`

示例：

```bash
dbdraft new 订单.dbm --db postgresql
dbdraft new 订单.dbm --db mysql --from-ddl 建表.sql
dbdraft new 新订单.dbm --from-conn 测试库 --project 订单.dbm
dbdraft new 新订单.dbm --from-conn 测试库 --conn-file 连接.ini
```

### conn

管理项目里的连接。conn add：加一个连接，密码只能在终端里输入；conn password：在终端里输入并加密保存密码；服务器版用 conn allow、conn deny 开启或关闭“允许命令行使用”（要在终端里确认），桌面版在 DBDraft 里勾选

```text
dbdraft conn <子命令> [连接名] [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `子命令` | 是 | add、password、allow（只有服务器版）、deny（只有服务器版） |
| `连接名` | 否 | password、allow、deny 要操作的连接 |

| 选项 | 说明 |
| --- | --- |
| `--name <连接名>` | 连接名；用 --conn-file 时是文件里的段名 |
| `--host <主机>` | 主机地址 |
| `--port <端口>` | 默认按数据库类型 |
| `--user <用户名>` | 登录用户 |
| `--database <库名>` | 默认库 |
| `--ssl` | 使用 SSL |
| `--env <dev\|test\|staging\|prod>` | 环境；不写时按连接名推断（可选：dev、test、staging、prod） |
| `--read-only` | 只读连接；不写时生产环境默认只读 |
| `--conn-file <连接.ini>` | 手写的连接配置文件，每段一个连接（段名即连接名），不能写密码；格式见 dbdraft guide |

输出：`{ project, connection: { name, env, readOnly, host, port, user, database, ssl }, passwordSaved, allowCli, notes }`

示例：

```bash
dbdraft conn add --name 测试库 --host 10.0.0.1 --user reader --database risk --env test --project 订单.dbm
dbdraft conn add --conn-file 连接.ini --name 测试库
dbdraft conn password 测试库 --project 订单.dbm
dbdraft conn allow 测试库 --project 订单.dbm
```

### open

用 DBDraft 图形界面打开项目（已经开着时在现有窗口里打开）

```text
dbdraft open [文件.dbm]
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `文件.dbm` | 否 | 要打开的项目；不写时用 --project 或当前目录里唯一的 .dbm |

输出：`{ file, opened }`

示例：

```bash
dbdraft open 订单.dbm
```

### agent-init

在项目所在目录的 AGENTS.md 里写入 DBDraft 段落（项目文件、数据库类型、业务域、连接名），让在这个目录工作的 Agent 知道怎么用 DBDraft；原有内容不变，重复执行只更新这一段

```text
dbdraft agent-init [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

输出：`{ file, action: created | appended | updated | unchanged }`

示例：

```bash
dbdraft agent-init --project D:/项目/订单.dbm
```

### mcp

以 MCP 服务运行（标准输入输出；--http 时为 HTTP 方式，给远程的 Agent 用），给 Cursor、Claude Code 等 Agent 调用；工具：get_diagram_overview、get_tables、search_schema、search_memory、get_rules、list_connections、get_db_schema、run_query、explain_query、export_query、compare_db、export_ddl、export_dict、new_project、open_project

```text
dbdraft mcp [选项] [--project <项目.dbm>]
```

需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。

| 选项 | 说明 |
| --- | --- |
| `--http` | 以 HTTP 方式提供服务（MCP 标准的 Streamable HTTP，地址 /mcp），必须设置访问令牌并用 --dir 指定项目目录 |
| `--dir <目录>` | 只开放这个目录里的项目，Agent 用项目名访问；不能读写服务器上的其他文件 |
| `--host <地址>` | HTTP 监听地址，默认 127.0.0.1（只有本机能访问） |
| `--port <端口>` | HTTP 端口，默认 8765 |
| `--token-file <文件>` | 访问令牌文件（第一行是令牌）；不写时读环境变量 DBDRAFT_MCP_TOKEN_FILE 指定的文件或 DBDRAFT_MCP_TOKEN。令牌不能写在参数里 |

输出：`MCP 协议消息（JSON-RPC），不是命令输出`

示例：

```bash
dbdraft mcp --project D:/项目/订单.dbm
Cursor 的 .cursor/mcp.json：{ "mcpServers": { "dbdraft": { "command": "dbdraft", "args": ["mcp", "--project", "D:/项目/订单.dbm"] } } }
DBDRAFT_MCP_TOKEN=<令牌> dbdraft mcp --http --dir /srv/dbdraft/projects --port 8765
远程时 Cursor 的 .cursor/mcp.json：{ "mcpServers": { "dbdraft": { "url": "https://<服务器域名>/mcp", "headers": { "Authorization": "Bearer ${env:DBDRAFT_MCP_TOKEN}" } } } }
```

### capabilities

输出 JSON 格式的能力说明：命令、参数、输出格式、限制和当前项目的连接（给 Agent 读）

```text
dbdraft capabilities
```

输出：`{ name, version, commands, globalOptions, workflow, limits, exitCodes, project? }`

示例：

```bash
dbdraft capabilities --project 订单.dbm
```

### guide

输出给 Agent 看的使用说明（Markdown）：能做什么、典型流程、限制和示例

```text
dbdraft guide
```

输出：`Markdown 文本`

示例：

```bash
dbdraft guide
```

### skill

输出给 Cursor 等 Agent 工具用的 Skill（SKILL.md）：什么时候用 DBDraft、怎么找到项目、MCP 工具和命令的对照、限制

```text
dbdraft skill
```

输出：`Markdown 文本（带 SKILL.md 的头部信息）`

示例：

```bash
dbdraft skill
```

### agent-config

输出接入 Agent 工具的配置写法：不写工具名时给出标准 MCP 配置和 Skill 位置，写工具名时给出这个工具的配置文件位置和要加入的内容。只输出，不改动任何文件

```text
dbdraft agent-config [工具]
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `工具` | 否 | 可选：cursor、claude-code、codex、vscode、gemini、opencode、kimi、claude-desktop |

输出：`不写工具：{ command, standard, skill, tools: [{ id, label, file }] }；写工具：{ id, label, file, format, snippet, skill }`

示例：

```bash
dbdraft agent-config --format table
dbdraft agent-config codex --format table
```

### help

显示帮助；dbdraft help <命令> 显示这条命令的说明

```text
dbdraft help [命令]
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `命令` | 否 | 要查看的命令 |

输出：`文本`

示例：

```bash
dbdraft help
dbdraft help table
```
