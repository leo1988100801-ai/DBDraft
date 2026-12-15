# 接入 Agent 工具

3.0 中加入。DBDraft 给 Agent 工具提供两样东西：

- **MCP 服务**（`dbdraft mcp`）：Agent 能调用的工具，读设计、按业务找表、查询、导出、比较等，见 [MCP 工具参考](./mcp-reference.md)；
- **Skill**（`SKILL.md`）：告诉 Agent 什么时候用 DBDraft、怎么找到项目、按什么顺序调用、有哪些限制。

两样都配好后，在 Agent 工具的新对话里说“看下订单系统的设计”“查测试库上月新增会员数并导出成 Excel”，它就会调用 DBDraft。

## 一键安装（推荐）

DBDraft 菜单“帮助 → 命令行与 Agent 工具”的“安装到 Agent 工具”：勾选要装的工具，先预览再确认写入，可以随时移除。详见 [命令行和 MCP](./cli.md#一键装到-agent-工具)。

## 各工具的配置位置

`~` 表示用户目录（Windows 是 `C:\Users\<用户名>`）。Skill 的通用位置 `~/.agents/skills` 会被多个工具读取，只需装一份。

<!-- prettier-ignore-start -->
<!-- dbdraft:agent-table:begin -->
| 工具 | 名字 | Skill 位置 | MCP 配置文件 | 格式 |
| --- | --- | --- | --- | --- |
| Cursor | `cursor` | `~/.agents/skills/dbdraft` | `~/.cursor/mcp.json` | JSON，`mcpServers` |
| Claude Code | `claude-code` | `~/.claude/skills/dbdraft` | `~/.claude.json` | JSON，`mcpServers` |
| Codex | `codex` | `~/.agents/skills/dbdraft` | `~/.codex/config.toml` | TOML，`[mcp_servers.dbdraft]` |
| VS Code（Copilot） | `vscode` | `~/.agents/skills/dbdraft` | `~/.copilot/mcp-config.json` | JSON，`mcpServers` |
| Gemini 命令行 | `gemini` | `~/.agents/skills/dbdraft` | `~/.gemini/settings.json` | JSON，`mcpServers` |
| OpenCode | `opencode` | `~/.agents/skills/dbdraft` | `~/.config/opencode/opencode.json` | JSON，`mcp.servers`（旧版直接放在 `mcp` 下） |
| Kimi Code | `kimi` | `~/.agents/skills/dbdraft` | `~/.kimi/mcp.json` | JSON，`mcpServers` |
| Claude 桌面版 | `claude-desktop` | 不支持本机 Skill | Windows `%APPDATA%\Claude\claude_desktop_config.json`；macOS `~/Library/Application Support/Claude/claude_desktop_config.json`；Linux `~/.config/Claude/claude_desktop_config.json` | JSON，`mcpServers` |
<!-- dbdraft:agent-table:end -->
<!-- prettier-ignore-end -->

## 手动配置

1. 查看本机的写法：`dbdraft agent-config <名字> --format table`，名字见上表，例如 `dbdraft agent-config codex --format table`。输出里的命令是 DBDraft 的完整路径，不依赖 PATH。
2. 按输出把 `dbdraft` 一项加进对应的配置文件，其他内容不要动。
3. 装 Skill：新建上表里的 Skill 文件夹，把 `dbdraft skill` 的输出保存为其中的 `SKILL.md`：

    ```bash
    # macOS、Linux
    mkdir -p ~/.agents/skills/dbdraft && dbdraft skill > ~/.agents/skills/dbdraft/SKILL.md
    ```

    ```bat
    rem Windows（用 cmd；Windows PowerShell 5 重定向时会改变文件编码）
    mkdir %USERPROFILE%\.agents\skills\dbdraft
    dbdraft skill > %USERPROFILE%\.agents\skills\dbdraft\SKILL.md
    ```

4. 在工具里启用并验证（见下文各工具的说明），新开一个对话生效。

### 各工具的补充说明

- **Cursor**：在设置的 MCP 页启用 `dbdraft`；第一次调用工具时会请求确认。也可以用仓库里的 Cursor 插件（见 [命令行和 MCP](./cli.md#cursor-插件)），两种方式只用一种。
- **Claude Code**：可以用它自己的命令添加：`claude mcp add-json dbdraft '<agent-config 输出里 dbdraft 一项的 JSON>' --scope user`；在 Claude Code 里输入 `/mcp` 查看状态。直接改 `~/.claude.json` 前先关掉 Claude Code。
- **Codex**：也可以用 `codex mcp add dbdraft -- <命令> <参数...>` 添加。
- **VS Code（Copilot）**：写在 Copilot 的用户配置 `~/.copilot/mcp-config.json`，Copilot 命令行也读这个文件；在命令面板执行“MCP: List Servers”查看状态。
- **Gemini 命令行**：在 Gemini 里输入 `/mcp` 查看状态。`settings.json` 里有注释时，一键安装不改动，请手动加入。
- **OpenCode**：也可以用 `opencode mcp add dbdraft --global -- <命令> <参数...>` 添加，`opencode mcp list` 查看状态。新版把服务写在 `mcp.servers` 下，旧版直接写在 `mcp` 下。
- **Kimi Code**：也可以用 `kimi mcp add --transport stdio dbdraft -- <命令> <参数...>` 添加，`kimi mcp list` 查看状态。
- **Claude 桌面版**：改完配置后重启 Claude 桌面版；不支持本机 Skill，只配置 MCP。

## 其他 Agent 工具

- 支持 MCP 的工具：用 `dbdraft agent-config --format table` 输出的标准配置（`mcpServers` 格式），按该工具的文档填写。
- 支持 Skill 的工具：多数会读取 `~/.agents/skills`，按上面第 3 步保存即可。
- 不支持 Skill 的工具：把 `dbdraft guide` 的输出放进它的说明或规则文件。
- 只能执行终端命令的工具：把命令行装到 PATH 后直接用 `dbdraft <命令>`，见 [命令行参考](./cli-reference.md)。

## 让 Agent 知道用哪个项目

配置不绑定项目，Agent 每次调用时传 `.dbm` 的绝对路径。在项目所在目录执行 `dbdraft agent-init --project <项目.dbm>`，会在 `AGENTS.md` 里写入 DBDraft 段落（项目文件、数据库类型、业务域、连接名），在这个目录工作的 Agent 打开就能看到。

## 验证

在新对话里说“用 DBDraft 看下 <项目的完整路径> 有哪些表”，展开工具调用，确认调用的是 `get_diagram_overview` 并返回了表清单。查询前还要在 DBDraft 里给连接勾选“允许命令行使用”并保存密码。

## 安全

- MCP 服务只执行只读语句，只能用勾选过“允许命令行使用”并保存了密码的连接，不提供修改关系图、写库和加连接的工具。
- 一键安装只增删 DBDraft 自己的 Skill 和 `dbdraft` 一项，改动前留备份，不碰这些工具的账号。

## 以后

在服务器上只装命令行、通过 HTTP 提供远程 MCP 服务（含 Dockerfile 和 docker compose 部署）计划在 3.1 加入。
