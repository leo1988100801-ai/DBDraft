---
name: clickhouse-design
description: ClickHouse 表结构设计规范：引擎、排序键、分区、类型选择、本地表与分布式表。设计或审查 ClickHouse 表时加载。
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
