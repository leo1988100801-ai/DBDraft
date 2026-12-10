import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parsePlan } = require('../../../../electron/db/explain-parse.cjs');
const {
    checkStatement,
    rebaseMessage,
} = require('../../../../electron/db/explain.cjs');

describe('执行计划解析', () => {
    it('PostgreSQL：节点、对象、条件，实际执行时行数和耗时乘上循环次数', () => {
        const json = [
            {
                Plan: {
                    'Node Type': 'Nested Loop',
                    'Join Type': 'Left',
                    'Total Cost': 120.5,
                    'Plan Rows': 10,
                    'Actual Total Time': 3.5,
                    'Actual Rows': 8,
                    'Actual Loops': 1,
                    Plans: [
                        {
                            'Node Type': 'Seq Scan',
                            'Relation Name': 'orders',
                            Schema: 'public',
                            Alias: 'o',
                            'Total Cost': 20,
                            'Plan Rows': 100,
                            'Actual Total Time': 1.2,
                            'Actual Rows': 90,
                            'Actual Loops': 1,
                            Filter: '(status = 1)',
                            'Rows Removed by Filter': 10,
                        },
                        {
                            'Node Type': 'Index Scan',
                            'Relation Name': 'users',
                            Schema: 'public',
                            Alias: 'users',
                            'Index Name': 'users_pkey',
                            'Index Cond': '(id = o.user_id)',
                            'Total Cost': 0.3,
                            'Plan Rows': 1,
                            'Actual Total Time': 0.01,
                            'Actual Rows': 1,
                            'Actual Loops': 90,
                        },
                        {
                            'Node Type': 'Hash',
                            'Plan Rows': 5,
                            'Actual Loops': 0,
                        },
                    ],
                },
                'Planning Time': 0.25,
                'Execution Time': 3.9,
            },
        ];
        const plan = parsePlan('postgresql', true, [[json]]);
        expect(plan.format).toBe('json');
        expect(plan.planningMs).toBe(0.25);
        expect(plan.totalMs).toBe(3.9);
        expect(plan.raw).toContain('"Node Type": "Nested Loop"');
        const [seq, index, hash] = plan.root.children;
        expect(plan.root.label).toBe('Nested Loop（Left）');
        expect(seq).toMatchObject({
            label: 'Seq Scan',
            object: 'public.orders o',
            rows: 100,
            actualRows: 90,
            actualMs: 1.2,
            fullScan: true,
        });
        expect(seq.details).toEqual(['过滤：(status = 1)', '被过滤掉的行：10']);
        expect(index).toMatchObject({
            object: 'public.users 使用索引 users_pkey',
            rows: 90,
            actualRows: 90,
            actualMs: 0.9,
            loops: 90,
            fullScan: false,
        });
        expect(hash.neverExecuted).toBe(true);
    });

    it('PostgreSQL 只看计划时 JSON 可能是文字', () => {
        const text = JSON.stringify([
            {
                Plan: {
                    'Node Type': 'Result',
                    'Plan Rows': 1,
                    'Total Cost': 0.01,
                },
            },
        ]);
        const plan = parsePlan('postgresql', false, [[text]]);
        expect(plan.root).toMatchObject({
            label: 'Result',
            rows: 1,
            cost: 0.01,
        });
        expect(plan.root.actualMs).toBeUndefined();
    });

    it('MySQL FORMAT=JSON：访问方式、索引、排序和子查询', () => {
        const json = {
            query_block: {
                select_id: 1,
                cost_info: { query_cost: '12.50' },
                ordering_operation: {
                    using_filesort: true,
                    nested_loop: [
                        {
                            table: {
                                table_name: 'o',
                                access_type: 'ALL',
                                possible_keys: ['idx_user'],
                                rows_examined_per_scan: 1000,
                                filtered: '10.00',
                                attached_condition: '(`o`.`status` = 1)',
                            },
                        },
                        {
                            table: {
                                table_name: 'u',
                                access_type: 'eq_ref',
                                key: 'PRIMARY',
                                rows_examined_per_scan: 1,
                                using_index: true,
                            },
                        },
                    ],
                },
            },
        };
        const plan = parsePlan('mysql', false, [[JSON.stringify(json)]]);
        expect(plan.root).toMatchObject({ label: '查询块 #1', cost: 12.5 });
        const sort = plan.root.children[0];
        expect(sort).toMatchObject({
            label: '排序',
            details: ['使用文件排序'],
        });
        const loop = sort.children[0];
        expect(loop.label).toBe('嵌套循环连接');
        expect(loop.children[0]).toMatchObject({
            label: '全表扫描',
            object: 'o',
            rows: 1000,
            fullScan: true,
        });
        expect(loop.children[0].details).toContain('条件过滤后约剩 10.00%');
        expect(loop.children[1]).toMatchObject({
            label: '唯一索引查找',
            object: 'u 使用索引 PRIMARY',
        });
        expect(loop.children[1].details).toContain('只读索引（覆盖索引）');
    });

    it('MariaDB ANALYZE FORMAT=JSON：实际行数按次数累计', () => {
        const json = {
            query_block: {
                select_id: 1,
                r_loops: 1,
                r_total_time_ms: 5.2,
                table: {
                    table_name: 't',
                    access_type: 'range',
                    key: 'idx_a',
                    rows: 50,
                    r_loops: 2,
                    r_rows: 30,
                    r_total_time_ms: 4.1,
                },
            },
        };
        const plan = parsePlan('mariadb', true, [[JSON.stringify(json)]]);
        expect(plan.root.actualMs).toBe(5.2);
        expect(plan.root.children[0]).toMatchObject({
            label: '索引范围扫描',
            rows: 50,
            actualRows: 60,
            actualMs: 4.1,
            loops: 2,
        });
    });

    it('MySQL EXPLAIN ANALYZE 的树形文字', () => {
        const text = [
            '-> Nested loop inner join  (cost=4.70 rows=10) (actual time=0.060..0.090 rows=10 loops=1)',
            '    -> Filter: (t1.a > 1)  (cost=1.25 rows=3) (actual time=0.030..0.040 rows=3 loops=1)',
            '        -> Table scan on t1  (cost=1.25 rows=10) (actual time=0.020..0.030 rows=10 loops=1)',
            '    -> Index lookup on t2 using idx_b (b=t1.a)  (cost=0.30 rows=3) (actual time=0.010..0.015 rows=3 loops=3)',
            '    -> Single-row index lookup on t3 using PRIMARY (id=t1.c)  (never executed)',
        ].join('\n');
        const plan = parsePlan('mysql', true, [[text]]);
        expect(plan.format).toBe('text');
        expect(plan.root).toMatchObject({
            label: 'Nested loop inner join',
            cost: 4.7,
            rows: 10,
            actualRows: 10,
            actualMs: 0.09,
        });
        const [filter, lookup, never] = plan.root.children;
        expect(filter.children[0]).toMatchObject({
            label: 'Table scan on t1',
            object: 't1',
            fullScan: true,
        });
        expect(lookup).toMatchObject({
            object: 't2 使用索引 idx_b',
            rows: 9,
            actualRows: 9,
            actualMs: 0.045,
            loops: 3,
        });
        expect(never.neverExecuted).toBe(true);
    });

    it('CockroachDB 的文字树', () => {
        const lines = [
            'planning time: 1ms',
            'execution time: 4ms',
            'distribution: local',
            '',
            '• hash join',
            '│ estimated row count: 10',
            '│ equality: (a) = (b)',
            '│',
            '├── • scan',
            '│     actual row count: 100',
            '│     estimated row count: 1,000 (100% of the table; stats collected 1 hour ago)',
            '│     table: t@t_pkey',
            '│     spans: FULL SCAN',
            '│',
            '└── • scan',
            '      table: u@u_b_idx',
            '      spans: [/1 - /9]',
        ];
        const plan = parsePlan(
            'cockroachdb',
            true,
            lines.map((l) => [l])
        );
        expect(plan.planningMs).toBe(1);
        expect(plan.totalMs).toBe(4);
        expect(plan.root.label).toBe('hash join');
        expect(plan.root.details).toEqual([
            'distribution: local',
            'equality: (a) = (b)',
        ]);
        const [scan, lookup] = plan.root.children;
        expect(scan).toMatchObject({
            object: 't 使用索引 t_pkey',
            rows: 1000,
            actualRows: 100,
            fullScan: true,
        });
        expect(lookup.fullScan).toBeUndefined();
        expect(lookup.object).toBe('u 使用索引 u_b_idx');
    });

    it('ClickHouse：索引裁剪情况、估算行数、没裁剪时算全表扫描', () => {
        const json = [
            {
                Plan: {
                    'Node Type': 'Expression',
                    Plans: [
                        {
                            'Node Type': 'ReadFromMergeTree',
                            Description: 'default.events',
                            Indexes: [
                                {
                                    Type: 'MinMax',
                                    Keys: ['day'],
                                    Condition: '(day in [19000, +Inf))',
                                    'Initial Parts': 10,
                                    'Selected Parts': 3,
                                    'Initial Granules': 100,
                                    'Selected Granules': 30,
                                },
                                {
                                    Type: 'PrimaryKey',
                                    Keys: ['id'],
                                    Condition: 'true',
                                    'Initial Parts': 3,
                                    'Selected Parts': 3,
                                    'Initial Granules': 30,
                                    'Selected Granules': 30,
                                },
                            ],
                        },
                        {
                            'Node Type': 'ReadFromMergeTree',
                            Description: 'default.logs',
                            Indexes: [
                                {
                                    Type: 'PrimaryKey',
                                    Condition: 'true',
                                    'Initial Granules': 50,
                                    'Selected Granules': 50,
                                },
                            ],
                        },
                    ],
                },
            },
        ];
        const plan = parsePlan(
            'clickhouse',
            false,
            [[JSON.stringify(json)]],
            [{ database: 'default', table: 'events', rows: '245760' }]
        );
        const [events, logs] = plan.root.children;
        expect(events).toMatchObject({
            object: 'default.events',
            rows: 245760,
            fullScan: false,
        });
        expect(events.details[0]).toBe(
            '分区键最小最大值：(day in [19000, +Inf))，数据片 3/10，颗粒 30/100'
        );
        expect(logs.fullScan).toBe(true);
    });

    it('解析不了时只返回原文', () => {
        const plan = parsePlan('postgresql', false, [['不是 JSON']]);
        expect(plan).toEqual({
            format: 'text',
            raw: '不是 JSON',
            parseFailed: true,
        });
    });
});

describe('执行计划的语句检查', () => {
    it('一次只分析一条语句，本身是 EXPLAIN 的不再分析', () => {
        expect(() => checkStatement('  ', 'postgresql', false)).toThrow(
            '没有要分析的语句'
        );
        expect(() =>
            checkStatement('select 1; select 2', 'postgresql', false)
        ).toThrow('一次只能分析一条语句');
        expect(() =>
            checkStatement('explain select 1', 'postgresql', false)
        ).toThrow('本身就是 EXPLAIN');
        expect(checkStatement('select 1;', 'postgresql', false)).toBe(
            'select 1'
        );
    });

    it('实际执行只放行查询；只看计划时写语句也可以', () => {
        expect(() =>
            checkStatement('delete from t where id = 1', 'postgresql', true)
        ).toThrow('只能用于查询');
        expect(() =>
            checkStatement(
                'with d as (delete from t returning *) select * from d',
                'postgresql',
                true
            )
        ).toThrow('只能用于查询');
        expect(
            checkStatement('delete from t where id = 1', 'postgresql', false)
        ).toBe('delete from t where id = 1');
        expect(checkStatement('select * from t', 'mysql', true)).toBe(
            'select * from t'
        );
    });

    it('ClickHouse 只分析查询的计划，不支持实际执行', () => {
        expect(() => checkStatement('select 1', 'clickhouse', true)).toThrow(
            '不支持实际执行并分析'
        );
        expect(() =>
            checkStatement('insert into t values (1)', 'clickhouse', false)
        ).toThrow('只能分析查询语句');
        expect(
            checkStatement('with 1 as x select x', 'clickhouse', false)
        ).toBe('with 1 as x select x');
    });

    it('错误信息里的位置换算回用户语句', () => {
        const prefix = 'EXPLAIN json = 1, indexes = 1 ';
        expect(
            rebaseMessage(
                `Syntax error: failed at position ${prefix.length + 37} (x)`,
                prefix
            )
        ).toBe('Syntax error: failed at position 37 (x)');
        expect(
            rebaseMessage(
                "near 'selec' at line 2",
                'START TRANSACTION READ ONLY;\nEXPLAIN ANALYZE '
            )
        ).toBe("near 'selec' at line 1");
        expect(rebaseMessage('at line 1', 'EXPLAIN ')).toBe('at line 1');
    });
});
