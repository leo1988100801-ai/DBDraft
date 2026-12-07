---
name: money-fields
description: 金额、汇率、数量、比例字段的类型与精度约定，以及订单类金额字段的拆分方式。设计涉及钱或数量的表时加载。
---

# 金额与数量字段约定

## 类型

| 用途 | 类型 | 说明 |
| --- | --- | --- |
| 金额（元） | `decimal(18,2)` | `NOT NULL DEFAULT 0`；绝不用 `float` / `double` |
| 单价、需要更高精度的金额 | `decimal(18,4)` | 计算过程保留 4 位，入账时再四舍五入到 2 位 |
| 汇率 | `decimal(18,8)` | 同时记录币种和汇率生效时间 |
| 比例、折扣率 | `decimal(7,4)` | 0.1234 表示 12.34%，注释写清楚口径 |
| 数量（件） | `int` / `bigint` | 不允许小数时不要用 `decimal` |
| 数量（重量、长度等可小数） | `decimal(18,3)` | 注释写明单位 |
| 币种 | `char(3)` | ISO 4217，例如 CNY、USD |

ClickHouse 用 `Decimal(18,2)` 等对应写法；PostgreSQL 用 `numeric(18,2)`。

## 命名

- 金额字段以 `_amount` 结尾：`total_amount`、`pay_amount`；单价用 `_price`；数量用 `_quantity` 或 `_count`。
- 注释写明单位和口径：“实付金额（元，含运费，扣除优惠）”。
- 多币种时，每个金额旁边要有对应的币种字段，或整张表统一一个 `currency` 字段。

## 订单类金额拆分

订单头至少拆成以下字段，并满足等式 `pay_amount = goods_amount + freight_amount - discount_amount`：

- `goods_amount`：商品总额
- `freight_amount`：运费
- `discount_amount`：优惠总额（可再细分 `coupon_amount`、`promotion_amount`）
- `pay_amount`：应付 / 实付金额
- `refund_amount`：已退款金额（有退款时）

订单明细也保存分摊后的 `discount_amount` 和 `pay_amount`，部分退款按明细计算。

## 审查清单

1. 没有用浮点类型存钱。
2. 金额字段 `NOT NULL DEFAULT 0`，精度符合上表。
3. 订单类表的金额拆分完整，等式成立。
4. 多币种场景有币种字段。
