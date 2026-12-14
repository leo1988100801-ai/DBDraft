---
name: mysql-design
description: MySQL / MariaDB 表结构设计规范：主键、类型、字符集、索引和命名，以及写查询的注意事项。设计、审查 MySQL、MariaDB 表或写查询时加载。
---

# MySQL / MariaDB 设计规范

## 基本约定

- 表名、字段名用小写下划线，表名用单数或业务前缀（如 `biz_order`），避免保留字。
- 每张表必须有主键，推荐 `id bigint` 自增；分布式场景可用雪花 ID（仍为 bigint）。
- 默认带 `created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP` 和 `updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP`；需要自动更新时在字段注释里写明“ON UPDATE CURRENT_TIMESTAMP”。
- 库稿的字段不记录 `unsigned`、`zerofill` 和 `ON UPDATE`：类型里不要写 unsigned，默认值里不要写 ON UPDATE；确实需要无符号时写进字段注释，导出 DDL 后再手工补上。
- 软删除用 `is_deleted tinyint NOT NULL DEFAULT 0`，不要用 NULL 表示状态。
- 表和字段都写中文注释。字符集用 `utf8mb4`。

## 类型

- 金额用 `decimal(18,2)`，不用 float/double。
- 状态、类型用 `tinyint` 并在注释里写清楚每个取值；不建议用 `enum`。
- 字符串按实际长度给 `varchar(n)`，超过几千字符用 `text`，不要给大字段建索引。
- 时间用 `datetime`；需要跨时区时统一存 UTC。
- 布尔用 `tinyint(1)`。

## 索引

- 外键字段（如 `order_id`）要建普通索引；是否建物理外键约束跟随团队约定，默认不建。
- 联合索引遵守最左前缀，区分度高的列放前面；单表索引一般不超过 5 个。
- 唯一业务键（如订单号）建唯一索引，索引名 `uk_表名_字段`，普通索引 `idx_表名_字段`。

## 常见问题

- 大表加字段、改类型会锁表或重建表，提醒用户在低峰期或用在线 DDL 工具执行。
- 避免 `NULL` 字段参与唯一索引。

## 写查询

- 名字用反引号，字符串用单引号；常用排序规则下字符串比较不区分大小写。
- 跨库查询写成 `库名.表名`。
- 时间范围用左闭右开，避免对索引列套函数：上个月写成 `created_at >= DATE_FORMAT(CURDATE() - INTERVAL 1 MONTH, '%Y-%m-01') AND created_at < DATE_FORMAT(CURDATE(), '%Y-%m-01')`。
- 开启 `ONLY_FULL_GROUP_BY` 时，`SELECT` 里的非聚合列必须出现在 `GROUP BY` 中。
- `/` 的结果是小数，整除用 `DIV`；除数为 0 时结果是 NULL。
- 明细查询带 `ORDER BY` 和 `LIMIT`；`LIMIT` 写法为 `LIMIT 行数 OFFSET 跳过行数`。
