import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { setDataDir } = require('../../../../electron/data-dir.cjs');
const secrets = require('../../../../electron/connection-secrets.cjs');
const {
    createFileCipher,
} = require('../../../../electron/cli/server-secrets.cjs');
const { createHost } = require('../../../../electron/cli/cli-host.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-server-'));
const home = path.join(dir, 'home');
const posix = process.platform !== 'win32';
const mode = (file: string) => (fs.statSync(file).mode & 0o777).toString(8);

setDataDir(home);
secrets.setSecretCipher(createFileCipher(home));

afterAll(async () => {
    await sessions.closeAll().catch(() => {});
    secrets.setSecretCipher(null);
    fs.rmSync(dir, { recursive: true, force: true });
});

const pg = {
    id: 'c1',
    name: '测试库',
    host: '127.0.0.1',
    port: '1',
    user: 'reader',
    database: 'demo',
    env: 'test',
    readOnly: false,
};

describe('服务器版命令行：密码加密保存', () => {
    it('文件里没有明文，只有本用户能读，换了密钥解不开', () => {
        secrets.setPassword('project-p1', 'c1', 'Smoke-Secret-42');
        const file = path.join(home, 'connection-secrets.json');
        const text = fs.readFileSync(file, 'utf8');
        expect(text).not.toContain('Smoke-Secret-42');
        expect(text).toMatch(/"v1:/);
        expect(secrets.getPassword('project-p1', 'c1')).toBe('Smoke-Secret-42');
        const key = path.join(home, 'secret.key');
        expect(fs.existsSync(key)).toBe(true);
        if (posix) {
            expect(mode(home)).toBe('700');
            expect(mode(file)).toBe('600');
            expect(mode(key)).toBe('600');
        }
        // 两次加密结果不同（随机 IV）。
        const cipher = createFileCipher(home);
        expect(cipher.encrypt('x')).not.toBe(cipher.encrypt('x'));
        secrets.setSecretCipher(createFileCipher(path.join(dir, 'other')));
        expect(secrets.getPassword('project-p1', 'c1')).toBeNull();
        secrets.setSecretCipher(createFileCipher(home));
    });

    it('密钥文件损坏时报错，不覆盖', () => {
        const other = path.join(dir, 'broken');
        fs.mkdirSync(other, { recursive: true });
        fs.writeFileSync(path.join(other, 'secret.key'), 'short\n');
        expect(() => createFileCipher(other).encrypt('x')).toThrow(
            '密钥文件已损坏'
        );
        expect(fs.readFileSync(path.join(other, 'secret.key'), 'utf8')).toBe(
            'short\n'
        );
    });
});

describe('服务器版命令行：主机', () => {
    const envSecret = (_scope: string, c: { id: string }, kind: string) =>
        kind === 'password' && c.id === 'c2' ? 'from-env' : null;
    const host = createHost({
        version: 'test',
        edition: 'server',
        promptSecret: async () => null,
        promptLine: async () => null,
        envSecret,
        hints: {
            allow: (c: { name: string }) =>
                `请执行 dbdraft conn allow ${c.name}`,
            password: (c: { name: string }) =>
                `请执行 dbdraft conn password ${c.name}`,
            sshSecret: '跳板机',
        },
    });

    it('环境变量里的密码算作已保存', () => {
        const status = host.connectionStatus('project-p1', [
            pg,
            { ...pg, id: 'c2', name: '预发库' },
            { ...pg, id: 'c3', name: '开发库' },
        ]);
        expect(status.c1.hasPassword).toBe(true);
        expect(status.c2.hasPassword).toBe(true);
        expect(status.c3.hasPassword).toBe(false);
    });

    it('没有授权时拒绝，授权后用环境变量的密码连接', async () => {
        const request = {
            scope: 'project-p1',
            projectId: 'p1',
            connection: { ...pg, id: 'c2', name: '预发库' },
            databaseType: 'postgresql',
            sql: 'select 1',
            limit: 10,
        };
        await expect(host.query(request)).rejects.toMatchObject({
            exitCode: 3,
            message: '请执行 dbdraft conn allow 预发库',
        });
        host.setCliGrant({
            scope: 'project-p1',
            connection: request.connection,
            allow: true,
        });
        // 端口 1 没有服务：报的是连不上，而不是没有密码。
        const error = await host.query(request).catch((e: Error) => e);
        expect(error).toBeInstanceOf(Error);
        expect(String(error.message)).not.toContain('conn password');
        const noPassword = await host
            .query({
                ...request,
                connection: { ...pg, id: 'c3', name: '开发库' },
            })
            .catch((e: Error) => e);
        expect(noPassword.message).toMatch(/conn allow|conn password/);
    });

    it('SQLite：授权后查询，写语句被拒绝，执行记录写在数据目录', async () => {
        const dbFile = path.join(dir, 'demo.db');
        const db = new DatabaseSync(dbFile);
        db.exec(
            'create table t(id integer primary key, v text); insert into t(v) values (1),(2),(3);'
        );
        db.close();
        const connection = {
            id: 's1',
            name: '演示库',
            host: dbFile,
            port: '',
            env: 'test',
            readOnly: false,
        };
        const request = {
            scope: 'project-p2',
            projectId: 'p2',
            connection,
            databaseType: 'sqlite',
            sql: 'select count(*) as n from t',
            limit: 10,
        };
        await expect(host.query(request)).rejects.toMatchObject({
            exitCode: 3,
        });
        host.setCliGrant({ scope: 'project-p2', connection, allow: true });
        const result = await host.query(request);
        expect(result.rows).toEqual([[3]]);
        await expect(
            host.query({ ...request, sql: 'delete from t' })
        ).rejects.toMatchObject({ exitCode: 3 });
        expect(fs.existsSync(path.join(home, 'cli-query-history.json'))).toBe(
            true
        );
        expect(fs.readdirSync(path.join(home, 'exec-log')).length).toBe(1);
        host.setCliGrant({ scope: 'project-p2', connection, allow: false });
        await expect(host.query(request)).rejects.toMatchObject({
            exitCode: 3,
        });
    });
});
