import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import type { QueryColumn } from '../desktop-bridge';
import {
    addInsertRow,
    answerDiscardConfirm,
    buildTableChanges,
    confirmDiscardEdits,
    deleteEditRows,
    discardTableEdits,
    displayRows,
    editCounts,
    getTableEdits,
    hasTableEdits,
    isDefaultCell,
    parseEditText,
    restoreEditRows,
    rowEditState,
    setCellEdit,
} from '../query/table-edit-store';

const require = createRequire(import.meta.url);
const db = require('../../../../electron/db/index.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const {
    tableEditInfo,
    buildEditStatements,
    executeTableEdit,
    pickKey,
} = require('../../../../electron/db/table-edit.cjs');

const pgInfo = {
    editable: true,
    key: ['id'],
    schema: 'public',
    columns: [
        { name: 'id', type: 'integer', notNull: true },
        { name: 'name', type: 'character varying(20)', notNull: false },
        { name: 'price', type: 'numeric(10,2)', notNull: false },
        { name: 'ok', type: 'boolean', notNull: false },
        { name: 'doc', type: 'jsonb', notNull: false },
        { name: 'at', type: 'timestamp without time zone', notNull: false },
        {
            name: 'total',
            type: 'numeric',
            notNull: false,
            readOnly: '生成列，由数据库计算',
        },
    ],
};
const table = { schema: 'public', name: 't' };
const build = (changes: object, info: object = pgInfo, type = 'postgresql') =>
    buildEditStatements({
        databaseType: type,
        table,
        info,
        changes: { updates: [], deletes: [], inserts: [], ...changes },
    });

describe('表数据编辑：生成语句', () => {
    it('先删除、再修改、最后新增；UPDATE 带改动列的原值', () => {
        const statements = build({
            updates: [
                {
                    key: { id: 1 },
                    old: { name: 'a', price: '1.50' },
                    set: { name: 'b', price: '2.5' },
                },
            ],
            deletes: [{ key: { id: 2 } }],
            inserts: [{ values: { id: '3', name: 'c' } }],
        });
        expect(statements).toEqual([
            'DELETE FROM "public"."t" WHERE "id" = 2',
            `UPDATE "public"."t" SET "name" = 'b', "price" = 2.5 WHERE "id" = 1 AND "name" = 'a' AND "price" = 1.50`,
            `INSERT INTO "public"."t" ("id", "name") VALUES (3, 'c')`,
        ]);
    });

    it('NULL、空字符串、布尔、JSON、日期、引号和反斜杠', () => {
        const [update] = build({
            updates: [
                {
                    key: { id: 1 },
                    old: {
                        name: null,
                        ok: true,
                        doc: { a: 1 },
                        at: '2026-01-01 10:00:00',
                    },
                    set: { name: '', ok: 'false', doc: '{"a":2}', at: null },
                },
            ],
        });
        expect(update).toBe(
            `UPDATE "public"."t" SET "name" = '', "ok" = 'false', "doc" = '{"a":2}', "at" = NULL WHERE "id" = 1 AND "name" IS NULL AND "ok" = TRUE AND "at" = '2026-01-01 10:00:00'`
        );
        const [quoted] = build({
            inserts: [{ values: { name: `it's a\\b` } }],
        });
        expect(quoted).toBe(
            `INSERT INTO "public"."t" ("name") VALUES (E'it''s a\\\\b')`
        );
    });

    it('没填任何列的新行用默认值', () => {
        expect(build({ inserts: [{ values: {} }] })).toEqual([
            'INSERT INTO "public"."t" DEFAULT VALUES',
        ]);
        expect(
            build(
                { inserts: [{ values: {} }] },
                { ...pgInfo, database: 'shop' },
                'mysql'
            )
        ).toEqual(['INSERT INTO `shop`.`t` () VALUES ()']);
    });

    it('MySQL：反斜杠转义、布尔写成 1/0，NO_BACKSLASH_ESCAPES 时不转义', () => {
        const info = { ...pgInfo, database: 'shop' };
        const [a] = build(
            {
                updates: [
                    {
                        key: { id: 1 },
                        old: { ok: false },
                        set: { name: 'a\\b' },
                    },
                ],
            },
            info,
            'mysql'
        );
        expect(a).toBe(
            "UPDATE `shop`.`t` SET `name` = 'a\\\\b' WHERE `id` = 1"
        );
        const [b] = build(
            { inserts: [{ values: { name: 'a\\b' } }] },
            { ...info, noBackslashEscapes: true },
            'mysql'
        );
        expect(b).toBe("INSERT INTO `shop`.`t` (`name`) VALUES ('a\\b')");
    });

    it('改了键列时按原键定位', () => {
        const [update] = build({
            updates: [{ key: { id: 1 }, old: { id: 1 }, set: { id: '9' } }],
        });
        expect(update).toBe('UPDATE "public"."t" SET "id" = 9 WHERE "id" = 1');
    });

    it('拒绝：不能改的列、表里没有的列、键没有值、没有修改、不能编辑的表', () => {
        expect(() => build({ inserts: [{ values: { total: '1' } }] })).toThrow(
            '列 total 不能修改：生成列'
        );
        expect(() => build({ inserts: [{ values: { nope: '1' } }] })).toThrow(
            '表里没有列 nope'
        );
        expect(() => build({ deletes: [{ key: { id: null } }] })).toThrow(
            '键列 id 没有值'
        );
        expect(() => build({})).toThrow('没有要提交的修改');
        expect(() =>
            build(
                { deletes: [{ key: { id: 1 } }] },
                { editable: false, reason: '没有主键或唯一键，不能编辑' }
            )
        ).toThrow('没有主键或唯一键，不能编辑');
    });
});

describe('表数据编辑：选键', () => {
    const columns = [
        { name: 'id', notNull: true },
        { name: 'code', notNull: true },
        { name: 'email', notNull: false },
    ];
    it('主键优先', () => {
        expect(
            pickKey(columns, [
                { primary: false, columns: ['code'] },
                { primary: true, columns: ['id'] },
            ])
        ).toEqual(['id']);
    });
    it('没有主键时用列都不为空的唯一索引，可为空的不算', () => {
        expect(
            pickKey(columns, [
                { primary: false, columns: ['email'] },
                { primary: false, columns: ['code', 'id'] },
            ])
        ).toEqual(['code', 'id']);
        expect(
            pickKey(columns, [{ primary: false, columns: ['email'] }])
        ).toBeUndefined();
    });
});

// 假驱动：按语句返回系统表的内容，UPDATE 影响的行数可以设定。
const original = { ...db.drivers };
let log: string[] = [];
let catalog: { relkind?: string; indexes?: unknown[][] } = {};
let affected: (sql: string) => number = () => 1;

const install = (type: string) => {
    db.drivers[type] = {
        openSession: async () => ({
            alive: () => true,
            query: async (sql: string) => {
                if (/FROM pg_class/.test(sql)) {
                    return [{ rows: [[42, catalog.relkind ?? 'r', 'public']] }];
                }
                if (/FROM pg_attribute/.test(sql)) {
                    return [
                        {
                            rows: [
                                ['id', 'integer', true, false, false],
                                ['name', 'text', false, false, false],
                            ],
                        },
                    ];
                }
                if (/FROM pg_index/.test(sql)) {
                    return [{ rows: catalog.indexes ?? [[true, ['id']]] }];
                }
                return [{ rows: [] }];
            },
            command: async (sql: string) => {
                log.push(sql);
            },
            openCursor: async (sql: string) => {
                log.push(sql);
                return {
                    columns: [],
                    affectedRows: affected(sql),
                    read: async () => ({ rows: [], done: true }),
                    close: async () => {},
                };
            },
            close: async () => {},
        }),
    };
};

beforeEach(() => {
    log = [];
    catalog = {};
    affected = () => 1;
    install('postgresql');
});

afterEach(async () => {
    await sessions.closeAll();
    Object.assign(db.drivers, original);
});

const connection = { host: 'db', port: 5432, user: 'u', password: 'p' };
const infoOf = (extra: object = {}) =>
    tableEditInfo({
        owner: 1,
        databaseType: 'postgresql',
        connection,
        table,
        ...extra,
    });

describe('表数据编辑：能否编辑', () => {
    it('有主键时可以编辑，给出键和列', async () => {
        const info = await infoOf();
        expect(info.editable).toBe(true);
        expect(info.key).toEqual(['id']);
        expect(info.columns.map((c: { name: string }) => c.name)).toEqual([
            'id',
            'name',
        ]);
        expect(sessions.sessionCount()).toBe(0);
    });

    it('没有主键或唯一键、视图、只读连接、ClickHouse 不能编辑', async () => {
        catalog.indexes = [];
        expect((await infoOf()).reason).toBe('没有主键或唯一键，不能编辑');
        catalog = { relkind: 'v' };
        expect((await infoOf()).reason).toBe('视图不能编辑');
        expect(
            (await infoOf({ connection: { ...connection, readOnly: true } }))
                .reason
        ).toBe('只读连接，不能编辑');
        expect((await infoOf({ databaseType: 'clickhouse' })).reason).toContain(
            'ClickHouse 不支持按行修改'
        );
    });
});

describe('表数据编辑：执行', () => {
    const changes = {
        updates: [{ key: { id: 1 }, old: { name: 'a' }, set: { name: 'b' } }],
        deletes: [{ key: { id: 2 } }],
        inserts: [{ values: { id: '3' } }],
    };
    const run = () =>
        executeTableEdit({
            owner: 1,
            tabId: 'edit-1',
            databaseType: 'postgresql',
            connection,
            guard: { env: 'test', readOnly: false, name: '测试库' },
            confirm: {},
            table,
            changes,
        });

    it('每条影响 1 行时在一个事务里提交', async () => {
        const out = await run();
        expect(out.failed).toBe(false);
        expect(log[0]).toBe('BEGIN');
        expect(log.at(-1)).toBe('COMMIT');
        expect(log.slice(1, -1).map((s) => s.split(' ')[0])).toEqual([
            'DELETE',
            'UPDATE',
            'INSERT',
        ]);
    });

    it('别人改过这一行（UPDATE 影响 0 行）时整体回滚并提示刷新', async () => {
        affected = (sql) => (sql.startsWith('UPDATE') ? 0 : 1);
        const out = await run();
        expect(out.failed).toBe(true);
        expect(out.rolledBack).toBe(true);
        expect(log.at(-1)).toBe('ROLLBACK');
        expect(log).not.toContain('COMMIT');
        const failed = out.results.find(
            (r: { status: string }) => r.status === 'error'
        );
        expect(failed.error).toContain('影响了 0 行，应为 1 行');
        expect(failed.error).toContain('请刷新后重试');
        expect(out.results[0].status).toBe('rolledBack');
        expect(out.results[2].status).toBe('skipped');
    });
});

const columns: QueryColumn[] = [
    { name: 'id', kind: 'number' },
    { name: 'name', kind: 'text' },
    { name: 'ok', kind: 'bool' },
];
const base = [
    [1, 'a', true],
    [2, null, false],
];

describe('表数据编辑：界面上的修改', () => {
    beforeEach(() => discardTableEdits('t1'));

    it('改单元格、改回原值时去掉修改', () => {
        setCellEdit('t1', base, columns, 0, 1, 'x');
        expect(hasTableEdits('t1')).toBe(true);
        expect(displayRows(getTableEdits('t1'), columns, base)[0][1]).toBe('x');
        setCellEdit('t1', base, columns, 0, 1, 'a');
        expect(hasTableEdits('t1')).toBe(false);
        setCellEdit('t1', base, columns, 1, 1, null);
        expect(hasTableEdits('t1')).toBe(false);
        setCellEdit('t1', base, columns, 1, 1, '');
        expect(hasTableEdits('t1')).toBe(true);
    });

    it('新增、删除、恢复行，转成提交的修改', () => {
        setCellEdit('t1', base, columns, 0, 2, 'false');
        addInsertRow('t1');
        setCellEdit('t1', base, columns, 2, 1, 'new');
        deleteEditRows('t1', base.length, [1]);
        const edits = getTableEdits('t1');
        expect(editCounts(edits)).toEqual({
            updates: 1,
            deletes: 1,
            inserts: 1,
        });
        expect(rowEditState(edits, base.length, 1)).toBe('deleted');
        expect(rowEditState(edits, base.length, 2)).toBe('new');
        expect(isDefaultCell(edits, base.length, 2, 'id')).toBe(true);
        expect(buildTableChanges(edits, columns, base, ['id'])).toEqual({
            updates: [
                { key: { id: 1 }, old: { ok: true }, set: { ok: 'false' } },
            ],
            deletes: [{ key: { id: 2 } }],
            inserts: [{ values: { name: 'new' } }],
        });
        restoreEditRows('t1', [1]);
        deleteEditRows('t1', base.length, [2]);
        expect(editCounts(getTableEdits('t1'))).toEqual({
            updates: 1,
            deletes: 0,
            inserts: 0,
        });
    });

    it('按列类型检查输入', () => {
        expect(parseEditText('number', ' 12.5 ')).toEqual({ value: '12.5' });
        expect(parseEditText('number', '')).toHaveProperty('error');
        expect(parseEditText('number', 'abc')).toEqual({
            error: '这一列需要数字',
        });
        expect(parseEditText('bool', 'T')).toEqual({ value: 'true' });
        expect(parseEditText('bool', 'maybe')).toHaveProperty('error');
        expect(parseEditText('json', '{a}')).toEqual({
            error: 'JSON 格式不正确',
        });
        expect(parseEditText('text', '')).toEqual({ value: '' });
    });

    it('有修改时关闭前询问，放弃后清掉修改', async () => {
        await expect(confirmDiscardEdits(['t1'], '关闭标签')).resolves.toBe(
            true
        );
        setCellEdit('t1', base, columns, 0, 1, 'x');
        const cancelled = confirmDiscardEdits(['t1', 't2'], '关闭标签');
        answerDiscardConfirm(false);
        await expect(cancelled).resolves.toBe(false);
        expect(hasTableEdits('t1')).toBe(true);
        const discarded = confirmDiscardEdits(['t1'], '关闭标签');
        answerDiscardConfirm(true);
        await expect(discarded).resolves.toBe(true);
        expect(hasTableEdits('t1')).toBe(false);
    });
});
