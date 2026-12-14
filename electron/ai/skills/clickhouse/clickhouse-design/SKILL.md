---
name: clickhouse-design
description: ClickHouse 表结构设计规范：引擎、排序键、分区、类型选择、本地表与分布式表，以及写查询的注意事项。设计、审查 ClickHouse 表或写查询时加载。
---

# ClickHouse 设计规范

## 表引擎与集群

- 单机用 `MergeTree` 系列；多副本集群用 `ReplicatedMergeTree`，并配一张 `Distributed` 分布表。
- 命名约定：本地表 `xxx_local`，分布表 `xxx`，两者字段完全一致。分布表注释写「分布表」，本地表写「本地表」。
- 去重场景用 `ReplacingMergeTree(version)`；预聚合用 `AggregatingMergeTree` 搭配物化视图。
- 引擎、ORDER BY、PARTITION BY、TTL 目前写在表注释里，例如：`审计日志本地表｜ReplicatedMergeTree｜ORDER BY (ts, trace_id)｜PARTITION BY toYYYYMMDD(ts)｜TTL ts + INTERVAL 180 DAY`。

## 排序键与分区

- ORDER BY 按「低基数过滤列 → 时间 → 高基数列」排列，查询最常用的过滤条件放前面。
- 分区按天或按月（`toYYYYMMDD` / `toYYYYMM`），单表分区数不要超过几千个；不要按高基数字段分区。
- 主键默认等于 ORDER BY 的前缀，不需要单独声明唯一约束：ClickHouse 不保证唯一。

## 类型

- 金额用 `Decimal(18,2)` 或 `Decimal(38,x)`，不要用 Float。
- 枚举类、低基数字符串用 `LowCardinality(String)` 或 `Enum8`。
- 时间用 `DateTime`（秒）或 `DateTime64(3)`（毫秒），时区统一。
- 能不可空就不可空，`Nullable` 会额外占空间并影响性能；用默认值代替。
- 类型按 ClickHouse 原样大小写书写，如 `UInt64`、`String`、`Array(String)`。

## 常见问题

- 不要频繁 `ALTER UPDATE/DELETE`，改字段类型会重写数据，建议低峰期执行。
- 分布表的分片键按查询维度选择（如 `cityHash64(user_id)`），只做随机写入时可用 `rand()`。
- 物化视图写入目标表时，目标表字段和类型要与 SELECT 结果一致。

## 写查询

- 表名、列名和大部分函数名区分大小写。
- 先用 `get_db_schema` 看排序键（`indexes` 里名为 `ORDER BY` 的一项），分区键可以查 `system.tables` 的 `partition_key`；`WHERE` 尽量带分区键和排序键的前几列。只选需要的列，不写 `SELECT *`。
- 集群里查分布式表，不要只查某个节点的本地表。
- 时间范围：上个月写成 `event_time >= toStartOfMonth(now()) - INTERVAL 1 MONTH AND event_time < toStartOfMonth(now())`；`DateTime` 带时区时注意换算。
- `ReplacingMergeTree`、`CollapsingMergeTree` 合并前会有重复或未抵消的行，统计时用 `FINAL` 或 `argMax` 去重（`FINAL` 较慢，先加过滤条件）。
- 计数用 `count()`；`uniq` 是近似值，要精确值用 `uniqExact`。
- `JOIN` 时把小表放右边；大表之间关联先在子查询里过滤和聚合。
