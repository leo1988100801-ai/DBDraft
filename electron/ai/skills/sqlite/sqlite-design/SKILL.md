---
name: sqlite-design
description: SQLite 表结构设计规范：类型亲和性、主键、约束，以及写查询的注意事项。设计、审查 SQLite 表或写查询时加载。
---

# SQLite 设计规范

- SQLite 是动态类型，类型名只决定亲和性：整数用 `INTEGER`，小数用 `REAL` 或存为整数分，字符串用 `TEXT`，二进制用 `BLOB`。
- 主键用 `id INTEGER PRIMARY KEY`（即 rowid 别名，自动递增）；需要永不复用时加 `AUTOINCREMENT`。
- 金额建议以整数「分」存储，避免浮点误差。
- 时间存 ISO 8601 文本（`TEXT`）或 Unix 时间戳（`INTEGER`），全库统一。
- 布尔用 `INTEGER` 0/1。
- 外键约束需要连接时 `PRAGMA foreign_keys = ON` 才生效。
- `ALTER TABLE` 能力有限，改字段类型要重建表，提醒用户。

## 写查询

- 日期通常存成文本（`YYYY-MM-DD HH:MM:SS`）或整数时间戳，先用 `get_db_schema` 或少量样本确认格式再比较。
- 文本日期的上个月写成 `created_at >= date('now', 'start of month', '-1 month') AND created_at < date('now', 'start of month')`；`'now'` 是 UTC，按本地时间统计要加 `'localtime'`。
- 两个整数相除结果取整，要小数时乘以 `1.0`。
- `LIKE` 对英文字母不区分大小写；字符串拼接用 `||`。
- 明细查询带 `ORDER BY` 和 `LIMIT`。
