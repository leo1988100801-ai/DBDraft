---
name: audit-fields
description: 审计与软删除字段约定：创建/修改时间和人、软删除、乐观锁版本号的命名、类型和默认值。新建表或补全标准字段时加载。
---

# 审计与软删除字段约定

每张业务表在业务字段之后，按下面的顺序放标准字段。日志、流水这类只追加的表可以省略修改类字段和软删除。

| 字段 | 说明 | MySQL / MariaDB | PostgreSQL | SQL Server |
| --- | --- | --- | --- | --- |
| `created_by` | 创建人 ID | `bigint NULL` | `bigint NULL` | `bigint NULL` |
| `created_at` | 创建时间 | `datetime NOT NULL DEFAULT CURRENT_TIMESTAMP` | `timestamptz NOT NULL DEFAULT now()` | `datetime2 NOT NULL DEFAULT SYSDATETIME()` |
| `updated_by` | 最后修改人 ID | `bigint NULL` | `bigint NULL` | `bigint NULL` |
| `updated_at` | 最后修改时间 | `datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP` | `timestamptz NOT NULL DEFAULT now()`（由应用或触发器更新） | `datetime2 NOT NULL DEFAULT SYSDATETIME()` |
| `version` | 乐观锁版本号（需要并发控制的表才加） | `int NOT NULL DEFAULT 0` | `integer NOT NULL DEFAULT 0` | `int NOT NULL DEFAULT 0` |
| `is_deleted` | 软删除标记，0-正常，1-已删除 | `tinyint NOT NULL DEFAULT 0` | `boolean NOT NULL DEFAULT false` | `bit NOT NULL DEFAULT 0` |

## 规则

- `created_by` / `updated_by` 允许为空：系统任务、数据迁移写入时没有操作人。
- 时间字段不用字符串或时间戳整数；需要毫秒时用 `datetime(3)` / `timestamptz(3)`。
- DBDraft 不记录 `ON UPDATE` 修饰，MySQL 的自动更新写进 `updated_at` 的注释，例如“最后修改时间（ON UPDATE CURRENT_TIMESTAMP）”。
- 软删除的表，业务唯一键要考虑已删除数据：可以把 `is_deleted` 放进唯一键，或改用 `deleted_at datetime NULL`（为空表示未删除）参与唯一键。
- 常用的列表查询按 `created_at` 倒序时，把 `created_at` 放进对应联合索引的末尾。
- 字段注释写清楚取值，例如 `is_deleted` 写“0-正常，1-已删除”。

## 审查清单

1. 业务表有 `created_at`、`updated_at`，类型和默认值符合上表。
2. 需要软删除的表有 `is_deleted`，且唯一键已处理已删除数据。
3. 有并发修改风险的表（库存、余额、状态流转）有 `version`。
