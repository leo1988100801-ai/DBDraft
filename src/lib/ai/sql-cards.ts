import type { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type WriteConfirm,
    type WriteEstimates,
    type WritePlan,
} from '@/lib/desktop/desktop-bridge';
import { writeOutcomeText } from '@/lib/desktop/write-outcome';
import { cleanIpcError, loadProfiles } from '@/lib/desktop/connection-profiles';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import { isAuthFailure, withPassword } from '@/lib/desktop/password-prompt';
import type { AiToolResult } from './ai-tools';
import {
    appendSqlCard,
    findSqlCard,
    updateSqlCard,
    type SqlCardItem,
} from './ai-chat-store';
import { aiQueryTarget, findAiConnection } from './db-tools';

/** 等待用户处理的 run_query，按卡片 id。 */
const pending = new Map<
    string,
    { key: string; resolve: (result: AiToolResult) => void }
>();

/** 用户点过“取消”的卡片；这时执行返回的报错不是语句本身的问题。 */
const cancelledByUser = new Set<string>();

const settle = (itemId: string, result: AiToolResult) => {
    const entry = pending.get(itemId);
    if (!entry) return;
    pending.delete(itemId);
    entry.resolve(result);
};

const textArg = (value: unknown) =>
    typeof value === 'string' ? value.trim() : '';

const prepare = async (
    databaseType: DatabaseType,
    input: Record<string, unknown>,
    mode: 'read' | 'write'
) => {
    const sql = textArg(input.sql);
    if (!sql) return { error: 'sql 不能为空' };
    const found = await findAiConnection(databaseType, input.connection);
    if ('error' in found) return { error: found.error };
    const target = aiQueryTarget(databaseType, found.profile);
    try {
        await desktopBridge?.aiQuery?.check({ ...target, mode, sql });
    } catch (error) {
        return { error: cleanIpcError(error) };
    }
    const p = toProjectConnection(found.profile);
    return {
        found,
        card: {
            mode,
            connectionId: p.id,
            connectionName: p.name,
            env: p.env,
            database: p.database || undefined,
            sql,
            summary:
                textArg(input.summary) || (mode === 'read' ? '查询' : '写入'),
        },
    };
};

/** run_query：出卡片，等用户执行（或按连接设置直接执行）后把结果交回模型。 */
export const requestSqlQuery = async (
    key: string,
    databaseType: DatabaseType,
    input: Record<string, unknown>
): Promise<AiToolResult> => {
    if (!desktopBridge?.aiQuery) {
        return { text: '当前环境不能连接数据库', isError: true };
    }
    const prepared = await prepare(databaseType, input, 'read');
    if ('error' in prepared) return { text: prepared.error!, isError: true };
    const auto = prepared.found.options.autoRun;
    const itemId = appendSqlCard(key, {
        ...prepared.card,
        status: 'confirm',
        ...(auto ? { auto: true } : {}),
    });
    const result = new Promise<AiToolResult>((resolve) => {
        pending.set(itemId, { key, resolve });
    });
    if (auto) void executeSqlQuery(key, databaseType, itemId);
    return result;
};

const profileOf = (databaseType: DatabaseType, item: SqlCardItem) =>
    loadProfiles(databaseType).find((p) => p.id === item.connectionId);

/** 执行只读查询卡片。 */
export const executeSqlQuery = async (
    key: string,
    databaseType: DatabaseType,
    itemId: string
) => {
    const item = findSqlCard(key, itemId);
    const bridge = desktopBridge?.aiQuery;
    if (!item || item.mode !== 'read' || item.status !== 'confirm' || !bridge)
        return;
    const profile = profileOf(databaseType, item);
    if (!profile) {
        updateSqlCard(key, itemId, {
            status: 'failed',
            error: '这个连接已经删除',
        });
        settle(itemId, { text: '连接已被删除，查询没有执行', isError: true });
        return;
    }
    updateSqlCard(key, itemId, { status: 'running', error: undefined });
    let finished = false;
    await withPassword(databaseType, profile, async () => {
        try {
            const out = await bridge.run({
                ...aiQueryTarget(databaseType, profile),
                cardId: itemId,
                sql: item.sql,
            });
            const { modelText, sentData, ...result } = out;
            finished = true;
            if (result.error && cancelledByUser.has(itemId)) {
                const text =
                    '用户取消了这条查询。不要重复提交相同的语句；需要的话问用户想怎么调整。';
                updateSqlCard(key, itemId, {
                    status: 'cancelled',
                    result,
                    modelText: text,
                    sentData: false,
                    error: undefined,
                });
                settle(itemId, { text });
                return undefined;
            }
            updateSqlCard(key, itemId, {
                status: result.error ? 'failed' : 'done',
                result,
                modelText,
                sentData,
                error: undefined,
            });
            settle(itemId, { text: modelText, isError: !!result.error });
            return undefined;
        } catch (error) {
            const message = cleanIpcError(error);
            if (isAuthFailure(message)) return message;
            finished = true;
            updateSqlCard(key, itemId, { status: 'failed', error: message });
            settle(itemId, {
                text: `查询没有执行成功：${message}`,
                isError: true,
            });
            return undefined;
        }
    });
    if (!finished) {
        updateSqlCard(key, itemId, {
            status: 'cancelled',
            error: '没有填写密码，查询没有执行',
        });
        settle(itemId, {
            text: '用户没有填写连接密码，查询没有执行',
            isError: true,
        });
    }
};

export const rejectSqlQuery = (key: string, itemId: string) => {
    if (!pending.has(itemId)) return;
    updateSqlCard(key, itemId, { status: 'rejected' });
    settle(itemId, {
        text: '用户拒绝执行这条查询。不要重复提交相同的语句；需要的话问用户想怎么调整。',
    });
};

export const cancelSqlCard = async (itemId: string) => {
    cancelledByUser.add(itemId);
    await desktopBridge?.aiQuery?.cancel({ cardId: itemId }).catch(() => {});
};

/** 对话结束：还在等确认的查询不再执行。 */
export const abortSqlQueries = (key: string) => {
    for (const [itemId, entry] of pending) {
        if (entry.key !== key) continue;
        if (findSqlCard(key, itemId)?.status === 'running') continue;
        updateSqlCard(key, itemId, { status: 'cancelled' });
        settle(itemId, { text: '对话已结束' });
    }
};

/** propose_sql：只出写入卡片，不等结果。 */
export const proposeSql = async (
    key: string,
    databaseType: DatabaseType,
    input: Record<string, unknown>
): Promise<AiToolResult> => {
    if (!desktopBridge?.aiQuery) {
        return { text: '当前环境不能连接数据库', isError: true };
    }
    const prepared = await prepare(databaseType, input, 'write');
    if ('error' in prepared) return { text: prepared.error!, isError: true };
    appendSqlCard(key, { ...prepared.card, status: 'confirm' });
    return {
        text: '已生成写入卡片，等待用户确认两次后执行；你不会收到执行结果，不要重复提交相同的语句。',
    };
};

/** 写入卡片的执行方案和估算影响行数；要连接数据库，需要时先问密码。 */
export const planSqlWrite = async (
    databaseType: DatabaseType,
    item: SqlCardItem
): Promise<
    { plan: WritePlan; estimates: WriteEstimates } | { error: string }
> => {
    const bridge = desktopBridge?.aiQuery;
    const profile = profileOf(databaseType, item);
    if (!bridge) return { error: '当前环境不能连接数据库' };
    if (!profile) return { error: '这个连接已经删除' };
    let out:
        | { plan: WritePlan; estimates: WriteEstimates }
        | { error: string }
        | undefined;
    await withPassword(databaseType, profile, async () => {
        try {
            out = await bridge.plan({
                ...aiQueryTarget(databaseType, profile),
                sql: item.sql,
            });
            return undefined;
        } catch (error) {
            const message = cleanIpcError(error);
            if (isAuthFailure(message)) return message;
            out = { error: message };
            return undefined;
        }
    });
    return out ?? { error: '没有填写密码，不能生成执行方案' };
};

/** 用户在确认框里核对执行方案后执行写入卡片。 */
export const executeSqlWrite = async (
    key: string,
    databaseType: DatabaseType,
    itemId: string,
    confirm: WriteConfirm = {}
) => {
    const item = findSqlCard(key, itemId);
    const bridge = desktopBridge?.aiQuery;
    if (!item || item.mode !== 'write' || item.status !== 'confirm' || !bridge)
        return;
    const profile = profileOf(databaseType, item);
    if (!profile) {
        updateSqlCard(key, itemId, {
            status: 'failed',
            error: '这个连接已经删除',
        });
        return;
    }
    updateSqlCard(key, itemId, { status: 'running', error: undefined });
    let finished = false;
    await withPassword(databaseType, profile, async () => {
        try {
            const out = await bridge.write({
                ...aiQueryTarget(databaseType, profile),
                cardId: itemId,
                sql: item.sql,
                confirm,
            });
            finished = true;
            const summary = writeOutcomeText(out);
            updateSqlCard(key, itemId, {
                status: out.failed
                    ? out.cancelled
                        ? 'cancelled'
                        : 'failed'
                    : 'done',
                writeResults: out.results,
                writeSummary: out.failed ? undefined : summary,
                error: out.failed ? summary : undefined,
            });
            return undefined;
        } catch (error) {
            const message = cleanIpcError(error);
            if (isAuthFailure(message)) return message;
            finished = true;
            updateSqlCard(key, itemId, { status: 'failed', error: message });
            return undefined;
        }
    });
    if (!finished) {
        updateSqlCard(key, itemId, {
            status: 'confirm',
            error: '没有填写密码，没有执行',
        });
    }
};

export const discardSqlWrite = (key: string, itemId: string) =>
    updateSqlCard(key, itemId, { status: 'rejected' });
