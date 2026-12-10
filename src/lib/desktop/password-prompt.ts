import { useSyncExternalStore } from 'react';
import type { DatabaseType } from '@/lib/domain/database-type';
import {
    hasUsablePassword,
    savePassword,
    saveSessionPassword,
    type ConnectionProfile,
} from './connection-profiles';

// 连接没有密码可用时（项目发给别人、换了电脑），用之前先请用户填写；
// 填错了数据库报“用户名或密码错误”，再请用户重填。

/** 主进程把各数据库的认证失败统一成以这句开头的错误。 */
export const AUTH_FAILED = '用户名或密码错误';

export const isAuthFailure = (message?: string) =>
    !!message?.startsWith(AUTH_FAILED);

export interface PasswordRequest {
    databaseType: DatabaseType;
    profile: ConnectionProfile;
    /** 刚才的密码被数据库拒绝了。 */
    retry: boolean;
}

type PendingRequest = PasswordRequest & {
    waiters: ((ok: boolean) => void)[];
};

let current: PendingRequest | undefined;
const finish = (request: PendingRequest, ok: boolean) =>
    request.waiters.forEach((resolve) => resolve(ok));
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

// 本次运行里留空确认过不需要密码的连接（如 ClickHouse 的 default 用户），不再询问。
const noPassword = new Set<string>();

/**
 * 弹出填写密码；填好返回 true，取消返回 false。
 * 同一个连接同时有几处要密码（如对象树几个节点一起读取）时只弹一次。
 */
export const requestPassword = (
    databaseType: DatabaseType,
    profile: ConnectionProfile,
    retry = false
) =>
    new Promise<boolean>((resolve) => {
        if (current?.profile.id === profile.id) {
            current.waiters.push(resolve);
            if (retry && !current.retry) {
                current = { ...current, retry };
                emit();
            }
            return;
        }
        if (current) finish(current, false);
        current = { databaseType, profile, retry, waiters: [resolve] };
        emit();
    });

/** 有密码可用就直接返回 true，否则先请用户填写。 */
export const ensurePassword = async (
    databaseType: DatabaseType,
    profile: ConnectionProfile
) => {
    if (
        noPassword.has(profile.id) ||
        (await hasUsablePassword(databaseType, profile))
    ) {
        return true;
    }
    return requestPassword(databaseType, profile);
};

export const submitPassword = async (plain: string, remember: boolean) => {
    const request = current;
    if (!request) return;
    const { databaseType, profile } = request;
    if (!plain) {
        noPassword.add(profile.id);
    } else {
        noPassword.delete(profile.id);
        if (remember) await savePassword(databaseType, profile.id, plain);
        else await saveSessionPassword(databaseType, profile.id, plain);
    }
    if (current?.waiters !== request.waiters) return;
    current = undefined;
    emit();
    finish(request, true);
};

export const cancelPassword = () => {
    const request = current;
    current = undefined;
    emit();
    if (request) finish(request, false);
};

export const getPasswordRequest = (): PasswordRequest | undefined => current;

export const usePasswordRequest = () =>
    useSyncExternalStore(subscribe, getPasswordRequest);

/**
 * 确认有密码再执行 run（返回整次执行的错误信息）；认证失败时请用户重填，
 * 填好后再执行一次，直到成功或用户取消。
 */
export const withPassword = async (
    databaseType: DatabaseType,
    profile: ConnectionProfile,
    run: () => Promise<string | undefined>
) => {
    if (!(await ensurePassword(databaseType, profile))) return;
    let error = await run();
    while (isAuthFailure(error)) {
        noPassword.delete(profile.id);
        if (!(await requestPassword(databaseType, profile, true))) return;
        error = await run();
    }
};
