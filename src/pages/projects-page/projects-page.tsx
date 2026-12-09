import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { Database, FilePlus2, FolderOpen, FolderSearch, X } from 'lucide-react';
import LogoLight from '@/assets/logo-light.png';
import LogoDark from '@/assets/logo-dark.png';
import {
    APP_NAME,
    APP_TITLE,
    LEGACY_PROJECT_EXT,
    PROJECT_EXT,
} from '@/lib/brand';
import { AboutButton } from '@/dialogs/about-dialog/about-dialog';
import { AppearanceButton } from '@/dialogs/appearance-dialog/appearance-dialog';
import { Button } from '@/components/button/button';
import { Spinner } from '@/components/spinner/spinner';
import { LocalConfigProvider } from '@/context/local-config-context/local-config-provider';
import { ThemeProvider } from '@/context/theme-context/theme-provider';
import { StorageProvider } from '@/context/storage-context/storage-provider';
import { useTheme } from '@/hooks/use-theme';
import { getDatabaseLogo } from '@/lib/databases';
import { databaseTypeLabel } from './labels';
import {
    desktopBridge,
    type RecentProject,
} from '@/lib/desktop/desktop-bridge';
import { projectNameFromPath } from '@/lib/desktop/project/project-file';
import {
    closeCurrentProject,
    getProjectState,
} from '@/lib/desktop/project/project-store';
import { cn } from '@/lib/utils';
import {
    NewProjectDialog,
    type NewProjectValues,
    type ProjectSource,
} from './new-project-dialog';
import { isAiSupported } from '@/lib/ai/ai-settings-store';
import { AiSettingsDialog } from '@/dialogs/ai-settings-dialog/ai-settings-dialog';
import { useProjectActions } from './use-project-actions';

const formatTime = (iso?: string) => {
    if (!iso) return '';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

const ProjectsPageComponent: React.FC = () => {
    const { effectiveTheme } = useTheme();
    const [searchParams, setSearchParams] = useSearchParams();
    const { openProject, createProject } = useProjectActions();
    const [recent, setRecent] = useState<RecentProject[]>([]);
    const [busy, setBusy] = useState<string>();
    const [error, setError] = useState<string>();
    const [newOpen, setNewOpen] = useState(false);
    const [newSource, setNewSource] = useState<ProjectSource>('blank');
    const openNew = (source: ProjectSource) => {
        setNewSource(source);
        setNewOpen(true);
    };
    const bridge = desktopBridge?.projects;

    const refreshRecent = useCallback(async () => {
        setRecent((await bridge?.recent()) ?? []);
    }, [bridge]);

    const open = useCallback(
        async (path: string) => {
            setError(undefined);
            setBusy(`正在打开 ${projectNameFromPath(path)}...`);
            try {
                await openProject(path);
            } catch (e) {
                setError(
                    `无法打开项目 ${path}：${e instanceof Error ? e.message : String(e)}`
                );
                setBusy(undefined);
                refreshRecent();
            }
        },
        [openProject, refreshRecent]
    );

    const browse = useCallback(async () => {
        const path = await bridge?.chooseOpen();
        if (path) await open(path);
    }, [bridge, open]);

    const create = useCallback(
        async (values: NewProjectValues) => {
            setError(undefined);
            await createProject(values);
        },
        [createProject]
    );

    // Coming back from the editor: make sure the last edits hit the disk.
    useEffect(() => {
        if (getProjectState()) closeCurrentProject().then(refreshRecent);
        else refreshRecent();
    }, [refreshRecent]);

    const handledParams = useRef(false);
    useEffect(() => {
        if (handledParams.current) return;
        handledParams.current = true;
        const openPath = searchParams.get('open');
        const action = searchParams.get('action');
        if (openPath || action) setSearchParams({}, { replace: true });
        if (openPath) {
            open(openPath);
        } else if (action === 'new') {
            setNewOpen(true);
        } else if (action === 'open') {
            browse();
        } else {
            bridge?.takePendingOpen().then((path) => {
                if (path) open(path);
            });
        }
    }, [searchParams, setSearchParams, open, browse, bridge]);

    useEffect(
        () => bridge?.onOpenRequest((path) => open(path)),
        [bridge, open]
    );

    const removeRecent = async (path: string) => {
        await bridge?.removeRecent(path);
        refreshRecent();
    };

    if (!bridge) {
        return (
            <div className="flex h-screen items-center justify-center text-muted-foreground">
                项目管理仅在桌面版中可用。
            </div>
        );
    }

    return (
        <section className="flex h-screen w-screen select-none flex-col bg-canvas">
            <Helmet>
                <title>{`${APP_NAME} - 项目`}</title>
            </Helmet>
            <header className="flex h-12 items-center gap-3 border-b px-4">
                <img
                    src={effectiveTheme === 'light' ? LogoLight : LogoDark}
                    alt={APP_TITLE}
                    className="h-6"
                />
                <span className="text-sm text-muted-foreground">项目管理</span>
                <div className="flex-1" />
                <AppearanceButton />
                <AboutButton />
            </header>

            <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 overflow-hidden px-6 py-8">
                <div className="grid grid-cols-3 gap-4">
                    <button
                        type="button"
                        data-action="new-project"
                        onClick={() => openNew('blank')}
                        className="flex items-center gap-4 rounded-lg border bg-background p-5 text-left transition-colors hover:border-primary hover:bg-brand-soft"
                    >
                        <FilePlus2 className="size-8 shrink-0 text-primary" />
                        <div>
                            <div className="font-medium">新建项目</div>
                            <div className="text-sm text-muted-foreground">
                                选择数据库类型和保存目录，生成 .{PROJECT_EXT}{' '}
                                项目文件
                            </div>
                        </div>
                    </button>
                    <button
                        type="button"
                        data-action="new-from-connection"
                        onClick={() => openNew('database')}
                        className="flex items-center gap-4 rounded-lg border bg-background p-5 text-left transition-colors hover:border-primary hover:bg-brand-soft"
                    >
                        <Database className="size-8 shrink-0 text-primary" />
                        <div>
                            <div className="font-medium">从连接新建项目</div>
                            <div className="text-sm text-muted-foreground">
                                选择或填写数据库连接，读取库的表结构生成项目
                            </div>
                        </div>
                    </button>
                    <button
                        type="button"
                        data-action="open-project"
                        onClick={browse}
                        className="flex items-center gap-4 rounded-lg border bg-background p-5 text-left transition-colors hover:border-primary hover:bg-brand-soft"
                    >
                        <FolderOpen className="size-8 shrink-0 text-primary" />
                        <div>
                            <div className="font-medium">打开项目</div>
                            <div className="text-sm text-muted-foreground">
                                打开本机或别人拷贝过来的 .{PROJECT_EXT}{' '}
                                文件（也能打开旧版的 .{LEGACY_PROJECT_EXT}{' '}
                                文件）
                            </div>
                        </div>
                    </button>
                </div>

                {error ? (
                    <div
                        role="alert"
                        className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                    >
                        {error}
                    </div>
                ) : null}

                <div className="flex min-h-0 flex-1 flex-col gap-2">
                    <h2 className="text-sm font-medium text-muted-foreground">
                        最近打开
                    </h2>
                    <div
                        className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-lg border bg-background"
                        data-testid="recent-projects"
                    >
                        {recent.length === 0 ? (
                            <div className="flex flex-1 items-center justify-center p-10 text-sm text-muted-foreground">
                                还没有项目，点击上方“新建项目”开始。
                            </div>
                        ) : (
                            recent.map((item) => (
                                <div
                                    key={item.path}
                                    data-recent-path={item.path}
                                    className={cn(
                                        'group flex items-center gap-3 border-b px-4 py-3 last:border-b-0',
                                        item.exists
                                            ? 'cursor-pointer hover:bg-accent'
                                            : 'opacity-60'
                                    )}
                                    onClick={() =>
                                        item.exists && open(item.path)
                                    }
                                >
                                    <div className="flex size-9 shrink-0 items-center justify-center">
                                        {item.databaseType ? (
                                            <img
                                                src={getDatabaseLogo(
                                                    item.databaseType,
                                                    effectiveTheme
                                                )}
                                                alt=""
                                                className="max-h-7 max-w-9 object-contain"
                                            />
                                        ) : null}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2">
                                            <span className="truncate font-medium">
                                                {item.name ||
                                                    projectNameFromPath(
                                                        item.path
                                                    )}
                                            </span>
                                            {item.databaseType ? (
                                                <span className="text-xs text-muted-foreground">
                                                    {databaseTypeLabel(
                                                        item.databaseType
                                                    )}
                                                    {item.tableCount !==
                                                    undefined
                                                        ? ` · ${item.tableCount} 张表`
                                                        : ''}
                                                </span>
                                            ) : null}
                                            {!item.exists ? (
                                                <span className="text-xs text-destructive">
                                                    文件已移动或删除
                                                </span>
                                            ) : null}
                                        </div>
                                        <div
                                            className="truncate text-xs text-muted-foreground"
                                            title={item.path}
                                        >
                                            {item.path}
                                        </div>
                                    </div>
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                        {formatTime(item.openedAt)}
                                    </span>
                                    <div className="flex shrink-0 gap-1 opacity-0 group-hover:opacity-100">
                                        {item.exists ? (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="size-7"
                                                title="在文件夹中显示"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    bridge.reveal(item.path);
                                                }}
                                            >
                                                <FolderSearch className="size-4" />
                                            </Button>
                                        ) : null}
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="size-7"
                                            title="从列表移除（不删除文件）"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                removeRecent(item.path);
                                            }}
                                        >
                                            <X className="size-4" />
                                        </Button>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            </main>

            <NewProjectDialog
                open={newOpen}
                initialSource={newSource}
                onOpenChange={setNewOpen}
                onCreate={create}
            />
            {isAiSupported() ? <AiSettingsDialog /> : null}

            {busy ? (
                <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-background/80">
                    <Spinner size="large" />
                    <span className="text-sm text-muted-foreground">
                        {busy}
                    </span>
                </div>
            ) : null}
        </section>
    );
};

export const ProjectsPage: React.FC = () => (
    <LocalConfigProvider>
        <ThemeProvider>
            <StorageProvider>
                <ProjectsPageComponent />
            </StorageProvider>
        </ThemeProvider>
    </LocalConfigProvider>
);
