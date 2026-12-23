// 把各数据库 EXPLAIN 的输出整理成同样的树，供界面显示。
// 节点：label 步骤，object 表或索引，details 条件等说明，rows 估算行数，cost 成本，
// actualRows 实际行数，actualMs 含子步骤的实际耗时（毫秒），loops 执行次数，
// fullScan 全表扫描，neverExecuted 实际执行时没有走到。
// 有循环时行数和耗时都乘上次数，便于和上一层比较。

const num = (value) => {
    if (value === undefined || value === null || value === '') return undefined;
    const n = Number(String(value).replace(/,/g, ''));
    return Number.isFinite(n) ? n : undefined;
};

const round = (value) =>
    value === undefined ? undefined : Math.round(value * 1000) / 1000;

const newNode = (label, extra = {}) => ({
    label,
    details: [],
    children: [],
    ...extra,
});

const parseJson = (value) =>
    typeof value === 'string' ? JSON.parse(value) : value;

const pretty = (value) => JSON.stringify(value, null, 2);

const cellText = (value) =>
    typeof value === 'string'
        ? value
        : Buffer.isBuffer(value)
          ? value.toString('utf8')
          : JSON.stringify(value);

// ---------- PostgreSQL（FORMAT JSON） ----------

const PG_DETAILS = [
    ['Index Cond', '索引条件'],
    ['Recheck Cond', '复查条件'],
    ['Hash Cond', '哈希条件'],
    ['Merge Cond', '合并条件'],
    ['Join Filter', '连接过滤'],
    ['Filter', '过滤'],
    ['Sort Key', '排序键'],
    ['Group Key', '分组键'],
    ['Rows Removed by Filter', '被过滤掉的行'],
    ['Rows Removed by Join Filter', '连接过滤掉的行'],
    ['Rows Removed by Index Recheck', '复查去掉的行'],
    ['Heap Fetches', '回表次数'],
    ['Workers Planned', '计划并行数'],
    ['Workers Launched', '实际并行数'],
];

function pgNode(plan, analyze) {
    const join =
        plan['Join Type'] && plan['Join Type'] !== 'Inner'
            ? `（${plan['Join Type']}）`
            : '';
    const node = newNode(`${plan['Node Type'] ?? '步骤'}${join}`);
    const relation = plan['Relation Name'];
    if (relation) {
        const name = plan.Schema ? `${plan.Schema}.${relation}` : relation;
        const alias =
            plan.Alias && plan.Alias !== relation ? ` ${plan.Alias}` : '';
        node.object = `${name}${alias}`;
    } else if (plan['CTE Name']) {
        node.object = `CTE ${plan['CTE Name']}`;
    } else if (plan['Function Name']) {
        node.object = `${plan['Function Name']}()`;
    }
    if (plan['Index Name']) {
        node.object = node.object
            ? `${node.object} 使用索引 ${plan['Index Name']}`
            : `索引 ${plan['Index Name']}`;
    }
    if (plan['Subplan Name'])
        node.details.push(`子计划：${plan['Subplan Name']}`);
    if (plan.Strategy && plan['Node Type'] === 'Aggregate') {
        node.details.push(`聚合方式：${plan.Strategy}`);
    }
    for (const [key, label] of PG_DETAILS) {
        const value = plan[key];
        if (value === undefined || value === null) continue;
        if (
            typeof value === 'number' &&
            value === 0 &&
            key.startsWith('Rows Removed')
        )
            continue;
        node.details.push(
            `${label}：${Array.isArray(value) ? value.join(', ') : value}`
        );
    }
    if (plan['Sort Method']) {
        const space = plan['Sort Space Used']
            ? `（${plan['Sort Space Type'] === 'Disk' ? '磁盘' : '内存'} ${plan['Sort Space Used']} kB）`
            : '';
        node.details.push(`排序方式：${plan['Sort Method']}${space}`);
    }
    const hit = plan['Shared Hit Blocks'];
    const read = plan['Shared Read Blocks'];
    if (hit || read) {
        node.details.push(`缓存命中 ${hit ?? 0} 块，读盘 ${read ?? 0} 块`);
    }
    node.cost = num(plan['Total Cost']);
    const loops = num(plan['Actual Loops']);
    const times = analyze && loops ? loops : 1;
    const estimated = num(plan['Plan Rows']);
    node.rows = estimated === undefined ? undefined : estimated * times;
    if (analyze && loops !== undefined) {
        node.loops = loops;
        if (loops === 0) {
            node.neverExecuted = true;
        } else {
            node.actualRows = num(plan['Actual Rows']) * loops;
            node.actualMs = round(num(plan['Actual Total Time']) * loops);
        }
    }
    node.fullScan = plan['Node Type'] === 'Seq Scan';
    node.children = (plan.Plans ?? []).map((p) => pgNode(p, analyze));
    return node;
}

function parsePostgres(rows, analyze) {
    const value = parseJson(rows[0]?.[0]);
    const doc = Array.isArray(value) ? value[0] : value;
    if (!doc?.Plan) throw new Error('没有执行计划');
    return {
        format: 'json',
        raw: pretty(value),
        root: pgNode(doc.Plan, analyze),
        planningMs: round(num(doc['Planning Time'])),
        totalMs: round(num(doc['Execution Time'])),
    };
}

// ---------- MySQL、MariaDB（FORMAT JSON） ----------

const ACCESS_TYPES = {
    ALL: '全表扫描',
    index: '全索引扫描',
    range: '索引范围扫描',
    ref: '索引查找',
    eq_ref: '唯一索引查找',
    ref_or_null: '索引查找（含 NULL）',
    const: '常量查找',
    system: '常量查找',
    index_merge: '索引合并',
    fulltext: '全文索引',
    unique_subquery: '子查询唯一索引查找',
    index_subquery: '子查询索引查找',
};

const MY_LABELS = {
    nested_loop: '嵌套循环连接',
    ordering_operation: '排序',
    grouping_operation: '分组',
    duplicates_removal: '去重',
    union_result: 'UNION 合并',
    windowing: '窗口函数',
    buffer_result: '缓冲结果',
    materialized_from_subquery: '物化子查询',
    attached_subqueries: '子查询',
    optimized_away_subqueries: '已优化掉的子查询',
    order_by_subqueries: 'ORDER BY 子查询',
    group_by_subqueries: 'GROUP BY 子查询',
    having_subqueries: 'HAVING 子查询',
    select_list_subqueries: '查询列中的子查询',
    subqueries: '子查询',
    filesort: '文件排序',
    temporary_table: '临时表',
    read_sorted_file: '读取排序结果',
    'block-nl-join': '块嵌套循环连接',
    'hash-join': '哈希连接',
};

const isContainer = (value) =>
    value && typeof value === 'object' && !Array.isArray(value);

function myTable(table) {
    const access = table.access_type;
    const node = newNode(ACCESS_TYPES[access] ?? access ?? '读取表');
    node.object = table.table_name
        ? `${table.table_name}${table.key ? ` 使用索引 ${table.key}` : ''}`
        : undefined;
    const possible = table.possible_keys;
    if (possible?.length) node.details.push(`可用索引：${possible.join(', ')}`);
    if (table.used_key_parts?.length) {
        node.details.push(`用到的索引列：${table.used_key_parts.join(', ')}`);
    }
    if (table.attached_condition)
        node.details.push(`过滤：${table.attached_condition}`);
    if (table.filtered !== undefined && Number(table.filtered) < 100) {
        node.details.push(`条件过滤后约剩 ${table.filtered}%`);
    }
    if (table.using_index) node.details.push('只读索引（覆盖索引）');
    if (table.message) node.details.push(table.message);
    node.rows = num(table.rows_examined_per_scan ?? table.rows);
    node.cost = num(table.cost_info?.prefix_cost ?? table.cost_info?.read_cost);
    // MariaDB 的 ANALYZE：r_rows 是每次的平均行数。
    if (table.r_loops !== undefined || table.r_rows !== undefined) {
        const loops = num(table.r_loops) ?? 1;
        node.loops = loops;
        if (loops === 0) node.neverExecuted = true;
        else {
            node.actualRows = round((num(table.r_rows) ?? 0) * loops);
            node.actualMs = round(num(table.r_total_time_ms));
        }
    }
    node.fullScan = access === 'ALL';
    node.children = myChildren(table);
    return node;
}

function myBlock(block) {
    const node = newNode(
        block.select_id !== undefined ? `查询块 #${block.select_id}` : '查询块'
    );
    node.cost = num(block.cost_info?.query_cost);
    if (block.message) node.details.push(block.message);
    if (block.r_total_time_ms !== undefined) {
        node.actualMs = round(num(block.r_total_time_ms));
        node.loops = num(block.r_loops);
    }
    node.children = myChildren(block);
    return node;
}

function myChildren(container) {
    const out = [];
    for (const [key, value] of Object.entries(container)) {
        if (key === 'table' && isContainer(value)) out.push(myTable(value));
        else if (key === 'query_block' && isContainer(value))
            out.push(myBlock(value));
        else if (key === 'query_specifications' && Array.isArray(value)) {
            out.push(...value.flatMap((item) => myChildren(item)));
        } else if (Array.isArray(value) && MY_LABELS[key]) {
            const node = newNode(MY_LABELS[key]);
            node.children = value.flatMap((item) =>
                isContainer(item) ? myChildren(item) : []
            );
            out.push(node);
        } else if (isContainer(value) && MY_LABELS[key]) {
            const node = newNode(MY_LABELS[key]);
            if (value.using_filesort) node.details.push('使用文件排序');
            if (value.using_temporary_table) node.details.push('使用临时表');
            if (value.sort_key) node.details.push(`排序键：${value.sort_key}`);
            node.children = myChildren(value);
            out.push(node);
        }
    }
    return out;
}

function parseMysqlJson(rows) {
    const value = parseJson(cellText(rows[0]?.[0]));
    if (!value?.query_block) throw new Error('没有执行计划');
    return {
        format: 'json',
        raw: pretty(value),
        root: myBlock(value.query_block),
    };
}

// ---------- MySQL EXPLAIN ANALYZE（树形文字） ----------

const TREE_LINE = /^(\s*)-> (.*)$/;
const COST = /\s*\(cost=([\d.e+]+)(?:\.\.([\d.e+]+))? rows=([\d.e+]+)\)/;
const ACTUAL =
    /\s*\(actual time=([\d.e+]+)\.\.([\d.e+]+) rows=([\d.e+]+) loops=(\d+)\)/;

function treeNode(text) {
    let label = text;
    const node = newNode('');
    const cost = COST.exec(label);
    if (cost) {
        node.cost = num(cost[2] ?? cost[1]);
        node.rows = num(cost[3]);
        label = label.replace(COST, '');
    }
    const actual = ACTUAL.exec(label);
    if (actual) {
        const loops = num(actual[4]);
        node.loops = loops;
        node.actualMs = round(num(actual[2]) * loops);
        node.actualRows = round(num(actual[3]) * loops);
        if (node.rows !== undefined) node.rows = round(node.rows * loops);
        label = label.replace(ACTUAL, '');
    }
    if (/\(never executed\)/.test(label)) {
        node.neverExecuted = true;
        label = label.replace(/\s*\(never executed\)/, '');
    }
    label = label.trim();
    const on = /^(.*?) on (\S+)(?: using (\S+))?/.exec(label);
    if (on) node.object = on[3] ? `${on[2]} 使用索引 ${on[3]}` : on[2];
    node.fullScan = /^Table scan on /.test(label);
    node.label = label;
    return node;
}

function parseMysqlTree(rows) {
    const raw = rows.map((r) => cellText(r[0])).join('\n');
    const roots = [];
    const stack = [];
    for (const line of raw.split(/\r?\n/)) {
        const match = TREE_LINE.exec(line);
        if (!match) {
            if (stack.length && line.trim()) {
                stack[stack.length - 1].node.label += ` ${line.trim()}`;
            }
            continue;
        }
        const indent = match[1].length;
        const node = treeNode(match[2]);
        while (stack.length && stack[stack.length - 1].indent >= indent)
            stack.pop();
        if (stack.length) stack[stack.length - 1].node.children.push(node);
        else roots.push(node);
        stack.push({ indent, node });
    }
    if (roots.length === 0) throw new Error('没有执行计划');
    return {
        format: 'text',
        raw,
        root:
            roots.length === 1
                ? roots[0]
                : { ...newNode('执行计划'), children: roots },
    };
}

// ---------- CockroachDB（文字树） ----------

const DURATION = /([\d.]+)\s*(ns|µs|us|ms|s|m)\b/;
const toMs = (text) => {
    const m = DURATION.exec(text);
    if (!m) return undefined;
    const factor = { ns: 1e-6, µs: 1e-3, us: 1e-3, ms: 1, s: 1000, m: 60000 }[
        m[2]
    ];
    return round(Number(m[1]) * factor);
};

function parseCockroach(rows) {
    const raw = rows.map((r) => cellText(r[0])).join('\n');
    const plan = { format: 'text', raw };
    const roots = [];
    const stack = [];
    const top = [];
    for (const line of raw.split(/\r?\n/)) {
        const bullet = line.indexOf('• ');
        if (bullet !== -1) {
            const node = newNode(line.slice(bullet + 2).trim());
            while (stack.length && stack[stack.length - 1].column >= bullet)
                stack.pop();
            if (stack.length) stack[stack.length - 1].node.children.push(node);
            else roots.push(node);
            stack.push({ column: bullet, node });
            continue;
        }
        const text = line.replace(/^[\s│├└─]+/, '').trim();
        if (!text) continue;
        const [key, ...rest] = text.split(': ');
        const value = rest.join(': ');
        const node = stack[stack.length - 1]?.node;
        if (!node) {
            if (key === 'execution time') plan.totalMs = toMs(value);
            else if (key === 'planning time') plan.planningMs = toMs(value);
            else top.push(text);
            continue;
        }
        if (key === 'estimated row count') node.rows = num(value.split(' ')[0]);
        else if (key === 'actual row count') node.actualRows = num(value);
        else if (key === 'execution time') node.actualMs = toMs(value);
        else if (key === 'table') {
            const [table, index] = value.split('@');
            node.object = index ? `${table} 使用索引 ${index}` : table;
        } else {
            if (key === 'spans' && /FULL SCAN/.test(value))
                node.fullScan = true;
            node.details.push(text);
        }
    }
    if (roots.length === 0) throw new Error('没有执行计划');
    const root =
        roots.length === 1
            ? roots[0]
            : { ...newNode('执行计划'), children: roots };
    if (top.length) root.details.unshift(...top);
    plan.root = root;
    return plan;
}

// ---------- ClickHouse（EXPLAIN json = 1, indexes = 1） ----------

const CH_INDEX = {
    MinMax: '分区键最小最大值',
    Partition: '分区',
    PrimaryKey: '主键',
    Skip: '跳数索引',
};

function chNode(plan, estimates) {
    const node = newNode(plan['Node Type'] ?? '步骤');
    if (plan.Description) node.object = plan.Description;
    const indexes = plan.Indexes ?? [];
    for (const index of indexes) {
        const name = `${CH_INDEX[index.Type] ?? index.Type}${index.Name ? ` ${index.Name}` : ''}`;
        const parts =
            index['Initial Parts'] !== undefined
                ? `，数据片 ${index['Selected Parts']}/${index['Initial Parts']}`
                : '';
        const granules =
            index['Initial Granules'] !== undefined
                ? `，颗粒 ${index['Selected Granules']}/${index['Initial Granules']}`
                : '';
        const condition =
            index.Condition === 'true'
                ? '：没有可用的过滤条件'
                : index.Condition
                  ? `：${index.Condition}`
                  : '';
        node.details.push(`${name}${condition}${parts}${granules}`);
    }
    if (plan['Node Type'] === 'ReadFromMergeTree') {
        const first = indexes[0];
        const last = indexes[indexes.length - 1];
        const initial = num(first?.['Initial Granules']);
        const selected = num(last?.['Selected Granules']);
        node.fullScan =
            indexes.length === 0 ||
            (initial !== undefined && initial > 1 && selected >= initial);
        const estimate = estimates.find(
            (e) =>
                node.object && node.object.includes(`${e.database}.${e.table}`)
        );
        if (estimate) node.rows = num(estimate.rows);
    }
    node.children = (plan.Plans ?? []).map((p) => chNode(p, estimates));
    return node;
}

function parseClickhouse(rows, estimates = []) {
    const value = parseJson(cellText(rows[0]?.[0]));
    const doc = Array.isArray(value) ? value[0] : value;
    if (!doc?.Plan) throw new Error('没有执行计划');
    return {
        format: 'json',
        raw: pretty(value),
        root: chNode(doc.Plan, estimates),
    };
}

// ---------- SQLite（EXPLAIN QUERY PLAN：id、parent、notused、detail） ----------

function sqliteNode(detail) {
    const node = newNode(detail);
    const access = /^(SCAN|SEARCH)\s+(\S+)(?:\s+USING\s+(.*))?$/i.exec(detail);
    if (access) {
        node.label =
            access[1].toUpperCase() === 'SCAN' ? '全表扫描' : '按索引查找';
        node.object = access[2];
        if (access[3]) node.details.push(`使用 ${access[3]}`);
        node.fullScan =
            access[1].toUpperCase() === 'SCAN' &&
            !/COVERING INDEX|INTEGER PRIMARY KEY/i.test(access[3] ?? '');
    }
    return node;
}

function parseSqlite(rows) {
    const raw = rows
        .map((r) => r.map((c) => cellText(c)).join('\t'))
        .join('\n');
    const byId = new Map();
    const roots = [];
    for (const [id, parent, , detail] of rows) {
        const node = sqliteNode(cellText(detail ?? ''));
        byId.set(Number(id), node);
        const up = byId.get(Number(parent));
        if (up) up.children.push(node);
        else roots.push(node);
    }
    if (roots.length === 0) throw new Error('没有执行计划');
    return {
        format: 'text',
        raw,
        root:
            roots.length === 1
                ? roots[0]
                : { ...newNode('执行计划'), children: roots },
    };
}

// ---------- SQL Server（SHOWPLAN_ALL；STATISTICS PROFILE 在前面多 Rows、Executes 两列） ----------

const MSSQL_FULL_SCAN = new Set(['Table Scan', 'Clustered Index Scan']);

function sqlserverNode(cells, analyze) {
    const [
        ,
        ,
        ,
        ,
        physicalOp,
        logicalOp,
        argument,
        ,
        estimateRows,
        ,
        ,
        ,
        totalCost,
        ,
        warnings,
        ,
        ,
        estimateExecutions,
    ] = cells.slice(analyze ? 2 : 0);
    const physical = cellText(physicalOp ?? '');
    const logical = cellText(logicalOp ?? '');
    const node = newNode(
        logical && logical !== physical ? `${physical}（${logical}）` : physical
    );
    const arg =
        argument === null || argument === undefined ? '' : cellText(argument);
    const object = /OBJECT:\(([^)]*)\)/.exec(arg);
    if (object) node.object = object[1];
    const rest = arg.replace(/OBJECT:\([^)]*\),?\s*/, '').trim();
    if (rest)
        node.details.push(rest.length > 300 ? `${rest.slice(0, 300)}…` : rest);
    if (warnings) node.details.push(`警告：${cellText(warnings)}`);
    const executions = num(estimateExecutions) ?? 1;
    const estimated = num(estimateRows);
    node.rows =
        estimated === undefined ? undefined : round(estimated * executions);
    node.cost = num(totalCost);
    if (analyze) {
        const loops = num(cells[1]);
        node.loops = loops;
        if (loops === 0) node.neverExecuted = true;
        else node.actualRows = num(cells[0]);
    }
    node.fullScan = MSSQL_FULL_SCAN.has(physical);
    return node;
}

function parseSqlServer(rows, analyze) {
    const raw = rows
        .map((r) =>
            r
                .map((c) => (c === null || c === undefined ? '' : cellText(c)))
                .join('\t')
        )
        .join('\n');
    const offset = analyze ? 2 : 0;
    const statements = new Map();
    const operators = new Map();
    const order = [];
    for (const cells of rows) {
        const stmtId = num(cells[offset + 1]);
        const nodeId = num(cells[offset + 2]);
        const parent = num(cells[offset + 3]);
        const type = cellText(cells[offset + 15] ?? '');
        if (type !== 'PLAN_ROW') {
            const root = newNode(
                `语句：${cellText(cells[offset] ?? '')
                    .trim()
                    .slice(0, 80)}`
            );
            root.cost = num(cells[offset + 12]);
            statements.set(stmtId, root);
            continue;
        }
        const node = sqlserverNode(cells, analyze);
        operators.set(`${stmtId}:${nodeId}`, node);
        order.push({ node, stmtId, parent });
    }
    for (const { node, stmtId, parent } of order) {
        const up =
            operators.get(`${stmtId}:${parent}`) ?? statements.get(stmtId);
        if (up) up.children.push(node);
        else {
            const root = newNode('执行计划');
            root.children.push(node);
            statements.set(`orphan:${stmtId}`, root);
        }
    }
    const roots = [...statements.values()];
    if (roots.length === 0) throw new Error('没有执行计划');
    // 只有一条语句时直接从第一个步骤开始。
    const single =
        roots.length === 1 && roots[0].children.length === 1
            ? roots[0].children[0]
            : null;
    return {
        format: 'text',
        raw,
        root:
            single ??
            (roots.length === 1
                ? roots[0]
                : { ...newNode('执行计划'), children: roots }),
    };
}

// ---------- Oracle（PLAN_TABLE：id、parent_id、depth、operation、options、object_owner、
// object_name、cost、cardinality、bytes、access_predicates、filter_predicates） ----------

const ORACLE_PLAN_COLUMNS =
    'id, parent_id, depth, operation, options, object_owner, object_name, cost, cardinality, bytes, access_predicates, filter_predicates';

function oracleNode(cells) {
    const [
        ,
        ,
        ,
        operation,
        options,
        owner,
        name,
        cost,
        rows,
        ,
        access,
        filter,
    ] = cells.map((c) => (c === null || c === undefined ? '' : cellText(c)));
    const node = newNode(options ? `${operation} ${options}` : operation);
    if (name) node.object = owner ? `${owner}.${name}` : name;
    if (access) node.details.push(`访问条件：${access}`);
    if (filter) node.details.push(`过滤条件：${filter}`);
    node.rows = num(rows);
    node.cost = num(cost);
    node.fullScan =
        (operation === 'TABLE ACCESS' && /^FULL\b/.test(options)) ||
        (operation === 'MAT_VIEW ACCESS' && /^FULL\b/.test(options));
    return node;
}

function parseOracle(rows) {
    const text = (c) => (c === null || c === undefined ? '' : cellText(c));
    const raw = rows
        .map((r) => {
            const [, , depth, operation, options, owner, name, cost, card] =
                r.map(text);
            const object = name ? ` ${owner ? `${owner}.` : ''}${name}` : '';
            const stats = [
                cost ? `cost=${cost}` : '',
                card ? `rows=${card}` : '',
            ]
                .filter(Boolean)
                .join(' ');
            return `${'  '.repeat(num(depth) ?? 0)}${operation}${options ? ` ${options}` : ''}${object}${stats ? `  (${stats})` : ''}`;
        })
        .join('\n');
    const byId = new Map();
    const roots = [];
    for (const cells of rows) {
        const node = oracleNode(cells);
        byId.set(num(cells[0]), node);
        const up = byId.get(num(cells[1]));
        if (up) up.children.push(node);
        else roots.push(node);
    }
    if (roots.length === 0) throw new Error('没有执行计划');
    // 第 0 步是“SELECT STATEMENT”等语句本身，只有它一个根时从它开始。
    return {
        format: 'text',
        raw,
        root:
            roots.length === 1
                ? roots[0]
                : { ...newNode('执行计划'), children: roots },
    };
}

// 解析失败时只返回原文，界面照样能看。
function parsePlan(databaseType, analyze, rows, estimates) {
    const list = rows ?? [];
    try {
        switch (databaseType) {
            case 'postgresql':
                return parsePostgres(list, analyze);
            case 'cockroachdb':
                return parseCockroach(list);
            case 'mysql':
                return analyze ? parseMysqlTree(list) : parseMysqlJson(list);
            case 'mariadb':
                return parseMysqlJson(list);
            case 'clickhouse':
                return parseClickhouse(list, estimates);
            case 'sqlite':
                return parseSqlite(list);
            case 'sql_server':
                return parseSqlServer(list, analyze);
            case 'oracle':
                return parseOracle(list);
            default:
                throw new Error('不支持的数据库');
        }
    } catch {
        const raw = list
            .map((row) => row.map((cell) => cellText(cell)).join('\t'))
            .join('\n');
        return { format: 'text', raw, parseFailed: true };
    }
}

module.exports = { parsePlan, ORACLE_PLAN_COLUMNS };
