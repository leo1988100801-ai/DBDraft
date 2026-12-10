import { useSyncExternalStore } from 'react';
import type { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type DatabaseConnection,
    type ExportFormat,
    type ExportOptions,
    type ExportSummary,
    type QueryCell,
    type QueryColumn,
} from '@/lib/desktop/desktop-bridge';
import { cleanIpcError } from '../connection-profiles';
import { onTabReleased } from './query-tabs-store';

// 每个标签同时只有一个导出，状态只在内存里。

export interface ExportJob {
    id: string;
    mode: 'result' | 'query';
    format: ExportFormat;
    /** 文件名（不含目录） */
    file: string;
    status: 'running' | 'done' | 'error' | 'cancelled';
    /** 已写入的行数 */
    rows: number;
    /** 当前结果导出时的总行数 */
    total?: number;
    cancelling?: boolean;
    summary?: ExportSummary;
    error?: string;
}

const RESULT_CHUNK_ROWS = 5000;

const listeners = new Set<() => void>();
const jobs = new Map<string, ExportJob>();

const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const update = (tabId: string, id: string, patch: Partial<ExportJob>) => {
    const job = jobs.get(tabId);
    if (!job || job.id !== id) return;
    jobs.set(tabId, { ...job, ...patch });
    emit();
};

let progressBound = false;
const bindProgress = () => {
    if (progressBound || !desktopBridge?.exports) return;
    progressBound = true;
    desktopBridge.exports.onProgress(({ jobId, rows }) => {
        for (const [tabId, job] of jobs) {
            if (job.id === jobId && job.status === 'running') {
                update(tabId, jobId, { rows });
            }
        }
    });
};

const newJobId = () =>
    `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const getExportJob = (tabId: string) => jobs.get(tabId);

export const useExportJob = (tabId: string) =>
    useSyncExternalStore(subscribe, () => jobs.get(tabId));

interface ExportBase {
    tabId: string;
    /** 保存对话框里默认的文件名（不含扩展名） */
    name: string;
    format: ExportFormat;
    options: ExportOptions;
    databaseType: DatabaseType;
}

export type ExportRequest =
    | (ExportBase & {
          mode: 'result';
          columns: QueryColumn[];
          rows: QueryCell[][];
      })
    | (ExportBase & {
          mode: 'query';
          connection: DatabaseConnection;
          sql: string;
      });

/** 选好保存位置后开始导出；在保存对话框里取消时返回 false。 */
export const startExport = async (request: ExportRequest) => {
    const bridge = desktopBridge?.exports;
    if (!bridge) throw new Error('只有桌面版可以导出到文件');
    if (jobs.get(request.tabId)?.status === 'running') {
        throw new Error('这个标签正在导出，请等它完成或先取消');
    }
    bindProgress();
    const chosen = await bridge.chooseFile({
        name: request.name,
        format: request.format,
    });
    if (!chosen) return false;
    const { tabId, format, options, databaseType } = request;
    const id = newJobId();
    jobs.set(tabId, {
        id,
        mode: request.mode,
        format,
        file: chosen.name,
        status: 'running',
        rows: 0,
        ...(request.mode === 'result' ? { total: request.rows.length } : {}),
    });
    emit();
    const target = {
        jobId: id,
        token: chosen.token,
        databaseType,
        format,
        options,
    };
    try {
        let summary: ExportSummary;
        if (request.mode === 'query') {
            summary = await bridge.query({
                ...target,
                connection: request.connection,
                sql: request.sql,
            });
        } else {
            await bridge.beginResult({ ...target, columns: request.columns });
            for (
                let start = 0;
                start < request.rows.length;
                start += RESULT_CHUNK_ROWS
            ) {
                if (jobs.get(tabId)?.cancelling) {
                    throw new Error('导出已取消');
                }
                const chunk = request.rows.slice(
                    start,
                    start + RESULT_CHUNK_ROWS
                );
                const { full } = await bridge.writeResult({
                    jobId: id,
                    rows: chunk,
                });
                update(tabId, id, { rows: start + chunk.length });
                if (full) break;
            }
            summary = await bridge.finishResult({ jobId: id });
        }
        update(tabId, id, {
            status: 'done',
            rows: summary.rows,
            summary,
            cancelling: false,
        });
    } catch (error) {
        const cancelled = !!jobs.get(tabId)?.cancelling;
        if (cancelled) {
            await bridge.cancel({ jobId: id }).catch(() => {});
        }
        update(tabId, id, {
            status: cancelled ? 'cancelled' : 'error',
            cancelling: false,
            ...(cancelled ? {} : { error: cleanIpcError(error) }),
        });
    }
    return true;
};

export const cancelExport = async (tabId: string) => {
    const job = jobs.get(tabId);
    if (!job || job.status !== 'running' || job.cancelling) return;
    update(tabId, job.id, { cancelling: true });
    await desktopBridge?.exports?.cancel({ jobId: job.id }).catch(() => {});
};

export const dismissExport = (tabId: string) => {
    const job = jobs.get(tabId);
    if (!job || job.status === 'running') return;
    jobs.delete(tabId);
    emit();
};

export const revealExport = (tabId: string) => {
    const job = jobs.get(tabId);
    if (job?.status !== 'done') return Promise.resolve(false);
    return desktopBridge?.exports?.reveal({ jobId: job.id }) ?? false;
};

onTabReleased((tabId) => {
    const job = jobs.get(tabId);
    if (!job) return;
    if (job.status === 'running') {
        desktopBridge?.exports?.cancel({ jobId: job.id }).catch(() => {});
    }
    jobs.delete(tabId);
    emit();
});
