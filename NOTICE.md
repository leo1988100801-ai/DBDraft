# 版权与修改声明（NOTICE）

## 本作品

DBDraft 库稿 2.0.2
Copyright (C) 2026 DBDraft contributors

本程序是自由软件：你可以依据自由软件基金会发布的 GNU Affero 通用公共许可证第 3 版（GNU AGPL-3.0）重新分发和/或修改它。

本程序的发布是希望它有用，但**不提供任何担保**，甚至不包括对适销性或特定用途适用性的默示担保。详情见 GNU AGPL-3.0 许可证全文（[LICENSE](./LICENSE)，或 <https://www.gnu.org/licenses/agpl-3.0.html>）。

## 原作品

本作品基于以下开源项目修改：

- 名称：ChartDB
- 版本：1.21.0（上游提交 `ee95448`）
- 地址：<https://github.com/chartdb/chartdb>
- 版权：Copyright (C) ChartDB contributors
- 许可证：GNU Affero General Public License v3.0

源代码中来自 ChartDB 的部分，其版权仍归原作者所有。“ChartDB”名称与标志归其权利人所有；本作品与 ChartDB 官方无关联，也未获得其认可。

## 设计参考

界面配色与样式参考了以下项目的设计规范（未复制其源代码）：

- 名称：Antumi
- 地址：<https://github.com/flyhero/antumi>
- 许可证：Apache License 2.0

## 修改说明

修改日期：2026-12-04 起（之后的修改见 [CHANGELOG.md](./CHANGELOG.md)）

相对于 ChartDB 1.21.0 的主要修改：

1. **改为 Windows 桌面程序**：新增 `electron/` 目录（主进程、预加载脚本、项目文件读写），使用 electron-builder 打包。
2. **数据库直连**：新增 PostgreSQL、CockroachDB、MySQL、MariaDB、ClickHouse 的表结构读取与 SQL 执行（`electron/db-metadata.cjs`）。
3. **项目文件**：新增 `.dbm` 项目格式、自动保存、最近项目列表、项目列表页与新建项目向导（`src/lib/desktop/project/`、`src/pages/projects-page/`）；兼容旧的 `.chartdb` 项目文件。
4. **连接管理**：侧边栏连接列表，密码使用系统加密存储。
5. **结构对比与同步**：新增“与数据库比较”窗口、字段/索引/SQL 差异明细、增量 DDL 生成、同步到数据库与同步到模型（`src/lib/desktop/schema-compare.ts`、`src/dialogs/compare-database-dialog/`）。
6. **表分组与大表编辑器**。
7. **界面中文化**：补全并修订简体中文文案。
8. **更名与去除原品牌**：产品更名为“DBDraft 库稿”，替换标志与图标；移除原项目的网站链接、社区链接、GitHub 星标组件、联系邮箱和推广图片。
9. **新增“关于 DBDraft”窗口**：展示版本、来源、许可证全文和源代码地址（AGPL-3.0 第 5 条第 d 款要求的法律声明）。
10. **移除不适用的上游文件**：贡献者许可协议（CLA）及其工作流、上游的发版与 Docker 镜像发布工作流、Web 版 Docker 部署文件。
11. **AI 助手**（2.0.0，2026-12-08）：对话设计表结构与变更提案、多模型接入、项目规范与记忆、对话记录、Skill 管理与 Skill 市场、插件市场、委派外部 Agent、DDL 风险审查、Word 数据字典（`electron/ai/`、`src/lib/ai/`、`src/pages/editor-page/ai-panel/`、`src/dialogs/ai-settings-dialog/`）。

## 随附组件

安装包的 `resources/ai-runtime` 目录随附以下第三方组件，各自按其许可证分发：

- **Node.js** 24（MIT 等，许可证见 `ai-runtime/node/LICENSE`）：<https://nodejs.org>
- **DeepSeek Harness**（`@deepseek-ai/dsh` 等，MIT）及其依赖，许可证见 `ai-runtime/app/node_modules` 下各包。
