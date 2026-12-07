-- 行为明细表：按月分区，保留 180 天
CREATE TABLE event_log
(
    event_time   DateTime64(3) COMMENT '事件时间',
    event_date   Date DEFAULT toDate(event_time) COMMENT '事件日期',
    app_id       LowCardinality(String) COMMENT '应用 ID',
    event_name   LowCardinality(String) COMMENT '事件名',
    platform     LowCardinality(String) COMMENT '平台：ios/android/web',
    user_id      UInt64 COMMENT '用户 ID，未登录为 0',
    device_id    String COMMENT '设备 ID',
    page         LowCardinality(String) DEFAULT '' COMMENT '页面',
    duration_ms  UInt32 DEFAULT 0 COMMENT '停留时长（毫秒）',
    props        Map(String, String) COMMENT '扩展属性'
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(event_date)
ORDER BY (app_id, event_name, event_date, user_id)
TTL event_date + INTERVAL 180 DAY
COMMENT '用户行为明细';

-- 按天汇总：事件次数和人数
CREATE TABLE event_daily
(
    event_date  Date COMMENT '日期',
    app_id      LowCardinality(String) COMMENT '应用 ID',
    event_name  LowCardinality(String) COMMENT '事件名',
    pv          UInt64 COMMENT '次数',
    uv          AggregateFunction(uniq, UInt64) COMMENT '人数（聚合状态）'
)
ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(event_date)
ORDER BY (app_id, event_name, event_date)
COMMENT '行为日汇总';

CREATE MATERIALIZED VIEW event_daily_mv TO event_daily AS
SELECT
    event_date,
    app_id,
    event_name,
    count() AS pv,
    uniqState(user_id) AS uv
FROM event_log
GROUP BY event_date, app_id, event_name;
