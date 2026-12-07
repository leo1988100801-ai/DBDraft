import React, { useState } from 'react';
import { History, Trash2 } from 'lucide-react';
import { Button } from '@/components/button/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import { useSavedChats } from '@/lib/ai/chat-history';
import { cn } from '@/lib/utils';

const formatTime = (ts: number) => {
    const date = new Date(ts);
    const time = date.toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
    });
    if (date.toDateString() === new Date().toDateString()) return time;
    return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
};

export const AiChatHistoryMenu: React.FC<{
    sessionKey: string;
    currentChatId?: string;
    disabled: boolean;
    onOpen: (chatId: string) => void;
    onDelete: (chatId: string) => void;
}> = ({ sessionKey, currentChatId, disabled, onOpen, onDelete }) => {
    const [open, setOpen] = useState(false);
    const [confirmId, setConfirmId] = useState<string>();
    const chats = useSavedChats(sessionKey, open);

    return (
        <DropdownMenu
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setConfirmId(undefined);
            }}
        >
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    title="历史对话"
                    disabled={disabled}
                >
                    <History className="size-4" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    历史对话（只保存在本机，不写进项目文件）
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <div className="max-h-80 overflow-y-auto">
                    {chats.length === 0 ? (
                        <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                            还没有保存的对话
                        </div>
                    ) : null}
                    {chats.map((chat) => {
                        const current = chat.id === currentChatId;
                        const confirming = confirmId === chat.id;
                        return (
                            <DropdownMenuItem
                                key={chat.id}
                                className={cn(
                                    'group flex items-start gap-2',
                                    current && 'bg-accent/60'
                                )}
                                onSelect={(event) => {
                                    if (confirming) {
                                        event.preventDefault();
                                        return;
                                    }
                                    if (!current) onOpen(chat.id);
                                }}
                            >
                                <div className="min-w-0 flex-1">
                                    <div className="truncate text-sm">
                                        {chat.title}
                                    </div>
                                    <div className="text-[11px] text-muted-foreground">
                                        {formatTime(chat.updatedAt)} ·{' '}
                                        {chat.messages} 条消息
                                        {current ? ' · 当前' : ''}
                                    </div>
                                </div>
                                {confirming ? (
                                    <button
                                        type="button"
                                        className="shrink-0 rounded px-1.5 py-0.5 text-xs text-destructive hover:bg-destructive/10"
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            setConfirmId(undefined);
                                            onDelete(chat.id);
                                        }}
                                    >
                                        确认删除
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        title="删除这段对话"
                                        className="shrink-0 rounded p-1 text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-100"
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            event.preventDefault();
                                            setConfirmId(chat.id);
                                        }}
                                    >
                                        <Trash2 className="size-3.5" />
                                    </button>
                                )}
                            </DropdownMenuItem>
                        );
                    })}
                </div>
            </DropdownMenuContent>
        </DropdownMenu>
    );
};
