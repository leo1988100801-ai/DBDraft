<p align="center">
  <img src="./src/assets/logo-light.png" alt="DBDraft 库稿" width="360" />
</p>

<p align="center">
  数据库表结构的设计、导入、对比与同步桌面工具
</p>

<p align="center">
  <img src="https://img.shields.io/badge/版本-1.0.0-blue" alt="版本 1.0.0" />
  <img src="https://img.shields.io/badge/许可证-AGPL--3.0-green" alt="AGPL-3.0" />
  <img src="https://img.shields.io/badge/平台-Windows-lightgrey" alt="Windows" />
</p>

---

## 简介

**DBDraft（库稿）** 是一个运行在本机的数据库建模工具：把数据库表结构画成关系图，在图上设计、修改，再与真实数据库对比、双向同步。

所有数据只保存在本机的项目文件里，数据库连接直接从本机发起，不经过任何第三方服务器。

> DBDraft 基于开源项目 [ChartDB](https://github.com/chartdb/chartdb) 1.21.0 修改而来，按 [GNU AGPL-3.0](./LICENSE) 发布。详见下文「来源与许可证」。

## 主要功能

- **项目文件**：每个模型保存为一个 `.dbm` 文件，支持自动保存、`Ctrl+S` 保存、最近项目列表；兼容打开旧的 `.chartdb` 项目文件。
- **新建项目的三种方式**：空白项目、从 SQL 文件导入、直接从数据库连接读取表结构。
- **连接管理**：在侧边栏维护多个数据库连接，密码使用系统加密存储（Windows DPAPI）。
- **支持的数据库**：PostgreSQL、CockroachDB、MySQL、MariaDB、ClickHouse（直连读取与执行）；其余类型可通过 SQL 导入。
- **与数据库比较**：左右并排显示模型表与数据库表，按“新增 / 删除 / 有差异 / 一致”筛选，可查看字段、索引、SQL 的逐项差异；支持忽略大小写、注释、默认值、索引等高级比较选项。
- **双向同步**：
  - 同步到数据库：生成增量 DDL，逐条确认后执行（`DROP` 仅保留为注释，不会自动执行）；
  - 同步到模型：把数据库里的变化合并回模型，支持撤销。
- **表分组与大表编辑**：按业务分组管理表，提供适合字段很多的表的编辑界面。
- **导出**：导出 SQL（多种方言）、DBML、图片、JSON。
- **全中文界面**。

## 下载与安装

在 [Releases 页面](https://github.com/leo1988100801-ai/DBDraft/releases) 下载：

| 文件 | 说明 |
| --- | --- |
| `DBDraft-Setup-1.0.0.exe` | 安装版，可选择安装目录，并关联 `.dbm` 文件 |
| `DBDraft-1.0.0-portable.exe` | 便携版，双击直接运行 |

## 从源码构建

环境要求：Node.js 22 或更高版本（推荐 24）、Windows 10/11。

```bash
# 获取源码
git clone https://github.com/leo1988100801-ai/DBDraft.git
cd DBDraft

# 安装依赖
npm ci

# 构建并启动桌面版
npm run desktop

# 打包 Windows 安装版与便携版，输出到 release/ 目录
npm run dist:desktop
```

常用开发命令：

```bash
npm run lint      # 代码检查
npx tsc -b        # 类型检查
npm test          # 单元测试
```

## 目录结构

| 路径 | 内容 |
| --- | --- |
| `electron/` | 桌面端主进程：窗口、项目文件读写、数据库直连、密码加密 |
| `src/lib/desktop/` | 桌面端前端逻辑：项目、连接、结构对比与 DDL 生成 |
| `src/dialogs/compare-database-dialog/` | “与数据库比较”窗口 |
| `src/pages/projects-page/` | 项目列表页 |
| `src/lib/brand.ts` | 产品名称、版本、源码地址等信息 |

## 数据与隐私

- 项目文件保存在你选择的位置；最近项目列表和连接信息保存在 `%APPDATA%\DBDraft`。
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

“ChartDB”名称与标志归其权利人所有。DBDraft 与 ChartDB 官方没有任何关联，也未获得其认可。

## 免责声明

本程序按“原样”提供，不附带任何明示或暗示的担保。对生产数据库执行同步前，请先备份并仔细核对生成的 SQL。
