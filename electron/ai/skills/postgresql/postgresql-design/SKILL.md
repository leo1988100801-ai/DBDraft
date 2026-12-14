---
name: postgresql-design
description: PostgreSQL / CockroachDB 表结构设计规范：schema、主键、类型、约束和索引，以及写查询的注意事项。设计、审查 PostgreSQL 表或写查询时加载。
---

# PostgreSQL 设计规范

## 基本约定

- 按业务划分 schema（默认 `public`），表名、字段名小写下划线。
- 主键推荐 `id bigint GENERATED ALWAYS AS IDENTITY`（或 `bigserial`）；需要全局唯一时用 `uuid`。
- 时间字段用 `timestamptz`，默认 `now()`；`created_at`、`updated_at` 必备。
- 表和字段写中文注释（COMMENT ON）。

## 类型

- 金额用 `numeric(18,2)`。
- 字符串用 `text` 或 `varchar(n)`；两者性能相同，有业务长度约束时用 `varchar(n)`。
- 状态可用 `smallint` 或自定义 enum 类型；enum 新增取值容易、删除困难。
- 半结构化数据用 `jsonb`，需要查询的键建 GIN 索引。
- 布尔用 `boolean`，数组可用 `text[]` 等原生数组。

## 约束与索引

- 外键字段建索引；是否建外键约束跟随团队约定，核心业务表推荐建。
- 唯一业务键建唯一索引；可空列唯一时注意 NULL 不冲突。
- 范围查询、排序列用 B-tree；全文、jsonb 用 GIN；时间序列大表可考虑 BRIN 和分区表。

## 常见问题

- 给大表加带默认值的列在 11 以上版本很快，但改类型会重写表。
- 建索引用 `CREATE INDEX CONCURRENTLY` 避免锁表。

## 写查询

- 不加引号的名字会转成小写；库里是大小写混合的名字（如 `"UserId"`）要加双引号。
- 不在默认 `public` 下的表写成 `schema.table`。
- 时间范围用左闭右开，避免对索引列套函数：上个月写成 `created_at >= date_trunc('month', now()) - interval '1 month' AND created_at < date_trunc('month', now())`。`timestamptz` 按会话时区换算，结果按天统计时注意时区。
- 两个整数相除结果取整，要小数时写 `a::numeric / b`；除数可能为 0 时用 `NULLIF(b, 0)`。
- `count(col)` 不计 NULL；不区分大小写的模糊匹配用 `ILIKE`。
- 明细查询带 `ORDER BY` 和 `LIMIT`；`jsonb` 取值用 `->>`，结果是文本。
