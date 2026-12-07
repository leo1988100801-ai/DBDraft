import type { DBTable } from '@/lib/domain/db-table';
import type { DatabaseType } from '@/lib/domain/database-type';
import {
    appendConsolidationItem,
    appendNotice,
    setConsolidating,
    type ChatState,
} from '@/lib/ai/ai-chat-store';
import { consolidateConversation } from '@/lib/ai/memory-consolidation';

/** Quiet time after the last reply before the conversation is consolidated. */
export const CONSOLIDATE_IDLE_MS = 3 * 60 * 1000;

export const runConsolidation = async ({
    projectId,
    chat,
    from,
    tables,
    databaseType,
    modelId,
    previous,
}: {
    projectId: string;
    chat: ChatState;
    from: number;
    tables: DBTable[];
    databaseType: DatabaseType;
    modelId?: string | null;
    previous?: boolean;
}) => {
    setConsolidating(projectId, true);
    try {
        const applied = await consolidateConversation({
            projectId,
            chat,
            from,
            tables,
            databaseType,
            modelId,
        });
        if (!applied || (!applied.changes.length && !applied.archive)) return;
        appendConsolidationItem(projectId, {
            previous,
            archiveTitle: applied.archive?.title,
            changes: applied.changes,
        });
    } catch (error) {
        appendNotice(
            projectId,
            'error',
            `记忆整理失败：${error instanceof Error ? error.message : String(error)}`
        );
    } finally {
        setConsolidating(projectId, false);
    }
};
