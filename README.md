<p align="center">
  <img src="./src/assets/logo-light.png" alt="DBDraft 库稿" width="360" />
</p>

<p align="center">
  数据库表结构的设计、导入、对比与同步桌面工具
</p>

<p align="center">
  <img src="https://img.shields.io/badge/版本-3.0.0-blue" alt="版本 3.0.0" />
  <img src="https://img.shields.io/badge/许可证-AGPL--3.0-green" alt="AGPL-3.0" />
  <img src="https://img.shields.io/badge/平台-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Windows | macOS | Linux" />
</p>

<p align="center">
  <a href="https://github.com/leo1988100801-ai/DBDraft/releases">下载</a> ·
  <a href="./docs/help/README.md">帮助文档</a> ·
  <a href="./CHANGELOG.md">更新日志</a> ·
  <a href="./docs/ROADMAP.md">版本计划</a> ·
  <a href="#从源码构建">从源码构建</a> ·
  <a href="#来源与许可证">来源与许可证</a>
</p>

---

## 简介

**DBDraft（库稿）** 是一个运行在本机的数据库建模工具：把数据库表结构画成关系图，在图上设计、修改，再与真实数据库对比、双向同步。

所有数据只保存在本机的项目文件里，数据库连接直接从本机发起，不经过任何第三方服务器。

> DBDraft 基于开源项目 [ChartDB](https://github.com/chartdb/chartdb) 1.21.0 修改而来，按 [GNU AGPL-3.0](./LICENSE) 发布。详见下文「来源与许可证」。

## 主要功能

### 项目与连接

- **项目文件**：每个模型保存为一个 `.dbm` 文件，支持自动保存、`Ctrl+S`（macOS 为 `⌘S`）保存、最近项目列表；兼容打开旧的 `.chartdb` 项目文件。
- **新建项目的三种方式**：空白项目、从 SQL 文件导入、直接从数据库连接读取表结构。
- **连接管理**：连接属于项目，一个项目可以有开发、测试、生产等多个连接，按环境显示颜色，生产连接默认只读。项目文件只记录连接地址、库名、用户名和环境，同事打开后填写自己的密码即可；密码使用系统加密存储在本机（Windows DPAPI、macOS 钥匙串、Linux 系统密钥环）。
- **SSH 隧道（3.1）**：连接可以经跳板机访问数据库，支持密码和私钥；第一次连接时确认跳板机指纹。
- **支持的数据库**：PostgreSQL、CockroachDB、MySQL、MariaDB、ClickHouse、SQLite、SQL Server、Oracle（直连读取与执行，后三种 3.1 起）；其余类型可通过 SQL 导入。

### 建模与查看

- **表分组**：按业务给表分组，分组可加备注；侧边栏在表名下方显示表备注，筛选框也能按备注搜索。
- **分组 ER 图**：每个分组下方的“查看 ER 图”只显示该分组的表及其关系。
- **ER 视图**：保存多张只包含部分表的关系图，随项目文件保存，随时切换。
    - 逻辑视图：表名、字段名显示为备注名，隐藏数据类型，适合给业务人员看；
    - 物理视图：显示真实的表名、字段名和数据类型。
- **大表编辑器**：适合字段很多的表的编辑界面。

### 对比与同步

- **与数据库比较**：左右并排显示模型表与数据库表，按“新增 / 删除 / 有差异 / 一致”筛选，可查看字段、索引、SQL 的逐项差异；支持忽略大小写、注释、默认值、索引等高级比较选项。
- **双向同步**：
    - 同步到数据库：生成增量 DDL，逐条确认后执行（`DROP` 仅保留为注释，不会自动执行）；
    - 同步到模型：把数据库里的变化合并回模型，支持撤销。
- **导出**：导出 SQL（多种方言；没有直接生成方式的方言组合用 AI 设置里的模型转换）、DBML、图片、JSON、Word 数据字典。

### 查询数据（3.0 新增）

- **对象树**：浏览库、表、视图、函数等对象，右键查询前 1000 行、查看 DDL、生成 SELECT / INSERT 模板。
- **查询标签**：每个标签有自己的连接和数据库会话，SQL 自动补全表名和字段名，按方言格式化；可以打开、保存本机的 `.sql` 文件；打开的标签下次打开项目时恢复。
- **结果和表数据**：结果边滚动边读取，单个结果最多 50 万行，可以排序、筛选、复制为 TSV 或 Markdown；表数据标签按条件和排序浏览（只读）。
- **执行计划**：按步骤列成树，标出全表扫描、估算偏差大和最慢的步骤；“实际执行并分析”在只读事务里执行后回滚；可以让 AI 分析慢的原因。
- **导出**：把显示的行或整条查询的全部行导出为 CSV、Excel、JSON、Markdown、INSERT 语句。
- **执行历史和收藏**：只保存在本机。
- **只读保护**：只读连接上写语句和 DDL 会被拦截。

### 修改数据（3.1 新增）

- **写入都在事务里**：AI 的 SQL 卡片、同步到数据库、查询标签里的写语句都在事务里执行，出错或取消时回滚；生产连接上执行写语句要输入连接名确认。
- **手动提交**：查询标签默认手动提交，写语句执行后点“提交”才生效，也可以“回滚”；可以按标签切回自动提交。
- **编辑表数据**：在表数据标签里修改单元格、新增和删除行，提交前列出语句，在一个事务里执行，每条语句只能影响 1 行。
- **导入数据**：把 CSV 或 Excel 追加到已有的表，自动识别编码和分隔符，预览并检查类型；出错时整体回滚，或跳过出错的行另存。
- **执行日志**：界面、AI、命令行、MCP 的每条执行都记在本机，带事务的最终状态，可以筛选和搜索。

### 命令行和 MCP（3.0 新增，3.1 增强）

- **`dbdraft` 命令**：在终端里读表结构、按业务说法找表、导出 DDL 和数据字典、比较设计与真实库、执行只读查询并导出结果。
- **接入 Agent 工具**：作为 MCP 服务给 Cursor、Claude Code、Codex 等使用，“帮助 → 命令行与 Agent 工具”里可以一键安装 Skill 和 MCP 配置（写入前备份原文件）。
- **服务器版（3.1）**：Linux 服务器上不需要图形界面的命令行，自带 Node，提供 `.rpm`、`.deb`、`.tar.gz`；连接授权和密码在终端里完成，密码加密保存。
- **远程 MCP（3.1）**：`dbdraft mcp --http` 让团队的 Agent 经 HTTPS 和访问令牌调用服务器上的 DBDraft，只开放指定目录里的项目、只读；附带 Docker 和 Nginx 部署示例。
- **安全限制**：只能用你授权给命令行的连接，任何连接上都只执行只读查询；不接受用参数或配置文件传密码。

### 界面

- **外观主题**：浅色、深色或跟随系统；五套配色（赤陶、靛蓝、极夜、宣纸、猫爪）。编辑器右上角可一键切换明暗。
- **全中文界面**。

### AI 助手（2.0 新增，3.0 增强）

在编辑器右侧的 AI 助手面板里，用对话的方式设计和完善表结构。**默认关闭，按项目开启**。

- **变更提案**：助手先读取关系图，再把新增、修改、删除表和关系整理成“变更提案”；你在界面里逐项预览后点“应用”才会生效，应用后也可以撤销。助手不会直接改动关系图。
- **查询数据（3.0）**：在允许 AI 使用的连接上，用业务说法提问（如“上个月新增多少会员”），助手写出 SQL 卡片，你点“执行”后才运行；改数据的语句要再确认一次，生产连接和只读连接上不能执行写语句。
- **库表地图（3.0）**：按业务域整理的表目录，帮助助手把业务说法对应到表；业务说明由模型在后台生成（只发结构，不发数据），可以手工修改；定期检查设计与真实库的差异。
- **多种模型**：在“AI 设置 → 模型”里添加。预置 DeepSeek、阿里云百炼（通义千问）等厂商，也可以接入任何兼容 OpenAI、Anthropic（Claude）、Google Gemini、Azure OpenAI 接口的服务，包括本机部署的模型。API Key 用系统加密保存在本机，不写进项目文件。
- **截图和文件**：对话中可以粘贴截图（需选择支持图片的模型）、附带 `.sql`、`.md`、`.csv` 等文本文件，或让助手只读项目文件夹里的文件。
- **项目规范与记忆**：命名、类型、必备字段等团队约定，以及设计过程中的决定，保存在项目文件里，复制给同事后对方也能沿用；助手新增记忆时会提示，可以当场撤回。
- **对话记录**：按项目保存在本机，可以查看和继续历史对话。
- **常用入口**：表、分组和表编辑器里可以直接让助手补全备注、检查规范、生成字段；“和数据库对比”生成的 DDL 可以让助手做风险审查；可以导出 Word 格式的数据字典。

#### Skill 与插件

- **Skill**（“AI 设置 → Skill 与规范”）：Skill 是给助手看的设计规范，内置每种数据库的设计规范。可以导入、新建、编辑自己的 Skill，选择装到本机或本项目，并按项目启用或停用。
- **Skill 市场**（“AI 设置 → Skill 市场”）：从官方源或自己添加的来源浏览、预览、安装 Skill；也可以在对话里让助手搜索安装。Skill 只是文本，不会执行代码。
- **插件市场**（“AI 设置 → 插件市场”）：插件给助手增加数据库设计相关的工具（如命名检查、容量估算）。可以安装官方插件，也可以填 GitHub 地址添加。安装前会做清单与代码规则检查；GitHub 上的插件还会用你选的模型审查用途和代码，与数据库设计无关或有可疑行为的不能安装。插件在单独的受限进程里运行，只能读取自己的目录，不能联网、读写其他文件或执行命令，也读不到 API Key。

官方 Skill 和插件放在 [DBDraft-plugins](https://github.com/leo1988100801-ai/DBDraft-plugins) 仓库，插件的写法见其中的 [插件规范](https://github.com/leo1988100801-ai/DBDraft-plugins/blob/main/docs/plugin-spec.md)。

#### 委派外部 Agent

需要读代码仓库或做深度审查时，助手可以把任务交给你本机已安装并登录的 Cursor CLI、Claude Code、Codex、Gemini CLI 或 Qwen Code。每次委派前都会让你确认要发送的内容，结果以卡片展示。DBDraft 不附带这些工具，也不会读取它们的账号信息。

#### 发送了什么

- 发给你配置的模型服务：对话内容、助手按需读取的表结构、项目规范与记忆、你附带的截图和文件，以及你允许时助手读取的项目文件夹里的文件。
- 助手只在你勾选了“允许 AI 使用”的连接上查询，每条查询都在对话里以卡片展示、由你确认后执行（非生产连接可以设置只读查询自动执行）；查询结果默认只发列名、行数和报错，**不发送数据行**，在连接设置里开启“发送样本行”后才带前 N 行。
- 生成库表地图的业务说明时，把表名、注释、字段和关系发给当前模型，不发数据，可以关闭。
- 导出 SQL 需要 AI 转换方言时，把建表语句分批发给本项目所选的模型，不发数据。
- 发送前可以点“查看将发送的内容”核对。

详细用法见 [帮助文档](./docs/help/README.md)，设计说明见 [版本计划](./docs/ROADMAP.md)。

## 下载与安装

在 [Releases 页面](https://github.com/leo1988100801-ai/DBDraft/releases) 下载：

| 系统                    | 文件                                   | 说明                                       |
| ----------------------- | -------------------------------------- | ------------------------------------------ |
| Windows 10/11           | `DBDraft-Setup-<版本>.exe`             | 安装版，可选择安装目录，并关联 `.dbm` 文件 |
|                         | `DBDraft-<版本>-portable.exe`          | 便携版，双击直接运行                       |
| macOS 11+（Apple 芯片） | `DBDraft-<版本>-mac-arm64.dmg`         | M1/M2/M3/M4 等                             |
| macOS 11+（Intel）      | `DBDraft-<版本>-mac-x64.dmg`           | Intel 处理器的 Mac                         |
| Linux x64               | `DBDraft-<版本>-linux-x86_64.AppImage` | 免安装，加执行权限后直接运行               |
|                         | `DBDraft-<版本>-linux-amd64.deb`       | Ubuntu / Debian 安装包                     |

服务器版命令行（3.1 起，Linux x86_64，没有图形界面）：

| 系统                        | 文件                              |
| --------------------------- | --------------------------------- |
| CentOS Stream 8/9、Rocky 8+ | `dbdraft-<版本>-1.x86_64.rpm`     |
| Ubuntu 20.04+               | `dbdraft_<版本>-1_amd64.deb`      |
| 其他 glibc 2.28+ 的发行版   | `dbdraft-<版本>-linux-x64.tar.gz` |

用法和远程 MCP 的部署见 [命令行和 MCP](./docs/help/cli.md#服务器版linux)、[远程 MCP 服务](./docs/help/remote-mcp.md)。

不确定 Mac 是哪种芯片：点屏幕左上角苹果菜单 →“关于本机”，“芯片”一栏写 Apple 的选 arm64，“处理器”一栏写 Intel 的选 x64。

### Windows 说明

安装包暂未做代码签名，首次运行时 Windows SmartScreen 可能提示“已保护你的电脑”，点“更多信息”→“仍要运行”即可。

### macOS 首次打开

安装包暂未使用苹果开发者证书签名，第一次打开时系统会提示“无法验证开发者”或“已损坏，无法打开”。把 DBDraft 拖进“应用程序”文件夹后，任选一种方式：

- 在“应用程序”里右键点 DBDraft →“打开”，在弹窗中再点“打开”；
- 或在“终端”中执行：

    ```bash
    xattr -cr /Applications/DBDraft.app
    ```

之后即可正常双击打开。

### Linux 说明

```bash
# AppImage
chmod +x DBDraft-*.AppImage
./DBDraft-*.AppImage

# deb
sudo apt install ./DBDraft-*.deb
```

- 部分发行版运行 AppImage 需要先安装 FUSE 2（Ubuntu 22.04 及以上：`sudo apt install libfuse2`，24.04 为 `libfuse2t64`）。
- 保存连接密码依赖系统密钥环（GNOME Keyring 或 KWallet）。没有密钥环时不会保存密码，每次连接需重新输入。

## 从源码构建

环境要求：Node.js 22 或更高版本（推荐 24）。Windows 安装包需在 Windows 上打包，macOS 安装包需在 macOS 上打包，Linux 安装包建议在 Linux 上打包；推送 `v*` 标签时，GitHub Actions 会自动在三个系统上打包并上传到 Releases。

```bash
# 获取源码
git clone https://github.com/leo1988100801-ai/DBDraft.git
cd DBDraft

# 安装依赖
npm ci

# 准备 AI 运行环境（打包前必须执行；开发时也可加 --skip-node 使用本机的 Node 24）
npm run prepare:ai-runtime

# 构建并启动桌面版
npm run desktop

# 打包，输出到 release/ 目录
npm run dist:desktop   # Windows：安装版与便携版
npm run dist:mac       # macOS：dmg 与 zip（Intel 与 Apple 芯片）
npm run dist:linux     # Linux：AppImage 与 deb
```

常用开发命令：

```bash
npm run lint      # 代码检查
npx tsc -b        # 类型检查
npm test          # 单元测试
```

修改配色后运行 `node scripts/generate-palettes.cjs` 重新生成 `src/palettes.css`。

## 目录结构

| 路径                                             | 内容                                                   |
| ------------------------------------------------ | ------------------------------------------------------ |
| `electron/`                                      | 桌面端主进程：窗口、项目文件读写、数据库直连、密码加密 |
| `src/lib/desktop/`                               | 桌面端前端逻辑：项目、连接、结构对比与 DDL 生成        |
| `src/dialogs/compare-database-dialog/`           | “与数据库比较”窗口                                     |
| `src/pages/projects-page/`                       | 项目列表页                                             |
| `src/pages/editor-page/er-views/`                | ER 视图（逻辑视图 / 物理视图）                         |
| `electron/ai/`                                   | AI 助手主进程：运行环境、模型、工具、Skill、插件市场   |
| `electron/ai/skills/`                            | 内置的数据库设计规范 Skill                             |
| `src/lib/ai/`、`src/pages/editor-page/ai-panel/` | AI 助手前端：对话、变更提案、记忆                      |
| `electron/db/`                                   | 数据库驱动、查询会话、只读检查、执行计划、结果导出     |
| `src/pages/editor-page/work-area/`               | 查询标签、表数据标签、结果网格                         |
| `electron/cli/`                                  | `dbdraft` 命令行和 MCP 服务                            |
| `scripts/server-cli/`、`deploy/server/`          | 服务器版命令行的打包，远程 MCP 的 Docker 和 Nginx 示例 |
| `scripts/prepare-ai-runtime.mjs`                 | 准备随安装包附带的 AI 运行环境（Node 24 与组件）       |
| `scripts/generate-palettes.cjs`                  | 配色定义，生成 `src/palettes.css`                      |
| `src/lib/brand.ts`                               | 产品名称、版本、源码地址等信息                         |

## 数据与隐私

- 项目文件保存在你选择的位置，里面有关系图、项目规范和记忆、库表地图，以及连接的地址、端口、库名、用户名和环境，不含密码。
- 以下内容只保存在本机用户目录，不写进项目文件：最近项目列表、查询历史和收藏、执行日志（保留 90 天）、打开的查询标签、AI 对话记录、真实库检查结果、SSH 跳板机的指纹，以及连接的“允许 AI 使用”“允许命令行使用”授权。
    - Windows：`%APPDATA%\DBDraft`
    - macOS：`~/Library/Application Support/DBDraft`
    - Linux：`~/.config/DBDraft`
- 数据库密码和 AI 模型的 API Key 使用操作系统提供的加密接口保存，不以明文写入磁盘。
- 命令行和 MCP 只能使用你授权的连接，只执行只读查询，执行记录写进项目的执行历史（不含结果数据）。一键安装到 Agent 工具时，修改配置文件前会备份原文件。
- 本程序不收集任何使用数据。默认只连接你所配置的数据库；开启 AI 助手后，还会连接你配置的模型服务（发送内容见上文「发送了什么」）。打开 Skill 市场、插件市场或从 GitHub 添加插件时，会访问 GitHub 下载索引和文件。

## 来源与许可证

本项目是 **ChartDB** 的衍生作品：

- 原项目：[chartdb/chartdb](https://github.com/chartdb/chartdb)，版本 1.21.0，Copyright (C) ChartDB contributors
- 原项目许可证：GNU Affero General Public License v3.0

按照 AGPL-3.0 的要求，DBDraft：

1. **继续以 AGPL-3.0 发布**，许可证全文见 [LICENSE](./LICENSE)，未做任何修改；
2. **保留原作者的版权声明**，并在 [NOTICE.md](./NOTICE.md) 中注明修改人、修改日期和修改内容；
3. **在程序内提供法律声明**：菜单「帮助 → 关于 DBDraft」中可查看版本、来源、许可证全文与源代码地址；
4. **公开完整源代码**：任何人获得本程序的安装包，都可以从本仓库（<https://github.com/leo1988100801-ai/DBDraft>）获得对应版本的完整源代码。

如果你基于 DBDraft 再次修改并分发（包括通过网络向他人提供服务），也需要以 AGPL-3.0 公开你修改后的源代码。

界面配色参考了 [Antumi](https://github.com/flyhero/antumi)（Apache-2.0）的设计规范，未复制其源代码。

“ChartDB”名称与标志归其权利人所有。DBDraft 与 ChartDB 官方没有任何关联，也未获得其认可。

## 免责声明

本程序按“原样”提供，不附带任何明示或暗示的担保。对生产数据库执行同步前，请先备份并仔细核对生成的 SQL。
