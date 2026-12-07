import { useEffect, useRef } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';
import { aiBridge } from '@/lib/ai/ai-settings-store';
import {
    addProposal,
    appendMemoryItem,
    handleAiEvent,
    setSentMemory,
} from '@/lib/ai/ai-chat-store';
import { runAiTool } from '@/lib/ai/ai-tools';
import { addMemory, projectMemoryText } from '@/lib/ai/project-memory';
import { getProjectAi } from '@/lib/desktop/project/project-store';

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

    useEffect(() => aiBridge?.onEvent(handleAiEvent), []);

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
