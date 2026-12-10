import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const jobs = require('../../../../electron/db/export/jobs.cjs');

let dir: string;
beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-jobs-'));
});
afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

// 模拟保存对话框：总是选 dir 下的同名文件。
const dialog = {
    showSaveDialog: async (_win: unknown, opts: { defaultPath: string }) => ({
        canceled: false,
        filePath: path.join(dir, path.basename(opts.defaultPath)),
    }),
};
const choose = (owner: number, name: string, format = 'csv') =>
    jobs.chooseFile({
        owner,
        dialog,
        win: null,
        defaultDir: dir,
        name,
        format,
    });

const columns = [{ name: 'id', kind: 'number' }, { name: 'name' }];

describe('导出任务：当前结果', () => {
    it('选文件、分批写入、完成；之后能找到文件', async () => {
        const chosen = await choose(1, '结果');
        expect(chosen.name).toBe('结果.csv');
        await jobs.beginResultExport({
            owner: 1,
            jobId: 'j1',
            token: chosen.token,
            databaseType: 'postgresql',
            columns,
            format: 'csv',
            options: { bom: false },
        });
        await jobs.writeResultRows({ owner: 1, jobId: 'j1', rows: [[1, 'a']] });
        await jobs.writeResultRows({ owner: 1, jobId: 'j1', rows: [[2, 'b']] });
        const summary = await jobs.finishResultExport({
            owner: 1,
            jobId: 'j1',
        });
        expect(summary).toMatchObject({ rows: 2, file: '结果.csv' });
        const file = jobs.finishedFile(1, 'j1');
        expect(fs.readFileSync(file, 'utf8')).toBe('id,name\r\n1,a\r\n2,b\r\n');
        expect(jobs.finishedFile(2, 'j1')).toBeUndefined();
    });

    it('文件名里不能用的字符换成下划线', async () => {
        const chosen = await choose(1, 'a/b:c*?');
        expect(chosen.name).toBe('a_b_c__.csv');
    });

    it('凭据只能用一次，只能由选文件的窗口用，格式要一致', async () => {
        const begin = (owner: number, token: string, format = 'csv') =>
            jobs.beginResultExport({
                owner,
                jobId: `t${Math.random().toString(36).slice(2)}`,
                token,
                databaseType: 'mysql',
                columns,
                format,
                options: {},
            });
        const a = await choose(1, 'a');
        await expect(begin(2, a.token)).rejects.toThrow('请重新选择保存位置');
        const b = await choose(1, 'b');
        await expect(begin(1, b.token, 'json')).rejects.toThrow(
            '导出格式和保存的文件类型不一致'
        );
        await expect(begin(1, 'random')).rejects.toThrow('请重新选择保存位置');
    });

    it('取消后删除没写完的文件，再写入时报已取消', async () => {
        const chosen = await choose(3, 'cancel');
        await jobs.beginResultExport({
            owner: 3,
            jobId: 'j2',
            token: chosen.token,
            databaseType: 'postgresql',
            columns,
            format: 'csv',
            options: {},
        });
        await jobs.writeResultRows({ owner: 3, jobId: 'j2', rows: [[1, 'a']] });
        expect(fs.existsSync(path.join(dir, 'cancel.csv.part'))).toBe(true);
        expect(await jobs.cancelExport({ owner: 3, jobId: 'j2' })).toEqual({
            status: 'cancelled',
        });
        expect(fs.existsSync(path.join(dir, 'cancel.csv.part'))).toBe(false);
        expect(fs.existsSync(path.join(dir, 'cancel.csv'))).toBe(false);
        await expect(
            jobs.writeResultRows({ owner: 3, jobId: 'j2', rows: [[2, 'b']] })
        ).rejects.toThrow('导出任务已结束');
        expect(await jobs.cancelExport({ owner: 3, jobId: 'j2' })).toEqual({
            status: 'idle',
        });
    });

    it('窗口关闭时取消它的全部导出', async () => {
        const chosen = await choose(4, 'owner');
        await jobs.beginResultExport({
            owner: 4,
            jobId: 'j3',
            token: chosen.token,
            databaseType: 'postgresql',
            columns,
            format: 'xlsx'.replace('xlsx', 'csv'),
            options: {},
        });
        const pending = await choose(4, 'unused');
        await jobs.cancelOwnerExports(4);
        expect(fs.existsSync(path.join(dir, 'owner.csv.part'))).toBe(false);
        await expect(
            jobs.beginResultExport({
                owner: 4,
                jobId: 'j4',
                token: pending.token,
                databaseType: 'postgresql',
                columns,
                format: 'csv',
                options: {},
            })
        ).rejects.toThrow('请重新选择保存位置');
    });
});

describe('导出任务：整条查询', () => {
    it('只能导出一条查询语句，写语句在连接数据库之前就被拒绝', async () => {
        const run = async (sql: string) => {
            const chosen = await choose(5, 'q');
            return jobs.exportQuery({
                owner: 5,
                jobId: `q${Math.random().toString(36).slice(2)}`,
                token: chosen.token,
                databaseType: 'postgresql',
                connection: { host: '192.0.2.1', port: 5432 },
                sql,
                format: 'csv',
                options: {},
            });
        };
        await expect(run('select 1; select 2')).rejects.toThrow(
            '一次只能导出一条语句'
        );
        await expect(run('delete from t')).rejects.toThrow();
        await expect(run('  ')).rejects.toThrow('一次只能导出一条语句');
    });
});
