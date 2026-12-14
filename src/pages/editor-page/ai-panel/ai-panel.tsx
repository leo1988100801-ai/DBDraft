import React, { useEffect, useRef, useState } from 'react';
import {
    BookMarked,
    MessageSquarePlus,
    Settings2,
    Sparkles,
    X,
} from 'lucide-react';
import { Button } from '@/components/button/button';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import {
    updateProjectAi,
    useProject,
} from '@/lib/desktop/project/project-store';
import {
    aiBridge,
    openAiSettingsDialog,
    resolveProjectModel,
    useAiSettings,
} from '@/lib/ai/ai-settings-store';
import { getChat, resetChat, useChat } from '@/lib/ai/ai-chat-store';
import {
    deleteSavedChat,
    openSavedChat,
    saveChatNow,
} from '@/lib/ai/chat-history';
import { hasNewUserContent } from '@/lib/ai/memory-consolidation';
import { errorText } from '@/lib/ai/skill-format';
import { useToast } from '@/components/toast/use-toast';
import { useChartDB } from '@/hooks/use-chartdb';
import { runConsolidation } from './memory-upkeep';
import { QUICK_ACTIONS, setAiPanelOpen } from './ai-panel-store';
import { AiComposer } from './ai-composer';
import { AiProposalCard } from './ai-proposal-card';
import { AiDelegationCard } from './ai-delegation-card';
import { AiSkillInstallCard } from './ai-skill-install-card';
import { AiSqlCard } from './ai-sql-card';
import { AiPluginInstallCard } from './ai-plugin-install-card';
import {
    AiAssistantMessage,
    AiConsolidationCard,
    AiMemoryItem,
    AiNotice,
    AiToolCard,
    AiUserMessage,
} from './ai-message';
import { AiMemoryDialog } from './ai-memory-dialog';
import { AiChatHistoryMenu } from './ai-chat-history-menu';

const STATUS_TEXT = {
    starting: '正在启动 AI 运行环境…',
    running: '思考中…',
};

export const AiPanel: React.FC = () => {
    const project = useProject();
    const { settings, runtime } = useAiSettings();
    const sessionKey = project?.project.id ?? '';
    const chat = useChat(sessionKey);
    const { tables, databaseType } = useChartDB();
    const [draft, setDraft] = useState('');
    const [memoryOpen, setMemoryOpen] = useState(false);
    const scrollRef = useRef<HTMLDivElement>(null);
    const { toast } = useToast();

    const ai = project?.project.ai;
    const models = settings?.models ?? [];
    const model = resolveProjectModel(settings, ai);

    useEffect(() => {
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [chat.items.length, chat.status]);

    if (!project) return null;

    const chooseModel = (id: string) => {
        const next = models.find((m) => m.id === id);
        if (!next) return;
        updateProjectAi({
            enabled: true,
            preferredModel: { vendor: next.vendor, model: next.model },
        });
    };

    /** Leaves the current conversation for a new one or a saved one. */
    const switchChat = async (chatId?: string) => {
        if (chat.status !== 'idle') return;
        const previous = getChat(sessionKey);
        const from = previous.consolidatedUpTo ?? 0;
        if (previous.chatId) {
            await saveChatNow(sessionKey, {
                ...previous,
                consolidatedUpTo: previous.items.length,
            });
        }
        if (chatId) {
            try {
                await openSavedChat(sessionKey, chatId);
            } catch (error) {
                toast({
                    variant: 'destructive',
                    title: '打不开这段对话',
                    description: errorText(error),
                });
                return;
            }
        } else {
            resetChat(sessionKey);
            aiBridge?.reset(sessionKey);
        }
        if (!hasNewUserContent(previous, from)) return;
        void runConsolidation({
            projectId: sessionKey,
            chat: previous,
            from,
            tables,
            databaseType,
            modelId: model?.id,
            previous: true,
        });
    };

    const deleteChat = async (chatId: string) => {
        if (chatId === chat.chatId) {
            if (chat.status !== 'idle') return;
            resetChat(sessionKey);
            aiBridge?.reset(sessionKey);
        }
        await deleteSavedChat(sessionKey, chatId).catch((error) =>
            toast({
                variant: 'destructive',
                title: '删除失败',
                description: errorText(error),
            })
        );
    };

    const disabledReason = !ai?.enabled
        ? '本项目未开启 AI 助手'
        : !model
          ? '还没有配置模型'
          : runtime && !runtime.available
            ? 'AI 运行环境不可用'
            : undefined;

    const header = (
        <div className="flex h-10 shrink-0 items-center gap-1.5 border-b px-2">
            <Sparkles className="size-4 shrink-0 text-primary" />
            <span className="shrink-0 whitespace-nowrap text-sm font-medium">
                AI 助手
            </span>
            {ai?.enabled && models.length > 0 ? (
                <Select value={model?.id} onValueChange={chooseModel}>
                    <SelectTrigger className="ml-1 h-7 w-32 min-w-0 text-xs">
                        <SelectValue placeholder="选择模型" />
                    </SelectTrigger>
                    <SelectContent>
                        {models.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                                {m.name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            ) : null}
            <div className="ml-auto flex shrink-0 items-center">
                <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    title="新对话"
                    disabled={chat.status !== 'idle'}
                    onClick={() => void switchChat()}
                >
                    <MessageSquarePlus className="size-4" />
                </Button>
                <AiChatHistoryMenu
                    sessionKey={sessionKey}
                    currentChatId={chat.chatId}
                    disabled={chat.status !== 'idle'}
                    onOpen={(chatId) => void switchChat(chatId)}
                    onDelete={(chatId) => void deleteChat(chatId)}
                />
                <Button
                    variant="ghost"
                    size="icon"
                    className="relative size-7"
                    title="项目规范、记忆与文件"
                    onClick={() => setMemoryOpen(true)}
                >
                    <BookMarked className="size-4" />
                    {ai?.memories?.length || ai?.rules ? (
                        <span className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />
                    ) : null}
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    title="AI 设置"
                    onClick={openAiSettingsDialog}
                >
                    <Settings2 className="size-4" />
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    title="收起"
                    onClick={() => setAiPanelOpen(false)}
                >
                    <X className="size-4" />
                </Button>
            </div>
        </div>
    );

    const setup = !ai?.enabled ? (
        <div className="flex flex-col gap-2 p-4 text-sm">
            <div className="font-medium">本项目还没有开启 AI 助手</div>
            <div className="text-muted-foreground">
                开启后可以用对话方式设计表结构。助手只读取表结构，所有修改都要你在提案里确认后才会生效。
            </div>
            <Button
                className="self-start"
                onClick={() =>
                    updateProjectAi({
                        enabled: true,
                        ...(model
                            ? {
                                  preferredModel: {
                                      vendor: model.vendor,
                                      model: model.model,
                                  },
                              }
                            : {}),
                    })
                }
                data-testid="ai-enable"
            >
                为本项目开启
            </Button>
        </div>
    ) : !model ? (
        <div className="flex flex-col gap-2 p-4 text-sm">
            <div className="font-medium">还没有配置模型</div>
            <div className="text-muted-foreground">
                支持 DeepSeek、阿里云百炼（通义千问）以及兼容 OpenAI
                接口的模型。API Key 只保存在本机。
            </div>
            <Button className="self-start" onClick={openAiSettingsDialog}>
                去配置模型
            </Button>
        </div>
    ) : runtime && !runtime.available ? (
        <div className="m-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            AI 运行环境不可用：{runtime.reason}
        </div>
    ) : null;

    return (
        <div className="flex h-full min-h-0 flex-col bg-background">
            {header}
            {setup ?? (
                <div
                    ref={scrollRef}
                    className="flex min-h-0 flex-1 select-text flex-col gap-2.5 overflow-y-auto p-3"
                >
                    {chat.items.length === 0 ? (
                        <div className="flex flex-col gap-2">
                            <div className="text-sm text-muted-foreground">
                                我会先读取当前关系图和对应数据库的设计规范，再给出变更提案；提案需要你预览并确认后才会应用。
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {QUICK_ACTIONS.map((action) => (
                                    <button
                                        key={action.label}
                                        type="button"
                                        className="rounded-full border px-2.5 py-0.5 text-xs hover:bg-accent"
                                        onClick={() => setDraft(action.text)}
                                    >
                                        {action.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : null}
                    {chat.items.map((item) => {
                        switch (item.kind) {
                            case 'user':
                                return (
                                    <AiUserMessage key={item.id} item={item} />
                                );
                            case 'assistant':
                                return (
                                    <AiAssistantMessage
                                        key={item.id}
                                        item={item}
                                    />
                                );
                            case 'tool':
                                return <AiToolCard key={item.id} item={item} />;
                            case 'notice':
                                return <AiNotice key={item.id} item={item} />;
                            case 'memory':
                                return (
                                    <AiMemoryItem
                                        key={item.id}
                                        sessionKey={sessionKey}
                                        item={item}
                                    />
                                );
                            case 'consolidation':
                                return (
                                    <AiConsolidationCard
                                        key={item.id}
                                        sessionKey={sessionKey}
                                        item={item}
                                    />
                                );
                            case 'skill-install':
                                return (
                                    <AiSkillInstallCard
                                        key={item.id}
                                        sessionKey={sessionKey}
                                        item={item}
                                    />
                                );
                            case 'plugin-install':
                                return (
                                    <AiPluginInstallCard
                                        key={item.id}
                                        sessionKey={sessionKey}
                                        item={item}
                                    />
                                );
                            case 'sql-card':
                                return (
                                    <AiSqlCard
                                        key={item.id}
                                        sessionKey={sessionKey}
                                        item={item}
                                    />
                                );
                            case 'delegation':
                                return (
                                    <AiDelegationCard
                                        key={item.id}
                                        sessionKey={sessionKey}
                                        item={item}
                                    />
                                );
                            case 'proposal': {
                                const proposal =
                                    chat.proposals[item.proposalId];
                                return proposal ? (
                                    <AiProposalCard
                                        key={item.id}
                                        sessionKey={sessionKey}
                                        proposal={proposal}
                                    />
                                ) : null;
                            }
                        }
                    })}
                    {chat.status !== 'idle' ? (
                        <div className="animate-pulse text-xs text-muted-foreground">
                            {STATUS_TEXT[chat.status]}
                        </div>
                    ) : null}
                    {chat.consolidating ? (
                        <div className="animate-pulse text-xs text-muted-foreground">
                            正在整理记忆…
                        </div>
                    ) : null}
                </div>
            )}
            {setup ? <div className="flex-1" /> : null}
            <AiComposer
                sessionKey={sessionKey}
                status={chat.status}
                model={model}
                disabledReason={disabledReason}
                draft={draft}
                onDraftChange={setDraft}
            />
            {ai?.enabled ? (
                <button
                    type="button"
                    className="pb-1.5 text-center text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() => updateProjectAi({ ...ai, enabled: false })}
                >
                    在本项目停用 AI 助手
                </button>
            ) : null}
            <AiMemoryDialog open={memoryOpen} onOpenChange={setMemoryOpen} />
        </div>
    );
};
