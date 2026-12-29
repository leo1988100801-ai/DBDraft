<!-- 本文由 npm run build:cli-docs 根据命令和工具的定义生成，请改代码里的定义，不要直接改本文 -->

# MCP 工具参考

`dbdraft mcp` 按 MCP 标准提供工具，本机通过标准输入输出通信（stdio），服务器上也可以用 HTTP 方式给远程的 Agent 用（见[远程方式](#远程方式http)）。各 Agent 工具的接入方法见 [接入 Agent 工具](./agents.md)。

## 启动

- `dbdraft mcp`：不绑定项目，每次调用都要传 `project`（`.dbm` 的绝对路径）。一键安装和 `dbdraft agent-config` 给出的都是这种配置。
- `dbdraft mcp --project <项目.dbm>`：固定使用这个项目，调用时可以不传 `project`。
- 配置里的命令建议写完整路径，不依赖 PATH。用 `dbdraft agent-config` 查看本机的写法，例如：

```json
{
  "mcpServers": {
    "dbdraft": {
      "command": "<DBDraft 安装目录>/resources/ai-runtime/node/node.exe",
      "args": [
        "<DBDraft 安装目录>/resources/cli/dbdraft.cjs",
        "mcp"
      ]
    }
  }
}
```

## 远程方式（HTTP）

服务器上用 `dbdraft mcp --http --dir <项目目录>` 启动（服务器版命令行），按 MCP 标准的 Streamable HTTP 提供服务，地址 `/mcp`，默认只监听 127.0.0.1:8765。部署方法见 [远程 MCP 服务](./remote-mcp.md)。和本机方式的区别：

- 每个请求都要带 `Authorization: Bearer <令牌>`；
- 多一个 `list_projects`（项目列表）：列出服务端开放的 DBDraft 项目：name（调用其他工具时作为 project 传入）、项目名、数据库类型、表数量。
- `project` 只能写项目名（不能写路径），只能访问 `--dir` 目录里的项目；
- 不提供 `export_query`、`export_dict`、`new_project`、`open_project`，其他工具去掉 `out` 和 `force`，结果都在返回内容里，全部只读。

连接时会在服务说明后面加上：

> 这是远程 DBDraft 服务：先用 list_projects 看有哪些项目，之后每次调用传 project 为项目名；不能导出文件、新建项目或打开界面，结果都在返回内容里。

## 服务说明

连接时服务会把下面的说明发给 Agent：

> DBDraft 是数据库设计工具，项目文件是 .dbm。这些工具读取项目里的设计（关系图、库表地图、项目规范），并通过用户允许的连接读取真实库结构、执行只读查询、导出结果。
> 典型流程：get_diagram_overview 看概况 → 用户用业务说法提到表时先 search_schema → get_tables 看字段 → 写 SQL 前 get_rules 看规范 → list_connections 找可用连接 → run_query 查询（大结果用 export_query 导出）→ compare_db 核对设计和真实库。没有项目时用 new_project 新建。
> 限制：只能用用户在 DBDraft 里勾选过“允许命令行使用”并保存了密码的连接；任何连接都只执行只读语句；不能修改关系图，结构变更请给出建议或 DDL，由用户在 DBDraft 里处理。
> 启动时没有用 --project 指定项目时，每次调用都要传 project（.dbm 的绝对路径）。其他路径参数建议写绝对路径；相对路径按项目文件所在的目录解析。

## 通用约定

- 相对路径（如 `out`）按项目文件所在的目录解析；
- `run_query` 默认返回 200 行，最多 1000 行，全部结果用 `export_query` 导出到文件；
- 工具出错时返回 `isError: true` 和中文的原因，不会断开连接；
- 只读工具标有 `readOnlyHint`，Agent 工具可以据此决定是否需要用户确认。

## 工具

| 工具 | 名称 | 只读 | 作用 |
| --- | --- | --- | --- |
| [`get_diagram_overview`](#get_diagram_overview) | 关系图概况 | 是 | 读取当前关系图概况：数据库类型、分组、每张表的名称/注释/类型（表、视图、物化视图）/字段数 |
| [`get_tables`](#get_tables) | 表结构 | 是 | 读取指定表的完整结构：字段（类型、可空、主键、默认值、注释）、索引、以及与它们相关的关系 |
| [`search_schema`](#search_schema) | 按业务说法找表 | 是 | 在库表地图里按业务说法找表：匹配表名、表注释、字段，以及自动生成或用户整理的业务说明、业务域和业务词（同义词） |
| [`search_memory`](#search_memory) | 查项目记忆 | 是 | 按关键词检索本项目的长期记忆和历史对话摘要（以前做过的决定、原因、放弃过的方案） |
| [`get_rules`](#get_rules) | 项目规范 | 是 | 读取项目规范和全部长期记忆 |
| [`list_connections`](#list_connections) | 可用连接 | 是 | 列出本项目里允许命令行使用的数据库连接：名称、数据库类型、环境（dev 开发 / test 测试 / staging 预发 / prod 生产）、是否只读、默认库；不含地址和账号 |
| [`get_db_schema`](#get_db_schema) | 真实库结构 | 是 | 读取真实数据库的结构（不是关系图），用连接的默认库 |
| [`run_query`](#run_query) | 只读查询 | 是 | 在允许命令行使用的连接上执行一条只读查询（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN），任何连接都不执行写语句和 DDL |
| [`explain_query`](#explain_query) | 执行计划 | 是 | 看一条语句在真实库上的执行计划（EXPLAIN，不带 ANALYZE）：只让数据库给出计划，不执行语句，不会改数据，UPDATE、DELETE 也只看计划（ClickHouse 只能看查询） |
| [`export_query`](#export_query) | 导出查询结果 | 否 | 执行一条只读查询，把全部结果流式写到文件，不返回行 |
| [`compare_db`](#compare_db) | 与数据库比较 | 是 | 比较设计（关系图）与真实库，返回有差异的表、字段，以及把库改成设计的增量 DDL |
| [`export_ddl`](#export_ddl) | 导出建表语句 | 否 | 导出建表 DDL，与 DBDraft 界面“导出 SQL”的结果相同 |
| [`export_dict`](#export_dict) | 导出数据字典 | 否 | 导出 Word 数据字典（.docx），与 DBDraft 界面“导出数据字典”相同（不含 AI 生成的业务说明） |
| [`new_project`](#new_project) | 新建项目 | 否 | 新建 DBDraft 项目文件（.dbm）：空白、从建表语句文件导入（from_ddl），或读某个连接的库结构（from_conn） |
| [`open_project`](#open_project) | 在 DBDraft 中打开 | 否 | 在 DBDraft 桌面版中打开项目，方便用户查看关系图、勾选“允许命令行使用”或填写密码 |

### get_diagram_overview

关系图概况（只读）。读取当前关系图概况：数据库类型、分组、每张表的名称/注释/类型（表、视图、物化视图）/字段数。先调用它了解现状。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `group` | string | 否 | 只看某个分组；不传则返回全部 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### get_tables

表结构（只读）。读取指定表的完整结构：字段（类型、可空、主键、默认值、注释）、索引、以及与它们相关的关系。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tables` | string[] | 是 | 表名，可写 schema.table |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### search_schema

按业务说法找表（只读）。在库表地图里按业务说法找表：匹配表名、表注释、字段，以及自动生成或用户整理的业务说明、业务域和业务词（同义词）。返回最相关的表和匹配原因，附主键、时间字段、状态字段、软删除、关系（含推断）。用户用业务说法（如“会员”“下单记录”“风控规则”）提到表、不确定是哪张表时先用它；只传 domain 时列出该业务域的表。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `query` | string | 否 | 业务说法或关键词，空格分隔，中英文都可以 |
| `domain` | string | 否 | 只在这个业务域里找 |
| `limit` | number | 否 | 最多返回几张表，默认 8，最多 20 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### search_memory

查项目记忆（只读）。按关键词检索本项目的长期记忆和历史对话摘要（以前做过的决定、原因、放弃过的方案）。用户提到“之前、上次、为什么当时”，或要改动以前讨论过的表时先查一下。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `query` | string | 是 | 关键词，可以是表名、字段名或主题，空格分隔 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### get_rules

项目规范（只读）。读取项目规范和全部长期记忆。写 SQL、建议改结构前先看一遍，按规范来。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### list_connections

可用连接（只读）。列出本项目里允许命令行使用的数据库连接：名称、数据库类型、环境（dev 开发 / test 测试 / staging 预发 / prod 生产）、是否只读、默认库；不含地址和账号。unavailable 里是暂时不能用的连接和原因，需要用户在 DBDraft 的连接设置里勾选“允许命令行使用”并保存密码。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### get_db_schema

真实库结构（只读）。读取真实数据库的结构（不是关系图），用连接的默认库。不传 tables：列出全部表和视图；传 tables：返回这些表的列（类型、非空、主键、注释）、索引和关系。写查询以真实库为准；关系图里有、真实库里没有的字段，可以用 compare_db 核对。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `connection` | string | 是 | list_connections 返回的可用连接名 |
| `schema` | string | 否 | PostgreSQL 的模式名，只列这个模式的表 |
| `tables` | string[] | 否 | 表名，可写 schema.table（PostgreSQL）或 database.table（MySQL、ClickHouse） |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### run_query

只读查询（只读）。在允许命令行使用的连接上执行一条只读查询（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN），任何连接都不执行写语句和 DDL。返回列名和行（每行是按列名顺序的值数组），默认最多 200 行、最多 1000 行；more 为 true 表示还有更多行。查明细时加 LIMIT，统计用聚合；要全部结果用 export_query 导出到文件。每次执行都会记进项目的执行历史。报错时根据错误修正后再调用，不要重复提交相同的语句。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `connection` | string | 是 | list_connections 返回的可用连接名 |
| `sql` | string | 是 | 一条只读语句 |
| `summary` | string | 否 | 一句话说明这条查询查什么 |
| `limit` | number | 否 | 最多返回几行，默认 200，最多 1000 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### explain_query

执行计划（只读）。看一条语句在真实库上的执行计划（EXPLAIN，不带 ANALYZE）：只让数据库给出计划，不执行语句，不会改数据，UPDATE、DELETE 也只看计划（ClickHouse 只能看查询）。返回缩进的步骤树文字：每步的操作、表或索引、估算行数和成本，全表扫描标为 [全表扫描]，fullScans 为全表扫描的步数。查询慢、要判断有没有走索引或该加什么索引时用；不要为此用 run_query 执行 EXPLAIN ANALYZE。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `connection` | string | 是 | list_connections 返回的可用连接名 |
| `sql` | string | 是 | 一条语句 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### export_query

导出查询结果。执行一条只读查询，把全部结果流式写到文件，不返回行。格式按 out 的扩展名：.csv、.xlsx、.json、.jsonl、.md、.sql（INSERT 语句）。返回文件路径、行数和大小。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `connection` | string | 是 | list_connections 返回的可用连接名 |
| `sql` | string | 是 | 一条只读语句 |
| `out` | string | 是 | 保存位置，建议写绝对路径 |
| `force` | boolean | 否 | out 指定的文件已存在时覆盖 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### compare_db

与数据库比较（只读）。比较设计（关系图）与真实库，返回有差异的表、字段，以及把库改成设计的增量 DDL。只输出，不执行；DROP 语句只保留为注释。增量 DDL 由用户决定是否执行。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `connection` | string | 是 | list_connections 返回的可用连接名 |
| `ignore_case` | boolean | 否 | 表名、字段名忽略大小写 |
| `ignore_comments` | boolean | 否 | 忽略注释 |
| `ignore_defaults` | boolean | 否 | 忽略默认值 |
| `ignore_indexes` | boolean | 否 | 忽略索引 |
| `out` | string | 否 | 把增量 DDL 写到这个 .sql 文件，不在结果里返回 |
| `force` | boolean | 否 | out 指定的文件已存在时覆盖 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### export_ddl

导出建表语句。导出建表 DDL，与 DBDraft 界面“导出 SQL”的结果相同。不传 out 时在结果里返回 SQL。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tables` | string[] | 否 | 只导出这些表；不传则导出全部 |
| `dialect` | string | 否 | 目标数据库，默认是项目的数据库类型；PostgreSQL 项目还可以导出为 mysql、mariadb、sql_server，任何项目都可以导出为 generic（可选：generic、postgresql、mysql、sql_server、mariadb、sqlite、clickhouse、cockroachdb、oracle） |
| `out` | string | 否 | 写到这个 .sql 文件 |
| `force` | boolean | 否 | out 指定的文件已存在时覆盖 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### export_dict

导出数据字典。导出 Word 数据字典（.docx），与 DBDraft 界面“导出数据字典”相同（不含 AI 生成的业务说明）。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | string | 是 | 保存位置，以 .docx 结尾 |
| `group` | string | 否 | 只导出这个分组；“未分组”表示没有分组的表 |
| `views` | boolean | 否 | 包含视图 |
| `force` | boolean | 否 | out 指定的文件已存在时覆盖 |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |

### new_project

新建项目。新建 DBDraft 项目文件（.dbm）：空白、从建表语句文件导入（from_ddl），或读某个连接的库结构（from_conn）。from_conn 的连接来自已有项目（from_project，不传则用当前项目；须已允许命令行使用，密码和命令行授权一并复制，“允许 AI 使用”不复制），或来自手写的连接配置文件 conn_file（这种方式需要用户在终端输入密码，通过 MCP 时只能先建出带连接的项目，之后由用户在 DBDraft 里填写密码）。文件已存在时要传 force，覆盖前会留一份备份；项目正在 DBDraft 里打开时拒绝覆盖。之后的工具调用传 project 为新文件即可。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `file` | string | 是 | 新项目的路径，以 .dbm 结尾，建议写绝对路径 |
| `database_type` | string | 否 | 数据库类型；从连接新建时可以不传（可选：generic、postgresql、mysql、sql_server、mariadb、sqlite、clickhouse、cockroachdb、oracle） |
| `name` | string | 否 | 项目名，默认用文件名 |
| `from_ddl` | string | 否 | 建表语句（CREATE TABLE）文件的路径 |
| `from_conn` | string | 否 | 读这个连接的库结构建出设计 |
| `from_project` | string | 否 | from_conn 的连接所在的已有项目 |
| `conn_file` | string | 否 | 手写的连接配置文件（.ini，每段一个连接，段名即连接名，不能写密码） |
| `force` | boolean | 否 | 文件已存在时覆盖（先留备份） |

### open_project

在 DBDraft 中打开。在 DBDraft 桌面版中打开项目，方便用户查看关系图、勾选“允许命令行使用”或填写密码。DBDraft 已经开着时切换到这个项目。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `project` | string | 否 | 项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传 |
