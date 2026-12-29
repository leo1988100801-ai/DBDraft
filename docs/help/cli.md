# 命令行和 MCP

3.0 中加入。用 `dbdraft` 命令在终端里读设计、导出、比较和查询，也可以作为 MCP 服务给 Cursor、Claude Code 等 Agent 调用。命令行不启动窗口，用的是本机 DBDraft 保存的连接密码和授权。

## 安装

菜单“帮助 → 命令行与 Agent 工具...”打开对话框，在“命令行（PATH）”里点“安装”：

| 系统    | 安装位置                                                                      |
| ------- | ----------------------------------------------------------------------------- |
| Windows | 把安装目录里的 `resources\cli` 加入当前用户的 PATH，不需要管理员权限          |
| macOS   | 在 `/usr/local/bin` 建 `dbdraft` 链接，需要输入管理员密码                     |
| Linux   | 在 `~/.local/bin` 建 `dbdraft` 链接；这个目录不在 PATH 里时，对话框会提示加入 |

- 安装后新开的终端里就能用 `dbdraft`。Cursor、VS Code 等需要完全退出后重新打开，其中的终端才能用。
- 对话框里的“移除”撤销安装；Windows 上卸载 DBDraft 时也会从 PATH 里移除（升级时不移除）。
- 便携版、AppImage、开发模式不能安装（每次运行的位置会变）；macOS 需要先把 DBDraft 拖到“应用程序”文件夹。
- 对话框下方有常用命令和 MCP 配置，已填好当前项目的路径，可以直接复制。

## 使用

```text
dbdraft <命令> [参数] [--project <项目.dbm>] [--format json|table]
```

- 不写 `--project` 时使用当前目录里唯一的 `.dbm`；目录里没有或有多个时报错。
- 输出默认是 JSON，方便 Agent 读取；加 `--format table` 给人看。
- `dbdraft --help` 列出全部命令，`dbdraft <命令> --help` 查看参数，`dbdraft guide` 输出给 Agent 看的完整说明。每条命令的参数、输出和示例见 [命令行参考](./cli-reference.md)。

| 命令                            | 作用                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `info`                          | 项目概况：数据库类型、表数量、连接和授权状态                                                                                                      |
| `tables`、`table <表名>`        | 表清单；一张或几张表的字段、类型、备注、索引、关系                                                                                                |
| `search "<业务说法>"`           | 按业务说法在库表地图里找表（如“会员”“下单记录”）                                                                                                  |
| `rules`                         | 项目规范和长期记忆                                                                                                                                |
| `ddl`、`dict --out <文件.docx>` | 导出建表 DDL、Word 数据字典，与界面的导出相同                                                                                                     |
| `schema --conn <连接名>`        | 读取真实库的结构                                                                                                                                  |
| `diff --conn <连接名>`          | 比较设计与真实库，输出把库改成设计的增量 DDL（只输出，不执行）                                                                                    |
| `query "<SQL>" --conn <连接名>` | 执行一条只读查询；`--out` 把全部结果导出到文件（.csv、.xlsx、.json、.jsonl、.md、.sql）                                                           |
| `new <文件.dbm>`                | 新建项目：空白、从建表语句（`--from-ddl`）或从数据库读结构（`--from-conn`）                                                                       |
| `conn add`                      | 给项目加一个连接，密码在终端里输入                                                                                                                |
| `conn password <连接名>`        | 在终端里输入连接的密码（不回显），加密保存在本机；经跳板机的连接接着输入跳板机密码或私钥口令                                                      |
| `conn allow`、`conn deny`       | 服务器版开启、关闭连接的“允许命令行使用”，开启要在终端里输入连接名确认；桌面版在界面里勾选，见下文“服务器版（Linux）”                             |
| `open <文件.dbm>`               | 用 DBDraft 界面打开项目                                                                                                                           |
| `agent-init`                    | 在项目所在目录的 `AGENTS.md` 里写入 DBDraft 段落（项目文件、数据库类型、业务域、连接名），让 Agent 知道怎么用；原有内容不变，再次执行只更新这一段 |
| `skill`                         | 输出给 Agent 工具用的 Skill（SKILL.md）                                                                                                           |
| `agent-config [工具名]`         | 输出接入 Agent 工具的配置写法（只输出，不改文件），见 [接入 Agent 工具](./agents.md)                                                              |
| `mcp`                           | 以 MCP 服务运行                                                                                                                                   |

退出码：0 成功，1 执行出错，2 命令或参数写错，3 被拒绝（连接没有授权、执行写语句等）。出错原因写在标准错误里。

## 安全限制

- 只能用在 DBDraft 里勾选了“允许命令行使用”、并在本机保存了密码的连接（见 [数据库连接 · 允许 AI 和命令行使用](./connections.md#允许-ai-和命令行使用)）。命令行不能自己开启授权。
- 经跳板机的连接也能用：跳板机密码或私钥口令同样用本机保存的；跳板机的指纹要先在 DBDraft 里连一次确认过，命令行不弹确认，没确认过或指纹变了都拒绝连接（见 [数据库连接 · SSH 隧道](./connections.md#ssh-隧道跳板机)）。
- 不接受用参数或配置文件传密码，桌面版也不接受环境变量里的密码。`conn add`、`conn password`、`new --conn-file` 只在终端里让你亲手输入（不回显）。
- `query` 在任何连接上都只执行只读语句，一次一条；写语句和 DDL 被拒绝。每次执行都记进项目的执行历史（标注“命令行”）和本机的执行日志（发起方为“命令行”，经 MCP 调用时为“MCP”），不记录结果数据。
- 只有 `new`、`conn add` 会写项目文件；项目正在界面里打开时拒绝写入。`--out` 遇到同名文件要加 `--force` 才覆盖。
- 按 Ctrl+C 或直接关掉终端时，正在执行的查询会在数据库里取消。

## 服务器版（Linux）

3.1 中加入。没有图形界面的 Linux 服务器上用的命令行，自带 Node，不依赖 DBDraft 桌面程序。命令、输出和 MCP 工具与桌面版相同。

| 系统                         | 安装包                                                           |
| ---------------------------- | ---------------------------------------------------------------- |
| CentOS Stream 8、9，Rocky 8+ | `sudo rpm -i dbdraft-<版本>-1.x86_64.rpm`                        |
| Ubuntu 20.04+                | `sudo dpkg -i dbdraft_<版本>-1_amd64.deb`                        |
| 其他 x86_64、glibc 2.28+     | 解压 `dbdraft-<版本>-linux-x64.tar.gz`，运行其中的 `bin/dbdraft` |

- `.rpm`、`.deb` 装到 `/opt/dbdraft`，命令是 `/usr/bin/dbdraft`。CentOS 7 的 glibc 太旧，不支持。
- 安装包在 GitHub Releases 的版本附件里。
- 配置和数据在 `~/.config/dbdraft`（可用环境变量 `DBDRAFT_HOME` 改），目录只有本用户能进；执行历史和执行日志也在这里。

和桌面版的区别是授权和密码都在终端里完成：

1. 授权：`dbdraft conn allow <连接名> --project <项目.dbm>`，显示连接的环境、地址和用户，要输入连接名确认。不是交互终端（脚本、Agent）时拒绝，不能用参数一步完成。连接的地址、用户或库改了以后授权失效，要重新确认。`dbdraft conn deny <连接名>` 取消授权。
2. 密码，任选一种：
    - `dbdraft conn password <连接名>`：在终端里输入，用 AES-256-GCM 加密保存在 `~/.config/dbdraft/connection-secrets.json`。密钥是第一次使用时随机生成的 `~/.config/dbdraft/secret.key`，两个文件都只有本用户能读写。
    - 环境变量 `DBDRAFT_PASSWORD_<连接标识>`（跳板机密码或私钥口令用 `DBDRAFT_SSH_SECRET_<连接标识>`），变量名见 `dbdraft info` 输出里的 `passwordEnv`。环境变量优先于保存的密码。
3. 第一次连接某台跳板机时，要在交互终端里执行一次用到这个连接的命令（如 `dbdraft schema --conn <连接名>`），核对指纹后输入 `yes` 信任；之后不再询问，指纹变了拒绝连接。
4. `open` 不可用（没有界面）；项目文件可以在桌面版里编辑好再复制到服务器。

## 在 Agent 工具里使用（MCP）

各工具的配置位置、手动配置和其他 Agent 的接入方法见 [接入 Agent 工具](./agents.md)；每个 MCP 工具的参数见 [MCP 工具参考](./mcp-reference.md)。

### 一键装到 Agent 工具

“帮助 → 命令行与 Agent 工具...”的“安装到 Agent 工具”，列出两处 Skill 位置和下面这些工具的 MCP 配置，本机检测到的默认勾选：

| 工具               | Skill 从哪里读     | MCP 配置写到哪里                                     |
| ------------------ | ------------------ | ---------------------------------------------------- |
| Cursor             | 通用位置           | `~/.cursor/mcp.json`                                 |
| Claude Code        | `~/.claude/skills` | `~/.claude.json`                                     |
| Codex              | 通用位置           | `~/.codex/config.toml` 的 `[mcp_servers.dbdraft]`    |
| VS Code（Copilot） | 通用位置           | `~/.copilot/mcp-config.json`（Copilot 命令行也用它） |
| Gemini 命令行      | 通用位置           | `~/.gemini/settings.json`                            |
| OpenCode           | 通用位置           | `~/.config/opencode/opencode.json`                   |
| Kimi Code          | 通用位置           | `~/.kimi/mcp.json`                                   |
| Claude 桌面版      | 不支持本机 Skill   | `%APPDATA%\Claude\claude_desktop_config.json`        |

通用位置是 `~/.agents/skills/dbdraft/SKILL.md`，多个工具都会读取，只装一份。

1. 勾选要装的位置和工具，点“安装或更新所选...”，对话框列出每个文件的路径、动作和要写入的内容；
2. 点“确认写入”才会改动。只加入或更新 `dbdraft` 一项，其他内容不变，改动前在同目录留一份 `<文件名>.dbdraft-backup`；
3. 有的工具要在设置里启用 `dbdraft`，或在第一次调用时确认；新开的对话里生效。

- 配置文件格式判断不了时不改动，预览里给出要手动粘贴的内容：文件有注释、不是合法的 JSON、Codex 用了内联写法，或 OpenCode 看不出新旧写法（新版放在 `mcp.servers` 下，旧版直接放在 `mcp` 下）。
- Claude Code：本机能找到 `claude` 程序时用它自己的命令添加和移除；找不到时直接改 `~/.claude.json`，请先关掉 Claude Code 再确认，否则它运行时会改写这个文件。
- 3.0.0-beta.4 装在 `~/.cursor/skills` 的那份，安装通用位置时会删除，避免 Cursor 里出现两份。
- 装好的配置不带项目，Agent 每次调用时指定项目文件；在项目目录执行 `dbdraft agent-init`，生成的 `AGENTS.md` 会告诉 Agent 用哪个项目。
- “移除所选...”只删除所选位置的 Skill 和所选工具里的 `dbdraft` 一项，同样先列出再确认。
- 升级 DBDraft 后，如果装过的内容是旧版本生成的，启动后会提示一次，点“更新”打开对话框，确认后更新。

### Cursor 插件

仓库的 `plugins/dbdraft` 目录是同样内容的 Cursor 插件（Skill 加 `dbdraft` MCP 服务），适合团队统一分发：

- 插件用 PATH 上的 `dbdraft mcp` 启动，使用前要先在对话框里把命令行安装到 PATH，再完全退出 Cursor（菜单“文件 → 退出”，只关窗口不行）后重新打开，否则 Cursor 找不到 `dbdraft`；
- 本机安装：把 `plugins/dbdraft` 复制到 `~/.cursor/plugins/local/dbdraft` 后重启 Cursor；团队版可由管理员在 Cursor 后台导入这个仓库；
- MCP 服务在 Cursor 里显示为 `plugin-dbdraft-dbdraft`；
- 插件和“一键装到 Agent 工具”里的 Cursor 只用一种，否则会有两份相同的 Skill 和两个 MCP 服务。DBDraft 升级后插件不会自动提示，需重新复制或由管理员更新。

### 手动配置

`dbdraft agent-config <工具名> --format table` 输出某个工具的配置文件位置和要加入的内容，不写工具名时输出标准 MCP 配置，详见 [接入 Agent 工具](./agents.md#手动配置)。

也可以在 `.cursor/mcp.json`（或其他 Agent 的 MCP 配置）里加入 `dbdraft mcp --project <项目.dbm>`，固定使用这个项目。不同系统的写法不同，请从对话框的“只给当前项目用的 MCP 配置”里复制；Windows 上用的是安装目录里的 `node.exe` 加启动脚本，不依赖 PATH。

不写 `--project` 时一份配置给所有项目用：Agent 每次调用都要传 `project`（`.dbm` 的绝对路径），`out` 等相对路径按项目文件所在的目录解析。

### 远程 MCP（HTTP）

3.1 中加入。服务器版命令行可以用 `dbdraft mcp --http --dir <项目目录>` 提供 HTTP 方式的 MCP 服务，团队的 Agent 通过 HTTPS 和访问令牌调用，只能访问指定目录里的项目、只读。部署（直接安装、systemd、Docker 和 Nginx）和 Agent 里的配置见 [远程 MCP 服务](./remote-mcp.md)。

MCP 提供 14 个工具（参数见 [MCP 工具参考](./mcp-reference.md)）：

- 读设计：`get_diagram_overview`、`get_tables`、`search_schema`、`search_memory`、`get_rules`，与 DBDraft 内置 AI 的同名工具相同；
- 连库：`list_connections`、`get_db_schema`、`run_query`（默认返回 200 行，最多 1000 行）、`explain_query`（只看执行计划，不执行语句）、`export_query`（全部结果导出到文件）、`compare_db`；
- 导出和项目：`export_ddl`、`export_dict`、`new_project`、`open_project`。

限制与命令行相同。没有修改关系图、写库和加连接的工具；连接列表和新建结果里不含地址和账号。
