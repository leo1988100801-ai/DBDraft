import { useEffect, useRef } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';
import {
    aiBridge,
    resolveProjectModel,
    useAiSettings,
} from '@/lib/ai/ai-settings-store';
import {
    addProposal,
    appendMemoryItem,
    getChat,
    handleAiEvent,
    setConsolidatedUpTo,
    setSentMemory,
    useChat,
} from '@/lib/ai/ai-chat-store';
import { runAiTool, type AiToolResult } from '@/lib/ai/ai-tools';
import {
    addMemory,
    projectMemoryText,
    searchMemory,
} from '@/lib/ai/project-memory';
import { hasNewUserContent } from '@/lib/ai/memory-consolidation';
import { abortDelegations, requestDelegation } from '@/lib/ai/delegation';
import {
    abortSkillInstalls,
    requestSkillInstall,
} from '@/lib/ai/skill-install';
import {
    abortPluginInstalls,
    requestPluginInstall,
} from '@/lib/ai/plugin-install';
import { getProjectAi } from '@/lib/desktop/project/project-store';
import {
    explainQueryTool,
    getDbSchemaTool,
    listConnectionsTool,
} from '@/lib/ai/db-tools';
import { searchSchemaTool } from '@/lib/ai/schema-search';
import { loadDbState } from '@/lib/ai/schema-map-db';
import {
    abortSqlQueries,
    proposeSql,
    requestSqlQuery,
} from '@/lib/ai/sql-cards';
import type { DatabaseType } from '@/lib/domain/database-type';
import { restoreLatestChat, startChatPersistence } from '@/lib/ai/chat-history';
import { CONSOLIDATE_IDLE_MS, runConsolidation } from './memory-upkeep';

/**
 * Answers the assistant's tool calls from the live diagram and feeds chat
 * events into the store. Mounted for the whole editor so a run keeps
 * working while the panel is collapsed.
 */
export const AiToolHost: React.FC<{ sessionKey: string }> = ({
    sessionKey,
}) => {
    const { currentDiagram } = useChartDB();
    const diagramRef = useRef(currentDiagram);
    diagramRef.current = currentDiagram;
    const { settings } = useAiSettings();
    const settingsRef = useRef(settings);
    settingsRef.current = settings;
    const chat = useChat(sessionKey);

    useEffect(() => aiBridge?.onEvent(handleAiEvent), []);

    useEffect(() => {
        startChatPersistence();
        restoreLatestChat(sessionKey).catch((error) =>
            console.warn('恢复上次的对话失败', error)
        );
    }, [sessionKey]);

    useEffect(() => {
        if (chat.status !== 'idle') return;
        abortDelegations(sessionKey);
        abortSkillInstalls(sessionKey);
        abortPluginInstalls(sessionKey);
        abortSqlQueries(sessionKey);
    }, [chat.status, sessionKey]);

    useEffect(
        () => () => {
            abortDelegations(sessionKey);
            abortSkillInstalls(sessionKey);
            abortPluginInstalls(sessionKey);
            abortSqlQueries(sessionKey);
        },
        [sessionKey]
    );

    useEffect(() => {
        if (chat.status !== 'idle' || chat.consolidating) return;
        const from = chat.consolidatedUpTo ?? 0;
        if (!hasNewUserContent(chat, from)) return;
        const timer = setTimeout(() => {
            const current = getChat(sessionKey);
            if (current.status !== 'idle') return;
            setConsolidatedUpTo(sessionKey, current.items.length);
            const diagram = diagramRef.current;
            void runConsolidation({
                projectId: sessionKey,
                chat: current,
                from,
                tables: diagram.tables ?? [],
                databaseType: diagram.databaseType,
                modelId: resolveProjectModel(
                    settingsRef.current,
                    getProjectAi()
                )?.id,
            });
        }, CONSOLIDATE_IDLE_MS);
        return () => clearTimeout(timer);
    }, [chat, sessionKey]);

    useEffect(
        () =>
            aiBridge?.onToolRequest((request) => {
                if (request.sessionKey !== sessionKey) {
                    aiBridge?.respondTool(request.requestId, {
                        text: '这个项目已经关闭',
                        isError: true,
                    });
                    return;
                }
                const dbTools: Record<
                    string,
                    | ((
                          type: DatabaseType,
                          input: Record<string, unknown>
                      ) => Promise<AiToolResult>)
                    | undefined
                > = {
                    list_connections: (type) => listConnectionsTool(type),
                    get_db_schema: getDbSchemaTool,
                    explain_query: explainQueryTool,
                    run_query: (type, input) =>
                        requestSqlQuery(sessionKey, type, input),
                    propose_sql: (type, input) =>
                        proposeSql(sessionKey, type, input),
                };
                const dbTool = dbTools[request.name];
                if (dbTool) {
                    dbTool(
                        diagramRef.current.databaseType,
                        request.args && typeof request.args === 'object'
                            ? (request.args as Record<string, unknown>)
                            : {}
                    )
                        .catch((error) => ({
                            text: `执行失败：${error instanceof Error ? error.message : String(error)}`,
                            isError: true,
                        }))
                        .then((result) =>
                            aiBridge?.respondTool(request.requestId, result)
                        );
                    return;
                }
                if (
                    request.name === 'delegate_to_agent' ||
                    request.name === 'install_skill' ||
                    request.name === 'install_plugin'
                ) {
                    const input =
                        request.args && typeof request.args === 'object'
                            ? (request.args as Record<string, unknown>)
                            : {};
                    (request.name === 'install_skill'
                        ? requestSkillInstall(sessionKey, input)
                        : request.name === 'install_plugin'
                          ? requestPluginInstall(sessionKey, input)
                          : requestDelegation(sessionKey, input, {
                                diagram: diagramRef.current,
                                rulesText: projectMemoryText(getProjectAi()),
                            })
                    )
                        .catch((error) => ({
                            text: `执行失败：${error instanceof Error ? error.message : String(error)}`,
                            isError: true,
                        }))
                        .then((result) =>
                            aiBridge?.respondTool(request.requestId, result)
                        );
                    return;
                }
                let result;
                try {
                    result = runAiTool(request.name, request.args, {
                        diagram: diagramRef.current,
                        addProposal: (summary, items) =>
                            addProposal(sessionKey, summary, items),
                        addMemory: (text) => {
                            const added = addMemory(text, 'ai');
                            if (added.ok) {
                                appendMemoryItem(
                                    sessionKey,
                                    added.memory,
                                    added.masked
                                );
                                // The assistant already knows what it saved.
                                setSentMemory(
                                    sessionKey,
                                    projectMemoryText(getProjectAi())
                                );
                            }
                            return added;
                        },
                        searchMemory: (query) =>
                            searchMemory(getProjectAi(), query),
                        searchSchema: (input) =>
                            searchSchemaTool(
                                diagramRef.current,
                                getProjectAi()?.schemaMap?.entries ?? [],
                                loadDbState(sessionKey),
                                input
                            ),
                    });
                } catch (error) {
                    result = {
                        text: `工具执行失败：${error instanceof Error ? error.message : String(error)}`,
                        isError: true,
                    };
                }
                aiBridge?.respondTool(request.requestId, result);
            }),
        [sessionKey]
    );

    return null;
};
