---
name: sqlserver-design
description: SQL Server 表结构设计规范：主键与聚集索引、类型、命名。设计或审查 SQL Server 表时加载。
---

# SQL Server 设计规范

- 默认 schema 为 `dbo`，表名用 PascalCase 或小写下划线，团队内保持一致。
- 主键 `Id bigint IDENTITY(1,1)`，默认作为聚集索引；不要用随机 `uniqueidentifier` 做聚集键，必要时用 `NEWSEQUENTIALID()`。
- 字符串用 `nvarchar(n)` 支持中文，长文本用 `nvarchar(max)`；不要用已废弃的 `text`/`ntext`。
- 金额用 `decimal(18,2)`，时间用 `datetime2(3)`，需要时区用 `datetimeoffset`。
- 布尔用 `bit`。
- 外键列建非聚集索引；覆盖查询可用 `INCLUDE` 列。
- 注释用扩展属性 `MS_Description`，DBDraft 里写在表和字段的注释上即可。
