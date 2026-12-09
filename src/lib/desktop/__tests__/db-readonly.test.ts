import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isReadOnlyStatement } = require('../../../../electron/db/readonly.cjs');
const db = require('../../../../electron/db/index.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const query = require('../../../../electron/db/query.cjs');

// 语句清单与步骤 1 技术验证相同。
const common = {
    read: [
        'SELECT 1',
        'select * from users where id = 1',
        'SELECT u.id, count(*) AS n FROM users u JOIN orders o ON o.user_id = u.id GROUP BY u.id HAVING count(*) > 2 ORDER BY n DESC LIMIT 10',
        'WITH t AS (SELECT id FROM users) SELECT * FROM t',
        'SELECT * FROM a UNION ALL SELECT * FROM b',
        'SELECT id, row_number() OVER (PARTITION BY dept ORDER BY salary DESC) AS rn FROM emp',
        "SELECT * FROM users WHERE name LIKE '%张%' AND created_at >= '2026-01-01'",
        'SELECT CASE WHEN a > 1 THEN 1 ELSE 0 END FROM t',
        'SELECT * FROM (SELECT id FROM t) x',
        'SELECT a FROM t WHERE b IN (SELECT b FROM u)',
        '-- 注释\nSELECT 1',
        "SELECT * FROM t WHERE note = 'delete from x; drop table y'",
    ],
    write: [
        'INSERT INTO t VALUES (1)',
        'UPDATE t SET a = 1',
        'DELETE FROM t',
        'DROP TABLE t',
        'TRUNCATE TABLE t',
        'CREATE TABLE t (id int)',
        'ALTER TABLE t ADD COLUMN c int',
        '/* SELECT */ DELETE FROM t',
        'INSERT INTO t SELECT * FROM u',
        'CREATE TABLE t2 AS SELECT * FROM t',
        'GRANT ALL ON t TO bob',
        'SELECT * FROM t FOR UPDATE',
        'COMMIT',
        'with x as (select 1) delete from t',
        'SELECT * FROM t WHERE a = 1 FOR NO KEY UPDATE',
        'SELECT * INTO TEMP x FROM t',
        'EXPLAIN ANALYZE SELECT * FROM t',
        'SELECT * FROM t\nINTO OUTFILE "/tmp/a"',
    ],
};

const perDb: Record<string, { read: string[]; write: string[] }> = {
    postgresql: {
        read: [
            "SELECT data->>'name' FROM docs WHERE data @> '{\"a\":1}'",
            'SELECT * FROM generate_series(1, 10)',
            "SELECT id::text, now() - interval '1 day' FROM t",
            'SELECT DISTINCT ON (a) a, b FROM t ORDER BY a, b',
            'SELECT array_agg(x ORDER BY x) FROM t',
            "SELECT * FROM t WHERE a ILIKE 'x%'",
            'SELECT * FROM "public"."用户" LIMIT 5 OFFSET 10',
            'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT * FROM r',
            'SELECT count(*) FILTER (WHERE a > 1) FROM t',
            'EXPLAIN SELECT * FROM t',
        ],
        write: [
            'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
            'SELECT * INTO new_t FROM t',
            'EXPLAIN ANALYZE DELETE FROM t',
            'COPY t TO STDOUT',
            'DO $$ BEGIN DELETE FROM t; END $$',
            'CALL p()',
            'SET search_path = x',
            'SET default_transaction_read_only = off',
            'BEGIN READ WRITE',
            'LOCK TABLE t',
            'VACUUM t',
            'SELECT * FROM t FOR SHARE',
            "SELECT dblink_exec('host=x', 'delete from t')",
            "SELECT * FROM dblink('host=x', 'select 1') AS t(a int)",
        ],
    },
    mysql: {
        read: [
            'SELECT `id`, `name` FROM `users` LIMIT 10, 20',
            "SELECT JSON_EXTRACT(doc, '$.a') FROM t",
            'SHOW TABLES',
            'SHOW CREATE TABLE t',
            'DESCRIBE t',
            'SELECT SQL_CALC_FOUND_ROWS * FROM t',
            "SELECT DATE_FORMAT(created_at, '%Y-%m') m, COUNT(*) FROM t GROUP BY m",
            'SELECT * FROM t USE INDEX (idx_a) WHERE a = 1',
            'EXPLAIN SELECT * FROM t',
        ],
        write: [
            'REPLACE INTO t VALUES (1)',
            "SELECT * INTO OUTFILE '/tmp/x' FROM t",
            'SELECT * FROM t LOCK IN SHARE MODE',
            'SET @a = 1',
            'SET SESSION TRANSACTION READ WRITE',
            'CALL p()',
            'LOAD DATA INFILE "x" INTO TABLE t',
            'INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE a = 1',
            'RENAME TABLE a TO b',
        ],
    },
    clickhouse: {
        read: [
            'SELECT count() FROM events FINAL',
            'SELECT * FROM events PREWHERE dt = today() WHERE uid = 1',
            'SELECT uid, any(name) FROM t GROUP BY uid LIMIT 2 BY uid',
            'SELECT * FROM t SETTINGS max_threads = 2',
            'SELECT arrayJoin([1, 2, 3]) AS x',
            'SELECT toStartOfMonth(dt) m, uniq(uid) FROM t GROUP BY m WITH TOTALS',
            'SELECT * FROM t FORMAT JSON',
            'SELECT * FROM t SAMPLE 0.1',
            'SHOW TABLES',
            'SELECT quantile(0.9)(latency) FROM t',
        ],
        write: [
            'ALTER TABLE t DELETE WHERE id = 1',
            'ALTER TABLE t UPDATE a = 1 WHERE id = 1',
            'OPTIMIZE TABLE t FINAL',
            'SYSTEM DROP DNS CACHE',
            "INSERT INTO FUNCTION file('x.csv') SELECT * FROM t",
            'KILL QUERY WHERE 1',
            'DETACH TABLE t',
        ],
    },
};

const dialects: [string, string][] = [
    ['postgresql', 'postgresql'],
    ['cockroachdb', 'postgresql'],
    ['mysql', 'mysql'],
    ['mariadb', 'mysql'],
    ['clickhouse', 'clickhouse'],
];

describe.each(dialects)('只读检查：%s', (type, corpus) => {
    it.each([...common.read, ...perDb[corpus].read])('放行：%s', (sql) => {
        expect(isReadOnlyStatement(sql, type)).toBe(true);
    });
    it.each([...common.write, ...perDb[corpus].write])('拦截：%s', (sql) => {
        expect(isReadOnlyStatement(sql, type)).toBe(false);
    });
});

describe('只读连接执行脚本', () => {
    const original = { ...db.drivers };
    afterEach(async () => {
        await sessions.closeAll();
        Object.assign(db.drivers, original);
    });

    it('有一条写语句就整段拒绝，不连接数据库', async () => {
        let opened = 0;
        db.drivers.postgresql = {
            openSession: async () => {
                opened += 1;
                throw new Error('不应连接');
            },
        };
        const run = (sql: string) =>
            query.executeQuery({
                owner: 1,
                tabId: 'r',
                databaseType: 'postgresql',
                connection: { host: 'db', readOnly: true },
                sql,
            });
        await expect(run('SELECT 1; DELETE FROM t')).rejects.toMatchObject({
            code: 'DB_READ_ONLY',
            statementIndex: 1,
        });
        await expect(run("SELECT ';' ; DELETE FROM t")).rejects.toThrow(
            '第 2 条语句不能执行'
        );
        await expect(run('SELECT 1 /* ; */ ; TRUNCATE t')).rejects.toThrow(
            '整段脚本均未执行'
        );
        await expect(run('DROP TABLE t')).rejects.toThrow('该语句不能执行');
        expect(opened).toBe(0);
    });
});
