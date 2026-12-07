---
name: dbdraft-workflow
description: DBDraft 库稿里协助设计表结构的工作流程和提案写法。每次要读取或修改关系图之前先加载。
---

# DBDraft 工作流程

## 读取现状

1. 先调用 `get_diagram_overview` 了解有哪些表、分组和数据库类型。用户提到某个分组时传 `group`。
2. 需要字段细节时调用 `get_tables`，一次传入相关的几张表，不要逐张调用。
3. 用户消息开头的「当前上下文」里列出的分组、选中的表优先考虑。

## 提交变更

所有修改都通过 `propose_changes` 一次提交，不要拆成多次小提案。可用的 action：

| action | 必填 | 说明 |
| --- | --- | --- |
| create_table | table, fields | 可带 schema、comment、group、indexes |
| drop_table | table | 慎用，必须是用户明确要求 |
| update_table | table | newName、comment、group 任选 |
| add_field | table, field（对象） | after 指定插在哪个字段后 |
| update_field | table, field（字段名）, changes | changes 可含 newName、type、nullable、primaryKey、unique、autoIncrement、default、comment |
| drop_field | table, field（字段名） | 慎用 |
| add_index | table, index | index 含 name、columns、unique |
| drop_index | table, name | |
| add_relationship | table, field, toTable | 外键关系（关系图上的连线）：table.field 引用 toTable.toField；toField 不填时用被引用表的主键；oneToOne 为 true 表示一对一，默认多对一；可带 name、toSchema |
| drop_relationship | table, name 或 field | 按关系名删除，或按外键字段删除（可加 toTable 缩小范围） |

字段对象：`{ "name": "order_id", "type": "bigint", "nullable": false, "comment": "订单 ID" }`。
关系示例：`{ "action": "add_relationship", "table": "biz_order_item", "field": "order_id", "toTable": "biz_order" }`。

- 同一批里可以先 `create_table` 再给它 `add_index`、`add_relationship`。
- 关系只体现在关系图和导出里，不要求数据库建物理外键；规范不建物理外键时也可以画关系表达逻辑关联。
- 删除表或字段时，相关的关系会自动一起删除。
- `get_tables` 返回的 relationships 里，field 是外键字段，references 是被引用的字段。
- 新表默认放进用户当前所在的分组；用户没有分组时不填 group。
- 校验失败会返回具体原因（如表不存在、字段重名），按原因修正后重新提交整批。

## 回复用户

- 提交成功后用一两句话说明改了什么、为什么，提醒用户在提案卡片里预览和应用。
- 不确定业务含义时先问，不要猜测后直接提交大量变更。
- 不要输出完整 DDL，除非用户要求；提案卡片会展示变更明细。
