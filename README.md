<p align="center">
  <img src="./src/assets/logo-light.png" alt="DBDraft 库稿" width="360" />
</p>

<p align="center">
  数据库表结构的设计、导入、对比与同步桌面工具
</p>

<p align="center">
  <img src="https://img.shields.io/badge/版本-1.1.3-blue" alt="版本 1.1.3" />
  <img src="https://img.shields.io/badge/许可证-AGPL--3.0-green" alt="AGPL-3.0" />
  <img src="https://img.shields.io/badge/平台-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Windows | macOS | Linux" />
</p>

<p align="center">
  <a href="https://github.com/leo1988100801-ai/DBDraft/releases">下载</a> ·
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
- **连接管理**：在侧边栏维护多个数据库连接，密码使用系统加密存储（Windows DPAPI、macOS 钥匙串、Linux 系统密钥环）。
- **支持的数据库**：PostgreSQL、CockroachDB、MySQL、MariaDB、ClickHouse（直连读取与执行）；其余类型可通过 SQL 导入。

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
- **导出**：导出 SQL（多种方言）、DBML、图片、JSON。

### 界面

- **外观主题**：浅色、深色或跟随系统；五套配色（赤陶、靛蓝、极夜、宣纸、猫爪）。编辑器右上角可一键切换明暗。
- **全中文界面**。

### 后续计划

2.0.0 计划加入 AI 能力：用自然语言建表、补全备注、规范检查、DDL 风险审查等。默认关闭，只发送表结构、不发送数据，可使用本地模型。详见 [版本计划](./docs/ROADMAP.md)。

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

| 路径                                   | 内容                                                   |
| -------------------------------------- | ------------------------------------------------------ |
| `electron/`                            | 桌面端主进程：窗口、项目文件读写、数据库直连、密码加密 |
| `src/lib/desktop/`                     | 桌面端前端逻辑：项目、连接、结构对比与 DDL 生成        |
| `src/dialogs/compare-database-dialog/` | “与数据库比较”窗口                                     |
| `src/pages/projects-page/`             | 项目列表页                                             |
| `src/pages/editor-page/er-views/`      | ER 视图（逻辑视图 / 物理视图）                         |
| `scripts/generate-palettes.cjs`        | 配色定义，生成 `src/palettes.css`                      |
| `src/lib/brand.ts`                     | 产品名称、版本、源码地址等信息                         |

## 数据与隐私

- 项目文件保存在你选择的位置。
- 最近项目列表和连接信息保存在本机用户目录：
    - Windows：`%APPDATA%\DBDraft`
    - macOS：`~/Library/Application Support/DBDraft`
    - Linux：`~/.config/DBDraft`
- 数据库密码使用操作系统提供的加密接口保存，不以明文写入磁盘。
- 本程序不收集任何使用数据，也不会连接除你所配置数据库之外的服务器。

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
