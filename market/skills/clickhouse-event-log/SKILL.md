---
name: clickhouse-event-log
description: ClickHouse 日志、埋点、行为明细表的设计约定：引擎、分区、排序键、TTL、低基数字段和物化视图汇总。设计 ClickHouse 明细或统计表时加载。
databases: [clickhouse]
---

# ClickHouse 日志与埋点表设计约定

示例建表语句见同目录的 `examples.sql`，需要时可以读取参考。

## 引擎与分区

- 明细表用 `MergeTree`；需要按主键去重时用 `ReplacingMergeTree(version)`，查询时注意去重是最终一致的。
- 按天写入量小于 1 亿行时按月分区：`PARTITION BY toYYYYMM(event_date)`；更大时按天分区。分区数不要超过几百个。
- 不要按高基数字段（用户 ID、请求 ID）分区。

## 排序键（ORDER BY）

- 排序键决定稀疏索引，按“过滤最常用、基数从低到高”排列，例如 `(app_id, event_name, event_date, user_id)`。
- 时间放在低基数维度之后；只按时间范围查询的表，时间可以靠前。
- 排序键里的字段不要允许 NULL。

## 字段类型

- 时间同时保留 `event_time DateTime64(3)` 和 `event_date Date`（`DEFAULT toDate(event_time)`），分区和过滤用日期。
- 枚举类、基数小于 1 万的字符串用 `LowCardinality(String)`：事件名、平台、渠道、城市。
- 尽量不用 `Nullable`，用默认值（空串、0）代替。
- 扩展属性用 `Map(String, String)`，或固定几个常用属性字段加一个 Map。
- 金额用 `Decimal(18,2)`。

## 生命周期

- 明细表设置 `TTL event_date + INTERVAL 180 DAY`（按业务调整），注释写明保留期限。
- 长期需要的统计结果通过物化视图写入 `SummingMergeTree` / `AggregatingMergeTree` 汇总表，汇总表保留更久。

## 审查清单

1. 分区粒度合理，没有按高基数字段分区。
2. 排序键与主要查询的过滤条件一致。
3. 低基数字符串使用 `LowCardinality`，没有滥用 `Nullable`。
4. 明细表有 TTL，统计需求有汇总表或物化视图。
