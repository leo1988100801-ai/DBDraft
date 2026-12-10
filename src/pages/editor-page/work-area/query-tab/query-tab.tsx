import React, {
    Suspense,
    useCallback,
    useEffect,
    useRef,
    useState,
} from 'react';
import { useMonaco } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { Editor } from '@/components/code-snippet/code-snippet';
import { DarkTheme } from '@/components/code-snippet/themes/dark';
import { LightTheme } from '@/components/code-snippet/themes/light';
import { Spinner } from '@/components/spinner/spinner';
import {
    ResizableHandle,
    ResizablePanel,
    ResizablePanelGroup,
} from '@/components/resizable/resizable';
import { useTheme } from '@/hooks/use-theme';
import { useChartDB } from '@/hooks/use-chartdb';
import { useToast } from '@/components/toast/use-toast';
import { useConnectionProfiles } from '@/lib/desktop/connection-profiles';
import {
    getTabsProjectId,
    openTab,
    resetTabSession,
    takeAutoRun,
    updateTab,
    type QueryTab,
} from '@/lib/desktop/query/query-tabs-store';
import {
    cancelRun,
    runQuery,
    useQueryRun,
    type RunScope,
} from '@/lib/desktop/query/query-run-store';
import { queryConnection } from '@/lib/desktop/query/query-connection';
import {
    statementAt,
    statementRanges,
} from '@/lib/desktop/query/sql-statements';
import { formatSql } from '@/lib/desktop/query/sql-format';
import {
    ensureSqlCompletion,
    setCompletionContext,
} from '@/lib/desktop/query/sql-completion';
import { QueryToolbar } from './query-toolbar';
import { ResultPanel } from '../result/result-panel';
import { HistoryPanel, type UseSqlMode } from './history-panel';
import {
    addFavorite,
    isFavoriteSql,
} from '@/lib/desktop/query/query-history-store';

const MARKER_OWNER = 'dbdraft-query';
const HISTORY_OPEN_KEY = 'dbdraft-query-history-open';

export interface QueryTabViewProps {
    tab: QueryTab;
}

export const QueryTabView: React.FC<QueryTabViewProps> = ({ tab }) => {
    const monaco = useMonaco();
    const { effectiveTheme } = useTheme();
    const { databaseType } = useChartDB();
    const { toast } = useToast();
    const profiles = useConnectionProfiles(databaseType);
    const run = useQueryRun(tab.id);
    const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
    const monacoRef = useRef<typeof Monaco | null>(null);
    // 编辑器挂载后才有模型；补全按模型的 uri 找连接。
    const [uri, setUri] = useState<string>();
    const path = `query-tab/${tab.id}.sql`;

    const profile = profiles.find((p) => p.id === tab.connectionId);

    // 只有一个连接时直接选上。
    useEffect(() => {
        if (!tab.connectionId && profiles.length === 1) {
            updateTab(tab.id, { connectionId: profiles[0].id });
        }
    }, [tab.id, tab.connectionId, profiles]);

    useEffect(() => {
        monaco?.editor?.defineTheme?.(
            effectiveTheme,
            effectiveTheme === 'dark' ? DarkTheme : LightTheme
        );
        monaco?.editor?.setTheme?.(effectiveTheme);
    }, [monaco, effectiveTheme]);

    useEffect(() => {
        if (!uri) return;
        setCompletionContext(
            uri,
            profile
                ? { databaseType, profile, database: tab.database }
                : undefined
        );
        return () => setCompletionContext(uri, undefined);
    }, [uri, databaseType, profile, tab.database]);

    const execute = useCallback(
        (scope: 'auto' | 'all') => {
            const editor = editorRef.current;
            const model = editor?.getModel();
            if (!editor || !model || !profile) return;
            const text = model.getValue();
            let sql: string;
            let offset: number;
            let kind: RunScope;
            const selection = editor.getSelection();
            if (scope === 'all') {
                sql = text;
                offset = 0;
                kind = 'all';
            } else if (selection && !selection.isEmpty()) {
                sql = model.getValueInRange(selection);
                offset = model.getOffsetAt(selection.getStartPosition());
                kind = 'selection';
            } else {
                const position = editor.getPosition();
                const range = statementAt(
                    text,
                    statementRanges(text, databaseType),
                    position ? model.getOffsetAt(position) : 0
                );
                if (!range) return;
                sql = range.text;
                offset = range.start;
                kind = 'statement';
            }
            if (!sql.trim()) return;
            monacoRef.current?.editor.setModelMarkers(model, MARKER_OWNER, []);
            runQuery({
                tabId: tab.id,
                databaseType,
                connection: queryConnection(
                    databaseType,
                    profile,
                    tab.database
                ),
                sql,
                scope: kind,
                offset,
                history: {
                    connectionId: profile.id,
                    connectionName: profile.name,
                    ...(tab.database ? { database: tab.database } : {}),
                },
            });
        },
        [databaseType, profile, tab.id, tab.database]
    );

    const format = useCallback(() => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return;
        const selection = editor.getSelection();
        const range =
            selection && !selection.isEmpty()
                ? selection
                : model.getFullModelRange();
        try {
            const formatted = formatSql(
                model.getValueInRange(range),
                databaseType
            );
            editor.pushUndoStop();
            editor.executeEdits('format', [{ range, text: formatted }]);
            editor.pushUndoStop();
        } catch (error) {
            toast({
                title: '格式化失败',
                description:
                    error instanceof Error ? error.message : String(error),
                variant: 'destructive',
            });
        }
    }, [databaseType, toast]);

    // 快捷键在编辑器挂载时注册一次，通过引用拿到最新的处理函数。
    const handlers = useRef({ execute, format });
    handlers.current = { execute, format };

    // 打开就要执行的标签（如“查询前 1000 行”），等编辑器和连接都就绪后执行一次。
    const pendingAutoRun = useRef(false);
    useEffect(() => {
        if (takeAutoRun(tab.id)) pendingAutoRun.current = true;
    }, [tab.id]);
    useEffect(() => {
        if (pendingAutoRun.current && profile && uri) {
            pendingAutoRun.current = false;
            execute('all');
        }
    }, [profile, uri, execute]);

    // 执行完把出错的位置标在编辑器里。
    useEffect(() => {
        const model = editorRef.current?.getModel();
        const api = monacoRef.current;
        if (!model || !api || run?.status !== 'done' || !run.result) return;
        const ranges = statementRanges(run.sql, databaseType);
        const markers = run.result.results
            .filter((r) => r.error && !r.cancelled)
            .map((r) => {
                const statementStart =
                    run.offset + (ranges[r.index]?.start ?? 0);
                const start = Math.min(
                    statementStart + (r.errorOffset ?? 0),
                    model.getValueLength()
                );
                const from = model.getPositionAt(start);
                const word = model.getWordAtPosition(from);
                const end =
                    r.errorOffset === undefined
                        ? model.getPositionAt(
                              statementStart +
                                  (ranges[r.index]?.text.length ?? 1)
                          )
                        : word
                          ? { ...from, column: word.endColumn }
                          : { ...from, column: from.column + 1 };
                return {
                    severity: api.MarkerSeverity.Error,
                    message: r.error!,
                    startLineNumber: from.lineNumber,
                    startColumn: from.column,
                    endLineNumber: end.lineNumber,
                    endColumn: end.column,
                };
            });
        api.editor.setModelMarkers(model, MARKER_OWNER, markers);
    }, [run, databaseType]);

    const projectId = getTabsProjectId();
    const [historyOpen, setHistoryOpen] = useState(
        () => localStorage.getItem(HISTORY_OPEN_KEY) === '1'
    );
    const toggleHistory = (open: boolean) => {
        setHistoryOpen(open);
        localStorage.setItem(HISTORY_OPEN_KEY, open ? '1' : '0');
    };

    const selectedOrAll = () => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return '';
        const selection = editor.getSelection();
        return selection && !selection.isEmpty()
            ? model.getValueInRange(selection)
            : model.getValue();
    };

    const favorite = () => {
        if (!projectId) return;
        const sql = selectedOrAll();
        const existed = isFavoriteSql(projectId, sql);
        const entry = addFavorite(projectId, {
            sql,
            connectionId: profile?.id,
        });
        toast(
            !entry
                ? { title: '编辑器里没有 SQL', variant: 'destructive' }
                : existed
                  ? { title: `已经收藏过：${entry.name}` }
                  : { title: `已收藏：${entry.name}` }
        );
    };

    const applySql = (sql: string, mode: UseSqlMode, connectionId?: string) => {
        if (mode === 'newTab') {
            openTab({
                connectionId: profiles.some((p) => p.id === connectionId)
                    ? connectionId
                    : tab.connectionId,
                sql: sql.endsWith('\n') ? sql : `${sql}\n`,
            });
            return;
        }
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return;
        const selection = editor.getSelection();
        const range =
            mode === 'replace' || !selection
                ? model.getFullModelRange()
                : selection;
        let text = sql;
        if (mode === 'insert' && selection?.isEmpty()) {
            const line = model.getLineContent(selection.startLineNumber);
            const col = selection.startColumn - 1;
            if (line.slice(0, col).trim()) text = `\n${text}`;
            if (line.slice(col).trim()) text = `${text}\n`;
        }
        editor.pushUndoStop();
        editor.executeEdits('history', [{ range, text }]);
        editor.pushUndoStop();
        editor.focus();
    };

    const selectConnection = (id: string) => {
        if (id === tab.connectionId) return;
        resetTabSession(tab.id);
        updateTab(tab.id, { connectionId: id, database: undefined });
    };

    return (
        <div className="flex h-full min-h-0 flex-col">
            <QueryToolbar
                profiles={profiles}
                profile={profile}
                database={tab.database}
                run={run}
                onSelectConnection={selectConnection}
                onExecute={() => execute('auto')}
                onExecuteAll={() => execute('all')}
                onCancel={() => cancelRun(tab.id)}
                onFormat={format}
                onFavorite={favorite}
                historyOpen={historyOpen}
                onToggleHistory={() => toggleHistory(!historyOpen)}
            />
            <div className="flex min-h-0 flex-1">
                <div className="flex min-w-0 flex-1 flex-col">
                    <ResizablePanelGroup
                        direction="vertical"
                        className="min-h-0"
                    >
                        <ResizablePanel defaultSize={55} minSize={15}>
                            <Suspense fallback={<Spinner />}>
                                {/* 每个标签一个模型（按 path 区分），切换标签时撤销记录也保留。 */}
                                <Editor
                                    path={path}
                                    defaultLanguage="sql"
                                    defaultValue={tab.sql}
                                    theme={effectiveTheme}
                                    loading={<Spinner />}
                                    onChange={(value) => {
                                        updateTab(tab.id, { sql: value ?? '' });
                                        const model =
                                            editorRef.current?.getModel();
                                        if (model) {
                                            monacoRef.current?.editor.setModelMarkers(
                                                model,
                                                MARKER_OWNER,
                                                []
                                            );
                                        }
                                    }}
                                    onMount={(editor, api) => {
                                        editorRef.current = editor;
                                        monacoRef.current = api;
                                        ensureSqlCompletion(api);
                                        const { KeyMod, KeyCode } = api;
                                        // addCommand 是全局的，多个编辑器时只有最后一个生效；addAction 只作用于有焦点的编辑器。
                                        editor.addAction({
                                            id: 'dbdraft.query.execute',
                                            label: '执行',
                                            keybindings: [
                                                KeyMod.CtrlCmd | KeyCode.Enter,
                                            ],
                                            run: () =>
                                                handlers.current.execute(
                                                    'auto'
                                                ),
                                        });
                                        editor.addAction({
                                            id: 'dbdraft.query.executeAll',
                                            label: '执行全部',
                                            keybindings: [
                                                KeyMod.CtrlCmd |
                                                    KeyMod.Shift |
                                                    KeyCode.Enter,
                                            ],
                                            run: () =>
                                                handlers.current.execute('all'),
                                        });
                                        editor.addAction({
                                            id: 'dbdraft.query.format',
                                            label: '格式化',
                                            keybindings: [
                                                KeyMod.Shift |
                                                    KeyMod.Alt |
                                                    KeyCode.KeyF,
                                            ],
                                            run: () =>
                                                handlers.current.format(),
                                        });
                                        setUri(
                                            editor.getModel()?.uri.toString()
                                        );
                                    }}
                                    options={{
                                        editContext: false,
                                        automaticLayout: true,
                                        minimap: { enabled: false },
                                        fontSize: 13,
                                        scrollBeyondLastLine: false,
                                        renderLineHighlight: 'line',
                                        tabSize: 4,
                                        fixedOverflowWidgets: true,
                                        quickSuggestions: {
                                            other: true,
                                            comments: false,
                                            strings: false,
                                        },
                                        suggestOnTriggerCharacters: true,
                                        wordBasedSuggestions: 'off',
                                    }}
                                />
                            </Suspense>
                        </ResizablePanel>
                        <ResizableHandle />
                        <ResizablePanel defaultSize={45} minSize={10}>
                            <ResultPanel tabId={tab.id} run={run} />
                        </ResizablePanel>
                    </ResizablePanelGroup>
                </div>
                {historyOpen && projectId ? (
                    <HistoryPanel
                        projectId={projectId}
                        onUse={applySql}
                        onClose={() => toggleHistory(false)}
                    />
                ) : null}
            </div>
        </div>
    );
};
