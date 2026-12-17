import React, { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
    Archive,
    BookMarked,
    ChevronDown,
    ChevronRight,
    CircleAlert,
    FileText,
    Wrench,
} from 'lucide-react';
import { useChartDB } from '@/hooks/use-chartdb';
import { useFocusOn } from '@/hooks/use-focus-on';
import { cn } from '@/lib/utils';
import { findTable } from '@/lib/ai/proposal';
import { agentInfo } from '@/lib/ai/ai-bridge';
import {
    markConsolidationUndone,
    markMemoryWithdrawn,
    type ChatItem,
} from '@/lib/ai/ai-chat-store';
import { removeMemory } from '@/lib/ai/project-memory';
import { isSqlBlock } from '@/lib/desktop/query/sql-block';
import { AiSqlActions } from './ai-sql-actions';
import {
    undoMemoryChange,
    type MemoryChange,
} from '@/lib/ai/memory-consolidation';

const shortToolName = (name: string) => name.replace(/^mcp__dbdraft__/, '');

const parseArgs = (args: string): Record<string, unknown> => {
    try {
        const value = JSON.parse(args);
        return value && typeof value === 'object' ? value : {};
    } catch {
        return {};
    }
};

const toolTitle = (name: string, args: string) => {
    const a = parseArgs(args);
    switch (shortToolName(name)) {
        case 'get_diagram_overview':
            return typeof a.group === 'string'
                ? `读取分组「${a.group}」的表`
                : '读取关系图概况';
        case 'get_tables':
            return `读取表结构：${(Array.isArray(a.tables) ? a.tables : []).join('、')}`;
        case 'propose_changes':
            return '提交变更提案';
        case 'remember':
            return '写入项目记忆';
        case 'search_memory':
            return `查找历史记忆：${typeof a.query === 'string' ? a.query : ''}`;
        case 'list_project_files':
            return `查看项目文件夹${typeof a.keyword === 'string' && a.keyword ? `（${a.keyword}）` : ''}`;
        case 'read_project_file':
            return `读取文件：${String(a.path ?? '')}`;
        case 'skill':
            return `加载规范：${String(a.name ?? a.skill ?? '')}`;
        case 'search_skill_market':
            return `搜索 Skill 市场${typeof a.query === 'string' && a.query ? `：${a.query}` : ''}`;
        case 'install_skill':
            return `安装 Skill：${String(a.name ?? '')}`;
        case 'search_plugin_market':
            return `搜索插件市场${typeof a.query === 'string' && a.query ? `：${a.query}` : ''}`;
        case 'install_plugin':
            return `安装插件：${String(a.name ?? '')}`;
        case 'delegate_to_agent':
            return `委派 ${agentInfo(String(a.agent)).label}：${String(a.summary ?? '')}`;
        case 'search_schema':
            return `在库表地图里找表：${[a.query, a.domain].filter((v) => typeof v === 'string' && v).join(' · ')}`;
        case 'list_connections':
            return '查看可用的数据库连接';
        case 'get_db_schema': {
            const tables = Array.isArray(a.tables) ? a.tables.join('、') : '';
            const where = [a.database, a.schema]
                .filter((v) => typeof v === 'string' && v)
                .join('.');
            return `读取真实库结构（${String(a.connection ?? '')}）${tables ? `：${tables}` : where ? `：${where}` : ''}`;
        }
        case 'explain_query':
            return `查看执行计划（${String(a.connection ?? '')}）`;
        case 'run_query':
            return `查询：${String(a.summary ?? '')}`;
        case 'propose_sql':
            return `提交写入语句：${String(a.summary ?? '')}`;
        default: {
            const [plugin, tool] = shortToolName(name).split('__');
            return tool
                ? `调用插件 ${plugin.replace(/_/g, '-')} 的工具 ${tool}`
                : `调用工具 ${shortToolName(name)}`;
        }
    }
};

export const AiToolCard: React.FC<{
    item: Extract<ChatItem, { kind: 'tool' }>;
}> = ({ item }) => {
    const [open, setOpen] = useState(false);
    const pending = item.result === undefined;
    return (
        <div className="rounded-md border text-xs">
            <button
                type="button"
                className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-muted-foreground hover:bg-accent"
                onClick={() => setOpen(!open)}
            >
                {open ? (
                    <ChevronDown className="size-3 shrink-0" />
                ) : (
                    <ChevronRight className="size-3 shrink-0" />
                )}
                {item.isError ? (
                    <CircleAlert className="size-3 shrink-0 text-destructive" />
                ) : (
                    <Wrench className="size-3 shrink-0" />
                )}
                <span className="truncate">
                    {toolTitle(item.name, item.args)}
                </span>
                {pending ? (
                    <span className="ml-auto shrink-0 animate-pulse">
                        执行中…
                    </span>
                ) : null}
            </button>
            {open ? (
                <div className="max-h-64 overflow-auto border-t px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
                    <div className="whitespace-pre-wrap break-all">
                        {item.args}
                    </div>
                    {item.result !== undefined ? (
                        <div
                            className={cn(
                                'mt-1.5 whitespace-pre-wrap break-all border-t pt-1.5',
                                item.isError && 'text-destructive'
                            )}
                        >
                            {item.result}
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
};

/** Markdown with inline `table_name` code spans that jump to the table. */
export const AiMarkdown: React.FC<{ text: string }> = ({ text }) => {
    const { tables } = useChartDB();
    const { focusOnTable } = useFocusOn();
    const components = useMemo(
        () => ({
            code: ({
                children,
                className,
            }: {
                children?: React.ReactNode;
                className?: string;
            }) => {
                const value = String(children ?? '');
                const table =
                    !className && !value.includes('\n')
                        ? findTable(tables, value.trim())
                        : undefined;
                if (table) {
                    return (
                        <button
                            type="button"
                            className="rounded bg-muted px-1 font-mono text-[0.9em] text-primary hover:underline"
                            title="在画布上定位"
                            onClick={() => focusOnTable(table.id)}
                        >
                            {value}
                        </button>
                    );
                }
                return (
                    <code
                        className={cn(
                            'rounded bg-muted px-1 font-mono text-[0.9em]',
                            className
                        )}
                    >
                        {children}
                    </code>
                );
            },
            pre: ({ children }: { children?: React.ReactNode }) => {
                const code = React.isValidElement<{
                    className?: string;
                    children?: React.ReactNode;
                }>(children)
                    ? children.props
                    : undefined;
                const text = String(code?.children ?? '').replace(/\n$/, '');
                const block = (
                    <pre className="overflow-auto p-2 text-xs [&_code]:bg-transparent [&_code]:p-0">
                        {children}
                    </pre>
                );
                return (
                    <div className="my-1.5 overflow-hidden rounded-md bg-muted">
                        {code && isSqlBlock(code.className, text) ? (
                            <AiSqlActions sql={text} />
                        ) : null}
                        {block}
                    </div>
                );
            },
            p: ({ children }: { children?: React.ReactNode }) => (
                <p className="my-1 leading-relaxed">{children}</p>
            ),
            ul: ({ children }: { children?: React.ReactNode }) => (
                <ul className="my-1 list-disc pl-5">{children}</ul>
            ),
            ol: ({ children }: { children?: React.ReactNode }) => (
                <ol className="my-1 list-decimal pl-5">{children}</ol>
            ),
            table: ({ children }: { children?: React.ReactNode }) => (
                <div className="my-1.5 overflow-auto">
                    <table className="text-xs [&_td]:border [&_td]:px-1.5 [&_td]:py-0.5 [&_th]:border [&_th]:px-1.5 [&_th]:py-0.5">
                        {children}
                    </table>
                </div>
            ),
            a: ({
                children,
                href,
            }: {
                children?: React.ReactNode;
                href?: string;
            }) => (
                <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary underline"
                >
                    {children}
                </a>
            ),
        }),
        [tables, focusOnTable]
    );
    return (
        <div className="break-words text-sm">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
                {text}
            </ReactMarkdown>
        </div>
    );
};

export const AiAssistantMessage: React.FC<{
    item: Extract<ChatItem, { kind: 'assistant' }>;
}> = ({ item }) => {
    const [showReasoning, setShowReasoning] = useState(false);
    return (
        <div className="flex flex-col gap-1">
            {item.reasoning ? (
                <button
                    type="button"
                    className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => setShowReasoning(!showReasoning)}
                >
                    {showReasoning ? (
                        <ChevronDown className="size-3" />
                    ) : (
                        <ChevronRight className="size-3" />
                    )}
                    思考过程
                </button>
            ) : null}
            {showReasoning ? (
                <div className="whitespace-pre-wrap border-l-2 pl-2 text-xs text-muted-foreground">
                    {item.reasoning}
                </div>
            ) : null}
            {item.text ? <AiMarkdown text={item.text} /> : null}
        </div>
    );
};

export const AiUserMessage: React.FC<{
    item: Extract<ChatItem, { kind: 'user' }>;
}> = ({ item }) => (
    <div className="flex max-w-[90%] flex-col gap-1.5 self-end rounded-lg bg-accent px-3 py-2 text-sm">
        {item.images.length ? (
            <div className="flex flex-wrap gap-1.5">
                {item.images.map((image) => (
                    <img
                        key={image.dataUrl.slice(-32)}
                        src={image.dataUrl}
                        alt={image.name}
                        className="max-h-24 rounded border object-contain"
                    />
                ))}
            </div>
        ) : null}
        {item.files?.length ? (
            <div className="flex flex-wrap gap-1">
                {item.files.map((file) => (
                    <span
                        key={file.name}
                        className="inline-flex items-center gap-1 rounded border bg-background px-1.5 py-0.5 text-[11px]"
                    >
                        <FileText className="size-3 text-muted-foreground" />
                        {file.name}
                    </span>
                ))}
            </div>
        ) : null}
        <div className="whitespace-pre-wrap break-words">{item.text}</div>
    </div>
);

export const AiNotice: React.FC<{
    item: Extract<ChatItem, { kind: 'notice' }>;
}> = ({ item }) => (
    <div
        className={cn(
            'rounded-md px-2 py-1.5 text-xs',
            item.tone === 'error'
                ? 'bg-destructive/10 text-destructive'
                : 'text-center text-muted-foreground'
        )}
    >
        {item.text}
    </div>
);

const CHANGE_LABEL: Record<MemoryChange['op'], string> = {
    add: '新增',
    update: '更新',
    remove: '删除',
    demote: '移到历史摘要',
};

const changeText = (change: MemoryChange) =>
    change.op === 'update' ? change.after : change.memory.text;

export const AiConsolidationCard: React.FC<{
    sessionKey: string;
    item: Extract<ChatItem, { kind: 'consolidation' }>;
}> = ({ sessionKey, item }) => (
    <div className="flex flex-col gap-1 rounded-md border border-dashed px-2 py-1.5 text-xs">
        <div className="flex items-center gap-1.5 text-muted-foreground">
            <Archive className="size-3.5 shrink-0 text-primary" />
            {item.previous ? '上一段对话已整理进记忆' : '已自动整理记忆'}
        </div>
        {item.archiveTitle ? (
            <div className="pl-5">
                <span className="text-muted-foreground">历史摘要：</span>
                {item.archiveTitle}
            </div>
        ) : null}
        {item.changes.map((change, index) => {
            const undone = item.undone.includes(index);
            return (
                <div key={index} className="flex items-start gap-2 pl-5">
                    <div
                        className={cn(
                            'min-w-0 flex-1',
                            undone && 'text-muted-foreground line-through'
                        )}
                    >
                        <span className="text-muted-foreground">
                            长期记忆{CHANGE_LABEL[change.op]}：
                        </span>
                        {changeText(change)}
                        {change.op === 'update' ? (
                            <span className="block text-muted-foreground">
                                原来：{change.before}
                            </span>
                        ) : null}
                    </div>
                    {undone ? (
                        <span className="shrink-0 text-muted-foreground">
                            已撤回
                        </span>
                    ) : (
                        <button
                            type="button"
                            className="shrink-0 text-primary hover:underline"
                            onClick={() => {
                                undoMemoryChange(change);
                                markConsolidationUndone(
                                    sessionKey,
                                    item.id,
                                    index
                                );
                            }}
                        >
                            撤回
                        </button>
                    )}
                </div>
            );
        })}
    </div>
);

export const AiMemoryItem: React.FC<{
    sessionKey: string;
    item: Extract<ChatItem, { kind: 'memory' }>;
}> = ({ sessionKey, item }) => (
    <div className="flex items-start gap-2 rounded-md border border-dashed px-2 py-1.5 text-xs">
        <BookMarked className="mt-0.5 size-3.5 shrink-0 text-primary" />
        <div
            className={cn(
                'min-w-0 flex-1',
                item.withdrawn && 'text-muted-foreground line-through'
            )}
        >
            <span className="text-muted-foreground">已记入项目记忆：</span>
            {item.text}
            {item.masked ? (
                <span className="text-amber-600">（疑似密钥的内容已打码）</span>
            ) : null}
        </div>
        {item.withdrawn ? (
            <span className="shrink-0 text-muted-foreground">已撤回</span>
        ) : (
            <button
                type="button"
                className="shrink-0 text-primary hover:underline"
                onClick={() => {
                    removeMemory(item.memoryId);
                    markMemoryWithdrawn(sessionKey, item.id);
                }}
            >
                撤回
            </button>
        )}
    </div>
);
