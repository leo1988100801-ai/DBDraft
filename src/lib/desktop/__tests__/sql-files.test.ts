import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { registerSqlFileIpc } = require('../../../../electron/sql-files.cjs');

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

let dir: string;
let next: { open?: string | null; save?: string | null };
const dialogs: { kind: string; options: Record<string, unknown> }[] = [];
const handlers = new Map<string, Handler>();

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-sql-'));
    registerSqlFileIpc(
        { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
        () => {},
        {
            app: { getPath: () => dir },
            BrowserWindow: { fromWebContents: () => null },
            dialog: {
                showOpenDialog: async (
                    _win: unknown,
                    options: Record<string, unknown>
                ) => {
                    dialogs.push({ kind: 'open', options });
                    return next.open
                        ? { canceled: false, filePaths: [next.open] }
                        : { canceled: true, filePaths: [] };
                },
                showSaveDialog: async (
                    _win: unknown,
                    options: Record<string, unknown>
                ) => {
                    dialogs.push({ kind: 'save', options });
                    return next.save
                        ? { canceled: false, filePath: next.save }
                        : { canceled: true };
                },
            },
        }
    );
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
    next = {};
    dialogs.length = 0;
});

const call = (channel: string, ...args: unknown[]) =>
    handlers.get(channel)!({ sender: {} }, ...args) as Promise<Record<
        string,
        unknown
    > | null>;
const file = (name: string) => path.join(dir, name);

describe('SQL 文件', () => {
    it('打开：按 UTF-8 读出中文，带 BOM 时去掉并标记；取消时为 null', async () => {
        fs.writeFileSync(file('a.sql'), '\uFEFFselect 1; -- 中文\r\n');
        next.open = file('a.sql');
        expect(await call('sql-file:open')).toMatchObject({
            name: 'a.sql',
            content: 'select 1; -- 中文\r\n',
            bom: true,
        });
        next.open = null;
        expect(await call('sql-file:open')).toBeNull();
    });

    it('打开：超过 10 MB 或不是文本文件时报错', async () => {
        fs.writeFileSync(
            file('big.sql'),
            Buffer.alloc(10 * 1024 * 1024 + 1, 32)
        );
        next.open = file('big.sql');
        await expect(call('sql-file:open')).rejects.toThrow('超过 10 MB');
        fs.writeFileSync(file('bin.sql'), Buffer.from([0x73, 0, 0x71]));
        next.open = file('bin.sql');
        await expect(call('sql-file:open')).rejects.toThrow('不是文本文件');
    });

    it('第一次保存时选位置，没写扩展名时补上 .sql；之后直接写回，不再弹框', async () => {
        next.save = file('新建查询');
        const first = await call('sql-file:save', {
            content: 'select 1;\n',
            suggestedName: '查询 1',
        });
        expect(first).toMatchObject({ name: '新建查询.sql', bom: false });
        expect(dialogs).toHaveLength(1);
        expect(dialogs[0].options.defaultPath).toBe(file('查询 1.sql'));
        await call('sql-file:save', {
            path: first!.path,
            content: 'select 2;\n',
        });
        expect(dialogs).toHaveLength(1);
        expect(fs.readFileSync(file('新建查询.sql'), 'utf8')).toBe(
            'select 2;\n'
        );
    });

    it('写回原文件时保留 BOM，另存为的新文件不带', async () => {
        fs.writeFileSync(file('b.sql'), '\uFEFFold');
        const kept = await call('sql-file:save', {
            path: file('b.sql'),
            content: '中文',
            bom: true,
        });
        expect(kept).toMatchObject({ bom: true });
        expect(fs.readFileSync(file('b.sql'), 'utf8')).toBe('\uFEFF中文');
        next.save = file('c.sql');
        const copy = await call('sql-file:save', {
            path: file('b.sql'),
            content: '中文',
            bom: true,
            saveAs: true,
        });
        expect(copy).toMatchObject({ name: 'c.sql', bom: false });
        expect(dialogs[0].options.defaultPath).toBe(file('b.sql'));
        expect(fs.readFileSync(file('c.sql'), 'utf8')).toBe('中文');
    });

    it('不是 .sql 且没经对话框选过的文件、目录已不存在时，先弹出保存对话框；取消则不写', async () => {
        await call('sql-file:save', { path: file('x.txt'), content: 'a' });
        await call('sql-file:save', {
            path: file('gone/y.sql'),
            content: 'a',
        });
        expect(dialogs.map((d) => d.kind)).toEqual(['save', 'save']);
        expect(fs.existsSync(file('x.txt'))).toBe(false);
        expect(fs.existsSync(file('gone'))).toBe(false);
    });

    it('经对话框打开过的其他扩展名文件可以直接写回', async () => {
        fs.writeFileSync(file('d.txt'), 'old');
        next.open = file('d.txt');
        await call('sql-file:open');
        await call('sql-file:save', { path: file('d.txt'), content: 'new' });
        expect(dialogs.map((d) => d.kind)).toEqual(['open']);
        expect(fs.readFileSync(file('d.txt'), 'utf8')).toBe('new');
    });
});
