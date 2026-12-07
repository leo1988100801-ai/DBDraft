import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@xyflow/react';
import { ImagePlus, Send, Square, X } from 'lucide-react';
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
    markSendFailed,
    type ChatStatus,
} from '@/lib/ai/ai-chat-store';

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
    const activeView = useActiveErView();
    const selectedKey = useStore((s) =>
        s.nodes
            .filter((n) => n.selected && n.type === 'table')
            .map((n) => n.id)
            .join(',')
    );
    const [attachments, setAttachments] = useState<Attachment[]>([]);
    const [removedChips, setRemovedChips] = useState<string[]>([]);
    const [showPayload, setShowPayload] = useState(false);
    const [error, setError] = useState<string>();
    const fileInput = useRef<HTMLInputElement>(null);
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

    const addFiles = async (files: File[]) => {
        setError(undefined);
        const images = files.filter((f) => f.type.startsWith('image/'));
        if (images.length === 0) return;
        if (!model?.supportsImages) {
            setError('当前模型未开启图片输入，可在 AI 设置里修改');
            return;
        }
        try {
            const read = await Promise.all(images.map(readImage));
            setAttachments((prev) => [...prev, ...read].slice(0, MAX_IMAGES));
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
    };

    const send = async () => {
        const text = draft.trim();
        if (
            !aiBridge ||
            busy ||
            disabledReason ||
            (!text && !attachments.length)
        )
            return;
        const content: AiContentBlock[] = [
            {
                type: 'text',
                text: `【当前上下文】\n${contextText}\n\n【用户】\n${text || '请看图片'}`,
            },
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
            text || '（图片）',
            attachments.map((a) => ({ name: a.name, dataUrl: a.dataUrl }))
        );
        onDraftChange('');
        setAttachments([]);
        setShowPayload(false);
        try {
            await aiBridge.send({
                sessionKey,
                modelId: model?.id,
                databaseType,
                content,
            });
        } catch (e) {
            markSendFailed(
                sessionKey,
                (e instanceof Error ? e.message : String(e)).replace(
                    /^Error invoking remote method '[^']+': (Error: )?/,
                    ''
                )
            );
        }
    };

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
                    {`随消息发送：\n${contextText}\n\n表结构由助手按需读取，只读取结构，不读取任何数据。`}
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
            {error ? (
                <div className="text-[11px] text-destructive">{error}</div>
            ) : null}
            <Textarea
                value={draft}
                rows={3}
                className="resize-none text-sm"
                placeholder={
                    disabledReason ??
                    '描述你的需求，Enter 发送，Shift+Enter 换行；可以粘贴截图'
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
                    disabled={!model?.supportsImages || !!disabledReason}
                    title={
                        model?.supportsImages
                            ? '添加图片'
                            : '当前模型未开启图片输入'
                    }
                    onClick={() => fileInput.current?.click()}
                >
                    <ImagePlus className="size-3.5" />
                    图片
                </Button>
                <input
                    ref={fileInput}
                    type="file"
                    accept={IMAGE_TYPES.join(',')}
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
                            (!draft.trim() && attachments.length === 0)
                        }
                        onClick={send}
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
