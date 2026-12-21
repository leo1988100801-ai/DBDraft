import React, { useEffect, useMemo, useState } from 'react';
import {
    CircleAlert,
    CircleCheck,
    Pencil,
    ScrollText,
    Search,
    SquarePlus,
    Star,
    TextCursorInput,
    Trash2,
    X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Input } from '@/components/input/input';
import { Button } from '@/components/button/button';
import {
    addFavorite,
    clearHistory,
    getFavorites,
    getMergedHistory,
    loadCliHistory,
    removeFavorite,
    removeHistory,
    renameFavorite,
    sqlKey,
    useHistoryVersion,
} from '@/lib/desktop/query/query-history-store';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import { ExecLogDialog } from '../exec-log-dialog';

export type UseSqlMode = 'replace' | 'insert' | 'newTab';

export interface HistoryPanelProps {
    projectId: string;
    onUse: (sql: string, mode: UseSqlMode, connectionId?: string) => void;
    onClose: () => void;
}

const timeText = (at: number) => {
    const d = new Date(at);
    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    return d.toDateString() === today.toDateString()
        ? time
        : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
};

const preview = (sql: string) => {
    const text = sql.replace(/\s+/g, ' ').trim();
    return text.length > 160 ? `${text.slice(0, 160)}…` : text;
};

const IconButton: React.FC<{
    label: string;
    onClick: () => void;
    children: React.ReactNode;
    className?: string;
}> = ({ label, onClick, children, className }) => (
    <button
        type="button"
        aria-label={label}
        title={label}
        className={cn(
            'rounded-sm p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground [&>svg]:size-3.5',
            className
        )}
        onClick={(e) => {
            e.stopPropagation();
            onClick();
        }}
    >
        {children}
    </button>
);

export const HistoryPanel: React.FC<HistoryPanelProps> = ({
    projectId,
    onUse,
    onClose,
}) => {
    useHistoryVersion();
    const [view, setView] = useState<'history' | 'favorites'>('history');
    const [keyword, setKeyword] = useState('');
    const [renaming, setRenaming] = useState<string>();
    const [draft, setDraft] = useState('');
    const [logOpen, setLogOpen] = useState(false);
    useEffect(() => {
        loadCliHistory(projectId);
        const reload = () => loadCliHistory(projectId);
        window.addEventListener('focus', reload);
        return () => window.removeEventListener('focus', reload);
    }, [projectId]);
    const history = getMergedHistory(projectId);
    const favorites = getFavorites(projectId);
    const favoriteKeys = useMemo(
        () => new Set(favorites.map((f) => sqlKey(f.sql))),
        [favorites]
    );
    const isFavorite = (sql: string) => favoriteKeys.has(sqlKey(sql));
    const needle = keyword.trim().toLowerCase();
    const match = (...texts: (string | undefined)[]) =>
        !needle || texts.some((t) => t?.toLowerCase().includes(needle));

    const actions = (sql: string, connectionId?: string) => (
        <>
            <IconButton
                label="插入到光标处"
                onClick={() => onUse(sql, 'insert', connectionId)}
            >
                <TextCursorInput />
            </IconButton>
            <IconButton
                label="在新标签中打开"
                onClick={() => onUse(sql, 'newTab', connectionId)}
            >
                <SquarePlus />
            </IconButton>
        </>
    );

    return (
        <div
            data-testid="history-panel"
            className="flex h-full w-80 shrink-0 flex-col border-l bg-background text-xs"
        >
            <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
                {(
                    [
                        ['history', `历史 ${history.length}`],
                        ['favorites', `收藏 ${favorites.length}`],
                    ] as const
                ).map(([id, label]) => (
                    <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={view === id}
                        className={cn(
                            'rounded-sm px-2 py-1',
                            view === id
                                ? 'bg-accent font-medium'
                                : 'text-muted-foreground hover:bg-accent/60'
                        )}
                        onClick={() => setView(id)}
                    >
                        {label}
                    </button>
                ))}
                <div className="ml-auto flex items-center gap-1">
                    {desktopBridge?.execLog ? (
                        <IconButton
                            label="执行日志（含 AI、命令行、MCP 的执行和提交、回滚）"
                            onClick={() => setLogOpen(true)}
                            className="p-1"
                        >
                            <ScrollText />
                        </IconButton>
                    ) : null}
                    {view === 'history' && history.length ? (
                        <Button
                            variant="ghost"
                            className="h-6 px-2 text-xs"
                            onClick={() => {
                                if (
                                    window.confirm(
                                        '清空这个项目的执行历史（含命令行执行的记录）？收藏不受影响。'
                                    )
                                ) {
                                    clearHistory(projectId);
                                }
                            }}
                        >
                            清空
                        </Button>
                    ) : null}
                    <IconButton label="关闭" onClick={onClose}>
                        <X />
                    </IconButton>
                </div>
            </div>
            <ExecLogDialog
                open={logOpen}
                onOpenChange={setLogOpen}
                projectId={projectId}
            />
            <div className="relative shrink-0 border-b p-2">
                <Search className="absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder={view === 'history' ? '搜索历史' : '搜索收藏'}
                    className="h-7 pl-7 text-xs"
                />
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
                {view === 'history'
                    ? history
                          .filter((e) => match(e.sql, e.connectionName))
                          .map((e) => (
                              <div
                                  key={e.id}
                                  data-history={e.id}
                                  role="button"
                                  tabIndex={0}
                                  title="点击替换编辑器里的内容"
                                  className="group cursor-pointer border-b px-2 py-1.5 hover:bg-accent/50"
                                  onClick={() =>
                                      onUse(e.sql, 'replace', e.connectionId)
                                  }
                              >
                                  <div className="flex items-center gap-1 text-muted-foreground">
                                      {e.ok ? (
                                          <CircleCheck className="size-3 shrink-0 text-emerald-600" />
                                      ) : (
                                          <CircleAlert className="size-3 shrink-0 text-red-600" />
                                      )}
                                      <span>{timeText(e.at)}</span>
                                      {e.source === 'cli' ? (
                                          <span
                                              data-testid="history-cli-badge"
                                              title="由命令行（dbdraft query）执行"
                                              className="shrink-0 rounded-sm bg-sky-100 px-1 text-sky-700 dark:bg-sky-950 dark:text-sky-300"
                                          >
                                              命令行
                                          </span>
                                      ) : null}
                                      <span className="truncate">
                                          {e.connectionName}
                                          {e.database ? ` / ${e.database}` : ''}
                                      </span>
                                      <span className="ml-auto shrink-0">
                                          {e.rows !== undefined
                                              ? `${e.rows} 行 · `
                                              : ''}
                                          {(e.ms / 1000).toFixed(2)} 秒
                                      </span>
                                  </div>
                                  <div className="mt-0.5 break-all font-mono">
                                      {preview(e.sql)}
                                  </div>
                                  {e.file ? (
                                      <div className="mt-0.5 truncate text-muted-foreground">
                                          导出到 {e.file}
                                      </div>
                                  ) : null}
                                  {e.error ? (
                                      <div className="mt-0.5 truncate text-red-600">
                                          {e.error}
                                      </div>
                                  ) : null}
                                  <div className="mt-0.5 flex gap-1 opacity-0 group-hover:opacity-100">
                                      <IconButton
                                          label={
                                              isFavorite(e.sql)
                                                  ? '已收藏'
                                                  : '收藏'
                                          }
                                          onClick={() =>
                                              addFavorite(projectId, {
                                                  sql: e.sql,
                                                  connectionId: e.connectionId,
                                              })
                                          }
                                      >
                                          <Star
                                              className={cn(
                                                  isFavorite(e.sql) &&
                                                      'fill-amber-400 text-amber-500'
                                              )}
                                          />
                                      </IconButton>
                                      {actions(e.sql, e.connectionId)}
                                      <IconButton
                                          label="删除这条历史"
                                          className="ml-auto"
                                          onClick={() =>
                                              removeHistory(projectId, e.id)
                                          }
                                      >
                                          <Trash2 />
                                      </IconButton>
                                  </div>
                              </div>
                          ))
                    : favorites
                          .filter((f) => match(f.name, f.sql))
                          .map((f) => (
                              <div
                                  key={f.id}
                                  data-favorite={f.id}
                                  role="button"
                                  tabIndex={0}
                                  title="点击替换编辑器里的内容"
                                  className="group cursor-pointer border-b px-2 py-1.5 hover:bg-accent/50"
                                  onClick={() =>
                                      renaming !== f.id &&
                                      onUse(f.sql, 'replace', f.connectionId)
                                  }
                              >
                                  {renaming === f.id ? (
                                      <input
                                          autoFocus
                                          value={draft}
                                          maxLength={80}
                                          aria-label="收藏名称"
                                          className="w-full rounded-sm border bg-background px-1 outline-none focus:ring-1 focus:ring-ring"
                                          onClick={(e) => e.stopPropagation()}
                                          onChange={(e) =>
                                              setDraft(e.target.value)
                                          }
                                          onBlur={() => {
                                              renameFavorite(
                                                  projectId,
                                                  f.id,
                                                  draft
                                              );
                                              setRenaming(undefined);
                                          }}
                                          onKeyDown={(e) => {
                                              if (e.key === 'Enter') {
                                                  e.currentTarget.blur();
                                              }
                                              if (e.key === 'Escape') {
                                                  setRenaming(undefined);
                                              }
                                          }}
                                      />
                                  ) : (
                                      <div className="flex items-center gap-1 font-medium">
                                          <Star className="size-3 shrink-0 fill-amber-400 text-amber-500" />
                                          <span className="truncate">
                                              {f.name}
                                          </span>
                                      </div>
                                  )}
                                  <div className="mt-0.5 break-all font-mono text-muted-foreground">
                                      {preview(f.sql)}
                                  </div>
                                  <div className="mt-0.5 flex gap-1 opacity-0 group-hover:opacity-100">
                                      <IconButton
                                          label="改名"
                                          onClick={() => {
                                              setDraft(f.name);
                                              setRenaming(f.id);
                                          }}
                                      >
                                          <Pencil />
                                      </IconButton>
                                      {actions(f.sql, f.connectionId)}
                                      <IconButton
                                          label="取消收藏"
                                          className="ml-auto"
                                          onClick={() =>
                                              removeFavorite(projectId, f.id)
                                          }
                                      >
                                          <Trash2 />
                                      </IconButton>
                                  </div>
                              </div>
                          ))}
                {(view === 'history' ? history : favorites).length === 0 ? (
                    <div className="p-3 text-muted-foreground">
                        {view === 'history'
                            ? '还没有执行过查询。'
                            : '还没有收藏。可以在历史里点星标，或用工具栏的“收藏”保存编辑器里的 SQL。'}
                    </div>
                ) : null}
            </div>
        </div>
    );
};
