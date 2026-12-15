# DBDraft 的 Cursor 插件

让 Cursor 的 Agent 读取 DBDraft 数据库设计项目（`.dbm` 文件）：看表结构、按业务说法找表、看项目规范、在用户授权的连接上执行只读查询和导出、比较设计与真实库、新建项目。

插件包含两部分：

- `skills/dbdraft/SKILL.md`：告诉 Agent 什么时候用 DBDraft、怎么找到项目、怎么调用；
- `mcp.json`：`dbdraft` MCP 服务，启动命令是 `dbdraft mcp`，不绑定项目，Agent 每次调用时传项目文件路径。

## 使用前

1. 本机安装 DBDraft；
2. 在 DBDraft 菜单“帮助 → 命令行与 Agent 工具”里把命令行安装到 PATH，然后重新打开 Cursor，让它拿到新的 PATH；
3. 项目里要查询的连接，需在 DBDraft 里打开“允许命令行使用”。

## 安装

- **本机**：把仓库里的 `plugins/dbdraft` 整个目录复制到 `~/.cursor/plugins/local/dbdraft`（Windows 是 `%USERPROFILE%\.cursor\plugins\local\dbdraft`），重启 Cursor；也可以在 Cursor 的插件设置里从本地目录导入。
- **团队**：团队版管理员在 Cursor 后台的插件页面导入这个仓库，仓库根目录的 `.cursor-plugin/marketplace.json` 指向本目录。

装好后 MCP 服务在 Cursor 里显示为 `plugin-dbdraft-dbdraft`，第一次调用工具时 Cursor 会请求确认。

## 和一键安装二选一

DBDraft 菜单“帮助 → 命令行与 Agent 工具 → 安装到 Agent 工具”勾选 Cursor 时会直接写入同样的 Skill 和 MCP 配置（用 DBDraft 的完整路径启动，不依赖 PATH，升级后会提示更新）。两种方式只用一种，否则 Cursor 里会有两份相同的 Skill 和两个 MCP 服务。

## 更新

插件内容由 DBDraft 的命令行定义生成（`npm run build:plugin`），版本号和 DBDraft 一致。DBDraft 升级后请同时更新插件：本机安装的重新复制目录，团队安装的由管理员在后台更新。
