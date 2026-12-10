import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { DatabaseType } from '@/lib/domain/database-type';
import type { ConnectionProfile } from '../connection-profiles';

const saved = vi.hoisted(() => ({
    usable: false,
    remembered: [] as string[],
    session: [] as string[],
}));

vi.mock('../connection-profiles', () => ({
    hasUsablePassword: async () => saved.usable,
    savePassword: async (_type: DatabaseType, _id: string, plain: string) => {
        saved.remembered.push(plain);
    },
    saveSessionPassword: async (
        _type: DatabaseType,
        _id: string,
        plain: string
    ) => {
        saved.session.push(plain);
    },
}));

import {
    cancelPassword,
    getPasswordRequest as pending,
    isAuthFailure,
    requestPassword,
    submitPassword,
    withPassword,
} from '../password-prompt';

const require = createRequire(import.meta.url);
const { explainAuthError } = require('../../../../electron/db/connection.cjs');

const profile = (id: string) => ({ id, name: id }) as ConnectionProfile;
const pg = DatabaseType.POSTGRESQL;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    cancelPassword();
    saved.usable = false;
    saved.remembered = [];
    saved.session = [];
});

describe('主进程识别认证失败', () => {
    it('PostgreSQL 密码错误改成中文提示并保留原始错误', () => {
        const error = Object.assign(
            new Error('password authentication failed for user "u"'),
            { code: '28P01' }
        );
        const wrapped = explainAuthError(error);
        expect(wrapped.code).toBe('DB_AUTH_FAILED');
        expect(isAuthFailure(wrapped.message)).toBe(true);
        expect(wrapped.message).toContain('password authentication failed');
    });

    it('ClickHouse 按错误类型识别', () => {
        const error = Object.assign(new Error('Authentication failed'), {
            type: 'AUTHENTICATION_FAILED',
        });
        expect(isAuthFailure(explainAuthError(error).message)).toBe(true);
    });

    it('其他错误原样返回', () => {
        const error = new Error('relation "t" does not exist');
        expect(explainAuthError(error)).toBe(error);
    });
});

describe('执行前填写密码', () => {
    it('有可用密码时不弹出，直接执行', async () => {
        saved.usable = true;
        const run = vi.fn(async () => undefined);
        await withPassword(pg, profile('a'), run);
        expect(run).toHaveBeenCalledTimes(1);
        expect(pending()).toBeUndefined();
    });

    it('没有密码时先弹出；不记住则只在本次运行保留', async () => {
        const run = vi.fn(async () => undefined);
        const done = withPassword(pg, profile('a'), run);
        await tick();
        expect(pending()?.retry).toBe(false);
        expect(run).not.toHaveBeenCalled();
        await submitPassword('pw', false);
        await done;
        expect(saved.session).toEqual(['pw']);
        expect(saved.remembered).toEqual([]);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('取消后不执行', async () => {
        const run = vi.fn(async () => undefined);
        const done = withPassword(pg, profile('a'), run);
        await tick();
        cancelPassword();
        await done;
        expect(run).not.toHaveBeenCalled();
    });

    it('密码被拒绝时提示重填，填好后再执行一次', async () => {
        saved.usable = true;
        const run = vi
            .fn<() => Promise<string | undefined>>()
            .mockResolvedValueOnce('用户名或密码错误，请重新填写密码。')
            .mockResolvedValueOnce(undefined);
        const done = withPassword(pg, profile('a'), run);
        await tick();
        expect(pending()?.retry).toBe(true);
        await submitPassword('new', true);
        await done;
        expect(saved.remembered).toEqual(['new']);
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('留空确认后本次运行不再询问', async () => {
        const first = withPassword(pg, profile('ch'), async () => undefined);
        await tick();
        await submitPassword('', true);
        await first;
        const run = vi.fn(async () => undefined);
        await withPassword(pg, profile('ch'), run);
        expect(run).toHaveBeenCalledTimes(1);
        expect(pending()).toBeUndefined();
    });

    it('同一个连接同时请求只弹一次，换连接时前一个视为取消', async () => {
        const a1 = requestPassword(pg, profile('a'));
        const a2 = requestPassword(pg, profile('a'));
        const b = requestPassword(pg, profile('b'));
        await expect(a1).resolves.toBe(false);
        await expect(a2).resolves.toBe(false);
        expect(pending()?.profile.id).toBe('b');
        await submitPassword('pw', false);
        await expect(b).resolves.toBe(true);
    });
});
