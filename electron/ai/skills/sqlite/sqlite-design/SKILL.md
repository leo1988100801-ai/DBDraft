---
name: sqlite-design
description: SQLite 表结构设计规范：类型亲和性、主键、约束。设计或审查 SQLite 表时加载。
---

# SQLite 设计规范

- SQLite 是动态类型，类型名只决定亲和性：整数用 `INTEGER`，小数用 `REAL` 或存为整数分，字符串用 `TEXT`，二进制用 `BLOB`。
- 主键用 `id INTEGER PRIMARY KEY`（即 rowid 别名，自动递增）；需要永不复用时加 `AUTOINCREMENT`。
- 金额建议以整数「分」存储，避免浮点误差。
- 时间存 ISO 8601 文本（`TEXT`）或 Unix 时间戳（`INTEGER`），全库统一。
- 布尔用 `INTEGER` 0/1。
- 外键约束需要连接时 `PRAGMA foreign_keys = ON` 才生效。
- `ALTER TABLE` 能力有限，改字段类型要重建表，提醒用户。
