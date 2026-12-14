---
name: sqlserver-design
description: SQL Server 表结构设计规范：主键与聚集索引、类型、命名，以及写查询的注意事项。设计、审查 SQL Server 表或写查询时加载。
---

# SQL Server 设计规范

- 默认 schema 为 `dbo`，表名用 PascalCase 或小写下划线，团队内保持一致。
- 主键 `Id bigint IDENTITY(1,1)`，默认作为聚集索引；不要用随机 `uniqueidentifier` 做聚集键，必要时用 `NEWSEQUENTIALID()`。
- 字符串用 `nvarchar(n)` 支持中文，长文本用 `nvarchar(max)`；不要用已废弃的 `text`/`ntext`。
- 金额用 `decimal(18,2)`，时间用 `datetime2(3)`，需要时区用 `datetimeoffset`。
- 布尔用 `bit`。
- 外键列建非聚集索引；覆盖查询可用 `INCLUDE` 列。
- 注释用扩展属性 `MS_Description`，DBDraft 里写在表和字段的注释上即可。

## 写查询

- 名字用方括号，表名写成 `架构.表名`（默认 `dbo`）；中文字符串常量写成 `N'…'`。
- 限制行数用 `TOP (n)`，分页用 `ORDER BY … OFFSET m ROWS FETCH NEXT n ROWS ONLY`，没有 `LIMIT`。
- 时间范围：上个月写成 `created_at >= DATEADD(month, DATEDIFF(month, 0, GETDATE()) - 1, 0) AND created_at < DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)`。
- 两个整数相除结果取整，要小数时写 `a * 1.0 / b`；除数可能为 0 时用 `NULLIF(b, 0)`。
- 不要默认加 `WITH (NOLOCK)`，它可能读到未提交或重复的数据。
