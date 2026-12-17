import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
    commit: vi.fn(),
    rollback: vi.fn(),
    closeTab: vi.fn(async () => {}),
}));
vi.mock('@/lib/desktop/desktop-bridge', () => ({
    desktopBridge: { query: bridge },
}));

import { DatabaseType } from '@/lib/domain/database-type';
import {
    answerTransactionConfirm,
    confirmPendingTransactions,
    getTabTransaction,
    isManualCommit,
    markTransactionLost,
    pendingTabIds,
    setTabTransaction,
} from '../query-tx-store';

const closed = { transaction: { open: false } };

beforeEach(() => {
    bridge.commit.mockReset().mockResolvedValue(closed);
    bridge.rollback.mockReset().mockResolvedValue(closed);
    ['a', 'b'].forEach((id) => setTabTransaction(id, undefined));
});

describe('查询标签的提交方式', () => {
    it('查询标签默认手动提交，可以切回自动；ClickHouse 和表数据标签没有手动提交', () => {
        const pg = DatabaseType.POSTGRESQL;
        expect(isManualCommit({ kind: 'query' }, pg)).toBe(true);
        expect(isManualCommit({ kind: 'query', autoCommit: true }, pg)).toBe(
            false
        );
        expect(isManualCommit({ kind: 'table' }, pg)).toBe(false);
        expect(isManualCommit({ kind: 'query' }, DatabaseType.CLICKHOUSE)).toBe(
            false
        );
        expect(isManualCommit({ kind: 'query' }, DatabaseType.MYSQL)).toBe(
            true
        );
    });
});

describe('有未提交修改时的确认', () => {
    it('没有未提交的修改时直接继续', async () => {
        await expect(
            confirmPendingTransactions(pendingTabIds(['a']), '关闭标签')
        ).resolves.toBe(true);
    });

    it('选提交：逐个提交后继续；选取消：不提交也不继续', async () => {
        setTabTransaction('a', { open: true });
        setTabTransaction('b', { open: true });
        const ids = pendingTabIds(['a', 'b']);
        expect(ids).toEqual(['a', 'b']);

        const cancelled = confirmPendingTransactions(ids, '离开项目');
        await answerTransactionConfirm('cancel');
        await expect(cancelled).resolves.toBe(false);
        expect(bridge.commit).not.toHaveBeenCalled();

        const committed = confirmPendingTransactions(ids, '离开项目');
        await answerTransactionConfirm('commit');
        await expect(committed).resolves.toBe(true);
        expect(bridge.commit).toHaveBeenCalledTimes(2);
        expect(pendingTabIds(['a', 'b'])).toEqual([]);
    });

    it('提交失败时停在确认框里显示原因，可以改为回滚', async () => {
        setTabTransaction('a', { open: true });
        bridge.commit.mockRejectedValueOnce(new Error('锁等待超时'));
        let result: boolean | undefined;
        void confirmPendingTransactions(['a'], '关闭标签').then(
            (r) => (result = r)
        );
        await answerTransactionConfirm('commit');
        expect(result).toBeUndefined();
        expect(getTabTransaction('a')?.open).toBe(true);
        await answerTransactionConfirm('rollback');
        await Promise.resolve();
        expect(result).toBe(true);
        expect(bridge.rollback).toHaveBeenCalledTimes(1);
    });

    it('连接断开后事务随会话丢失', () => {
        setTabTransaction('a', { open: true });
        markTransactionLost('a', '语法错误');
        expect(getTabTransaction('a')?.open).toBe(true);
        markTransactionLost(
            'a',
            '与数据库的连接已断开，未提交的事务已丢失，再执行一次会自动重连。'
        );
        expect(getTabTransaction('a')).toBeUndefined();
    });
});
