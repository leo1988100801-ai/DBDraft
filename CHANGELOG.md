# 更新日志

本文件记录 DBDraft 库稿的版本变化。版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [1.0.0] - 2026-12-04

首个版本，基于 [ChartDB](https://github.com/chartdb/chartdb) 1.21.0 修改。

### 新增

- Windows 桌面程序（安装版与便携版）。
- `.dbm` 项目文件：自动保存、`Ctrl+S`、最近项目列表、项目列表页、返回项目列表按钮。
- 新建项目：空白、从 SQL 文件导入、从数据库连接读取。
- 数据库直连：PostgreSQL、CockroachDB、MySQL、MariaDB、ClickHouse。
- 侧边栏连接管理，密码加密存储。
- “与数据库比较”：并排对比、筛选与搜索、勾选批量同步、字段/索引/SQL 明细、标准与高级比较。
- 同步到数据库（逐条确认执行，`DROP` 只保留为注释）与同步到模型（支持撤销）。
- 表分组、大表编辑器。
- “关于 DBDraft”窗口：版本、来源、许可证与源代码地址。

### 变更

- 产品更名为“DBDraft 库稿”，更换标志和图标。
- 界面全部使用简体中文。
- 仍可打开旧的 `.chartdb` 项目文件，保存时使用新格式。

### 移除

- 原项目的网站、社区链接、联系邮箱、GitHub 星标组件和推广图片。
- 贡献者许可协议（CLA）、上游发版与 Docker 发布工作流、Web 版 Docker 部署文件。

上游 ChartDB 的历史更新日志见：<https://github.com/chartdb/chartdb/blob/main/CHANGELOG.md>
