import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@xyflow/react';
import { FileText, Paperclip, Send, Square, X } from 'lucide-react';
import { Button } from '@/components/button/button';
import { Textarea } from '@/components/textarea/textarea';
import { useChartDB } from '@/hooks/use-chartdb';
import { cn } from '@/lib/utils';
import { databaseTypeLabel } from '@/pages/projects-page/labels';
import { useActiveErView } from '../er-views/er-view-store';
import type { AiContentBlock, AiModelConfig } from '@/lib/ai/ai-bridge';
import { aiBridge } from '@/lib/ai/ai-settings-store';
import {
    appendUserMessage,
    getChat,
    markSendFailed,
    setSentMemory,
    type ChatStatus,
} from '@/lib/ai/ai-chat-store';
import { projectMemoryText } from '@/lib/ai/project-memory';
import { useProject } from '@/lib/desktop/project/project-store';
import { takeAiRequest, usePendingAiRequest } from './ai-panel-store';

type ImageMime = Extract<AiContentBlock, { type: 'image' }>['mimeType'];

interface Attachment {
    id: string;
    name: string;
    mimeType: ImageMime;
    data: string;
    dataUrl: string;
}

interface ContextChip {
    id: string;
    label: string;
    text: string;
}

const IMAGE_TYPES: ImageMime[] = [
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 4;
const MAX_LISTED_TABLES = 20;
const TEXT_EXTS = [
    '.sql',
    '.ddl',
    '.dbml',
    '.md',
    '.markdown',
    '.txt',
    '.csv',
    '.tsv',
    '.json',
    '.xml',
    '.yml',
    '.yaml',
    '.prisma',
    '.java',
    '.kt',
    '.go',
    '.py',
    '.ts',
    '.js',
    '.cs',
];
const MAX_TEXT_FILE_BYTES = 512 * 1024;
const MAX_TEXT_FILES = 5;
const MAX_TEXT_CHARS = 150000;

interface TextAttachment {
    id: string;
    name: string;
    size: number;
    text: string;
}

const isTextFile = (file: File) =>
    TEXT_EXTS.some((ext) => file.name.toLowerCase().endsWith(ext));

const formatSize = (bytes: number) =>
    bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;

const readImage = (file: File) =>
    new Promise<Attachment>((resolve, reject) => {
        if (!IMAGE_TYPES.includes(file.type as ImageMime)) {
            reject(new Error('只支持 PNG、JPEG、WebP、GIF 图片'));
            return;
        }
        if (file.size > MAX_IMAGE_BYTES) {
            reject(new Error('图片不能超过 5 MB'));
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            const dataUrl = String(reader.result);
            resolve({
                id: `${file.name}-${file.size}-${Date.now()}`,
                name: file.name || '粘贴的图片',
                mimeType: file.type as ImageMime,
                data: dataUrl.slice(dataUrl.indexOf(',') + 1),
                dataUrl,
            });
        };
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
    });

export interface AiComposerProps {
    sessionKey: string;
    status: ChatStatus;
    model: AiModelConfig | null;
    disabledReason?: string;
    draft: string;
    onDraftChange: (value: string) => void;
}

export const AiComposer: React.FC<AiComposerProps> = ({
    sessionKey,
    status,
    model,
    disabledReason,
    draft,
    onDraftChange,
}) => {
    const { currentDiagram, tables, databaseType } = useChartDB();
    const project = useProject();
    const memoryText = projectMemoryText(project?.project.ai);
    const activeView = useActiveErView();
    const selectedKey = useStore((s) =>
        s.nodes
            .filter((n) => n.selected && n.type === 'table')
            .map((n) => n.id)
            .join(',')
    );
    const [attachments, setAttachments] = useState<Attachment[]>([]);
    const [textFiles, setTextFiles] = useState<TextAttachment[]>([]);
    const [removedChips, setRemovedChips] = useState<string[]>([]);
    const [showPayload, setShowPayload] = useState(false);
    const [error, setError] = useState<string>();
    const fileInput = useRef<HTMLInputElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const busy = status !== 'idle';

    useEffect(() => setRemovedChips([]), [selectedKey, activeView?.id]);

    const chips = useMemo<ContextChip[]>(() => {
        const byId = new Map(tables.map((t) => [t.id, t]));
        const names = (ids: string[]) => {
            const list = ids
                .map((id) => byId.get(id))
                .filter((t) => !!t)
                .map((t) => (t.schema ? `${t.schema}.${t.name}` : t.name));
            return list.length > MAX_LISTED_TABLES
                ? `${list.slice(0, MAX_LISTED_TABLES).join(', ')} 等 ${list.length} 张`
                : list.join(', ');
        };
        const result: ContextChip[] = [];
        if (activeView) {
            result.push({
                id: `view-${activeView.id}`,
                label: `视图：${activeView.name}`,
                text: `当前打开的 ER 视图「${activeView.name}」，包含表：${names(activeView.tableIds)}`,
            });
        }
        const selected = selectedKey ? selectedKey.split(',') : [];
        if (selected.length) {
            result.push({
                id: `selected-${selectedKey}`,
                label: `已选 ${selected.length} 张表`,
                text: `用户在画布上选中的表：${names(selected)}`,
            });
        }
        return result.filter((chip) => !removedChips.includes(chip.id));
    }, [tables, activeView, selectedKey, removedChips]);

    const contextText = [
        `项目：${currentDiagram.name}；数据库：${databaseTypeLabel(databaseType)}`,
        ...chips.map((chip) => chip.text),
    ].join('\n');

    const addTextFiles = async (files: File[]) => {
        const tooBig = files.find((f) => f.size > MAX_TEXT_FILE_BYTES);
        if (tooBig) {
            throw new Error(
                `${tooBig.name} 超过 512 KB，请只拖入需要的部分，或在项目里允许助手读取项目文件夹`
            );
        }
        const read = await Promise.all(
            files.map(async (file) => ({
                id: `${file.name}-${file.size}-${Date.now()}`,
                name: file.name,
                size: file.size,
                text: await file.text(),
            }))
        );
        const next = [...textFiles, ...read];
        if (next.length > MAX_TEXT_FILES) {
            throw new Error(`一次最多附带 ${MAX_TEXT_FILES} 个文件`);
        }
        const chars = next.reduce((sum, f) => sum + f.text.length, 0);
        if (chars > MAX_TEXT_CHARS) {
            throw new Error('附件内容太长，请拆成几次发送或只保留需要的部分');
        }
        setTextFiles(next);
    };

    const addFiles = async (files: File[]) => {
        setError(undefined);
        const images = files.filter((f) => f.type.startsWith('image/'));
        const texts = files.filter(
            (f) => !f.type.startsWith('image/') && isTextFile(f)
        );
        const unsupported = files.find(
            (f) => !f.type.startsWith('image/') && !isTextFile(f)
        );
        try {
            if (unsupported) {
                throw new Error(
                    `不支持 ${unsupported.name}：可以添加图片，或 SQL、Markdown、CSV、代码等文本文件`
                );
            }
            if (texts.length) await addTextFiles(texts);
            if (images.length) {
                if (!model?.supportsImages) {
                    throw new Error(
                        '当前模型未开启图片输入，可在 AI 设置里修改'
                    );
                }
                const read = await Promise.all(images.map(readImage));
                setAttachments((prev) =>
                    [...prev, ...read].slice(0, MAX_IMAGES)
                );
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
    };

    const send = async (text = draft.trim(), files = textFiles) => {
        if (
            !aiBridge ||
            busy ||
            disabledReason ||
            (!text && !attachments.length && !files.length)
        )
            return;
        const previousMemory = getChat(sessionKey).sentMemory ?? '';
        const memoryBlock =
            memoryText !== previousMemory
                ? `【项目规范与记忆】\n${memoryText || '（已全部清空，之前的约定不再适用）'}\n\n`
                : '';
        const content: AiContentBlock[] = [
            {
                type: 'text',
                text: `${memoryBlock}【当前上下文】\n${contextText}\n\n【用户】\n${text || (files.length ? '请看附件' : '请看图片')}`,
            },
            ...files.map(
                (f): AiContentBlock => ({
                    type: 'text',
                    text: `【附件：${f.name}】\n${f.text}`,
                })
            ),
            ...attachments.map(
                (a): AiContentBlock => ({
                    type: 'image',
                    data: a.data,
                    mimeType: a.mimeType,
                    name: a.name,
                })
            ),
        ];
        appendUserMessage(
            sessionKey,
            text || (files.length ? '（附件）' : '（图片）'),
            attachments.map((a) => ({ name: a.name, dataUrl: a.dataUrl })),
            files.map((f) => ({ name: f.name, size: f.size }))
        );
        onDraftChange('');
        setAttachments([]);
        setTextFiles([]);
        setShowPayload(false);
        setSentMemory(sessionKey, memoryText);
        try {
            await aiBridge.send({
                sessionKey,
                modelId: model?.id,
                databaseType,
                content,
                allowProjectFiles: project?.project.ai?.allowProjectFiles,
                projectSkills: project?.project.ai?.skills,
                disabledSkills: project?.project.ai?.disabledSkills,
                resumeSessionId: getChat(sessionKey).dshSessionId,
            });
        } catch (e) {
            setSentMemory(sessionKey, previousMemory);
            markSendFailed(
                sessionKey,
                (e instanceof Error ? e.message : String(e)).replace(
                    /^Error invoking remote method '[^']+': (Error: )?/,
                    ''
                )
            );
        }
    };

    const request = usePendingAiRequest();
    const sendRef = useRef(send);
    sendRef.current = send;
    useEffect(() => {
        if (!request) return;
        takeAiRequest();
        const files = (request.files ?? []).map((f) => ({
            id: `${f.name}-${Date.now()}`,
            name: f.name,
            size: new Blob([f.text]).size,
            text: f.text,
        }));
        if (request.send && !busy && !disabledReason) {
            void sendRef.current(request.text, files);
            return;
        }
        onDraftChange(request.text);
        if (files.length) setTextFiles(files);
        // A closing dialog or menu restores focus to its trigger first.
        setTimeout(() => {
            const input = inputRef.current;
            if (!input) return;
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        }, 300);
    }, [request, busy, disabledReason, onDraftChange]);

    return (
        <div
            className="flex flex-col gap-1.5 border-t p-2"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
                e.preventDefault();
                addFiles(Array.from(e.dataTransfer.files));
            }}
        >
            <div className="flex flex-wrap items-center gap-1">
                {chips.map((chip) => (
                    <span
                        key={chip.id}
                        className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                    >
                        {chip.label}
                        <button
                            type="button"
                            title="不发送这项"
                            onClick={() =>
                                setRemovedChips((prev) => [...prev, chip.id])
                            }
                        >
                            <X className="size-3" />
                        </button>
                    </span>
                ))}
                <button
                    type="button"
                    className="text-[11px] text-primary hover:underline"
                    onClick={() => setShowPayload(!showPayload)}
                >
                    {showPayload ? '收起' : '查看将发送的内容'}
                </button>
            </div>
            {showPayload ? (
                <div className="max-h-32 overflow-auto whitespace-pre-wrap rounded bg-muted p-1.5 text-[11px] text-muted-foreground">
                    {`随消息发送：\n${contextText}${memoryText ? `\n\n${memoryText}\n（项目规范与记忆在新对话或有改动时发送）` : ''}\n\n表结构由助手按需读取，只读取结构，不读取任何数据。`}
                </div>
            ) : null}
            {attachments.length ? (
                <div className="flex flex-wrap gap-1.5">
                    {attachments.map((a) => (
                        <div key={a.id} className="relative">
                            <img
                                src={a.dataUrl}
                                alt={a.name}
                                className="size-14 rounded border object-cover"
                            />
                            <button
                                type="button"
                                className="absolute -right-1 -top-1 rounded-full bg-background shadow"
                                title="移除"
                                onClick={() =>
                                    setAttachments((prev) =>
                                        prev.filter((x) => x.id !== a.id)
                                    )
                                }
                            >
                                <X className="size-3.5" />
                            </button>
                        </div>
                    ))}
                </div>
            ) : null}
            {textFiles.length ? (
                <div className="flex flex-wrap gap-1">
                    {textFiles.map((f) => (
                        <span
                            key={f.id}
                            className="inline-flex items-center gap-1 rounded border bg-muted/50 px-1.5 py-0.5 text-[11px]"
                        >
                            <FileText className="size-3 text-muted-foreground" />
                            {f.name}
                            <span className="text-muted-foreground">
                                {formatSize(f.size)}
                            </span>
                            <button
                                type="button"
                                title="移除"
                                onClick={() =>
                                    setTextFiles((prev) =>
                                        prev.filter((x) => x.id !== f.id)
                                    )
                                }
                            >
                                <X className="size-3" />
                            </button>
                        </span>
                    ))}
                </div>
            ) : null}
            {error ? (
                <div className="text-[11px] text-destructive">{error}</div>
            ) : null}
            <Textarea
                ref={inputRef}
                value={draft}
                rows={3}
                className="resize-none text-sm"
                placeholder={
                    disabledReason ??
                    '描述你的需求，Enter 发送，Shift+Enter 换行；可以粘贴截图或拖入 SQL 等文件'
                }
                disabled={!!disabledReason}
                onChange={(e) => onDraftChange(e.target.value)}
                onPaste={(e) => {
                    const files = Array.from(e.clipboardData.files);
                    if (files.some((f) => f.type.startsWith('image/'))) {
                        e.preventDefault();
                        addFiles(files);
                    }
                }}
                onKeyDown={(e) => {
                    if (
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                    ) {
                        e.preventDefault();
                        send();
                    }
                }}
                data-testid="ai-input"
            />
            <div className="flex items-center gap-1">
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={cn('h-7 gap-1 px-2 text-xs')}
                    disabled={!!disabledReason}
                    title={
                        model?.supportsImages
                            ? '添加图片，或 SQL、Markdown、CSV 等文本文件'
                            : '添加 SQL、Markdown、CSV 等文本文件（当前模型未开启图片输入）'
                    }
                    onClick={() => fileInput.current?.click()}
                >
                    <Paperclip className="size-3.5" />
                    附件
                </Button>
                <input
                    ref={fileInput}
                    type="file"
                    accept={[
                        ...(model?.supportsImages ? IMAGE_TYPES : []),
                        ...TEXT_EXTS,
                    ].join(',')}
                    multiple
                    className="hidden"
                    onChange={(e) => {
                        addFiles(Array.from(e.target.files ?? []));
                        e.target.value = '';
                    }}
                />
                <span className="ml-1 truncate text-[11px] text-muted-foreground">
                    {model ? model.name : ''}
                </span>
                {busy ? (
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="ml-auto h-7 gap-1"
                        onClick={() => aiBridge?.stop()}
                    >
                        <Square className="size-3" />
                        停止
                    </Button>
                ) : (
                    <Button
                        type="button"
                        size="sm"
                        className="ml-auto h-7 gap-1"
                        disabled={
                            !!disabledReason ||
                            (!draft.trim() &&
                                attachments.length === 0 &&
                                textFiles.length === 0)
                        }
                        onClick={() => send()}
                        data-testid="ai-send"
                    >
                        <Send className="size-3" />
                        发送
                    </Button>
                )}
            </div>
        </div>
    );
};
