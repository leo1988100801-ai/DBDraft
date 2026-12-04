import React, { Suspense, useEffect } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';
import { useDialog } from '@/hooks/use-dialog';
import { Toaster } from '@/components/toast/toaster';
import { useBreakpoint } from '@/hooks/use-breakpoint';
import { useLocalConfig } from '@/hooks/use-local-config';
import { FullScreenLoaderProvider } from '@/context/full-screen-spinner-context/full-screen-spinner-provider';
import { LayoutProvider } from '@/context/layout-context/layout-provider';
import { LocalConfigProvider } from '@/context/local-config-context/local-config-provider';
import { StorageProvider } from '@/context/storage-context/storage-provider';
import { ConfigProvider } from '@/context/config-context/config-provider';
import { RedoUndoStackProvider } from '@/context/history-context/redo-undo-stack-provider';
import { ChartDBProvider } from '@/context/chartdb-context/chartdb-provider';
import { HistoryProvider } from '@/context/history-context/history-provider';
import { ThemeProvider } from '@/context/theme-context/theme-provider';
import { ReactFlowProvider } from '@xyflow/react';
import { ExportImageProvider } from '@/context/export-image-context/export-image-provider';
import { DialogProvider } from '@/context/dialog-context/dialog-provider';
import { KeyboardShortcutsProvider } from '@/context/keyboard-shortcuts-context/keyboard-shortcuts-provider';
import { Spinner } from '@/components/spinner/spinner';
import { Helmet } from 'react-helmet-async';
import { AlertProvider } from '@/context/alert-context/alert-provider';
import { CanvasProvider } from '@/context/canvas-context/canvas-provider';
import { HIDE_CHARTDB_CLOUD } from '@/lib/env';
import { APP_NAME, APP_TITLE } from '@/lib/brand';
import { useDiagramLoader } from './use-diagram-loader';
import { DiffProvider } from '@/context/diff-context/diff-provider';
import { TopNavbarMock } from './top-navbar/top-navbar-mock';
import { DiagramFilterProvider } from '@/context/diagram-filter-context/diagram-filter-provider';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import {
    getSessionProjectPath,
    isProjectMode,
    useProject,
} from '@/lib/desktop/project/project-store';
import { ProjectSync } from './project/project-sync';

const OPEN_STAR_US_AFTER_SECONDS = 30;
const SHOW_STAR_US_AGAIN_AFTER_DAYS = 1;

export const EditorDesktopLayoutLazy = React.lazy(
    () => import('./editor-desktop-layout')
);

export const EditorMobileLayoutLazy = React.lazy(
    () => import('./editor-mobile-layout')
);

const EditorPageComponent: React.FC = () => {
    const { diagramName, currentDiagram, databaseType } = useChartDB();
    const { openStarUsDialog, openImportDatabaseDialog } = useDialog();
    const { isMd: isDesktop } = useBreakpoint('md');
    const { starUsDialogLastOpen, setStarUsDialogLastOpen, githubRepoOpened } =
        useLocalConfig();
    const { initialDiagram } = useDiagramLoader();
    const project = useProject();
    const [searchParams, setSearchParams] = useSearchParams();

    const wantsImport = searchParams.get('import') === '1';
    useEffect(() => {
        if (!wantsImport || !currentDiagram?.id) return;
        setSearchParams({}, { replace: true });
        openImportDatabaseDialog({
            databaseType,
            importMethods: ['query'],
            initialImportMethod: 'query',
        });
    }, [
        wantsImport,
        currentDiagram?.id,
        databaseType,
        openImportDatabaseDialog,
        setSearchParams,
    ]);

    useEffect(() => {
        if (HIDE_CHARTDB_CLOUD || project) {
            return;
        }

        if (!currentDiagram?.id || githubRepoOpened) {
            return;
        }

        if (
            new Date().getTime() - starUsDialogLastOpen >
            1000 * 60 * 60 * 24 * SHOW_STAR_US_AGAIN_AFTER_DAYS
        ) {
            const lastOpen = new Date().getTime();
            setStarUsDialogLastOpen(lastOpen);
            setTimeout(openStarUsDialog, OPEN_STAR_US_AFTER_SECONDS * 1000);
        }
    }, [
        currentDiagram?.id,
        githubRepoOpened,
        openStarUsDialog,
        setStarUsDialogLastOpen,
        starUsDialogLastOpen,
        project,
    ]);

    return (
        <>
            <Helmet>
                <title>
                    {project
                        ? `${diagramName || project.project.name}${project.status === 'saved' ? '' : ' *'} - ${APP_NAME}`
                        : diagramName
                          ? `${diagramName} - ${APP_NAME}`
                          : APP_TITLE}
                </title>
            </Helmet>
            {project ? <ProjectSync /> : null}
            <section
                className={`bg-background ${isDesktop ? 'h-screen w-screen' : 'h-dvh w-dvw'} flex select-none flex-col overflow-x-hidden`}
            >
                <Suspense
                    fallback={
                        <>
                            <TopNavbarMock />
                            <div className="flex flex-1 items-center justify-center">
                                <Spinner
                                    size={isDesktop ? 'large' : 'medium'}
                                />
                            </div>
                        </>
                    }
                >
                    {isDesktop ? (
                        <EditorDesktopLayoutLazy
                            initialDiagram={initialDiagram}
                        />
                    ) : (
                        <EditorMobileLayoutLazy
                            initialDiagram={initialDiagram}
                        />
                    )}
                </Suspense>
            </section>
            <Toaster />
        </>
    );
};

const EditorPageWithProviders: React.FC = () => (
    <LocalConfigProvider>
        <ThemeProvider>
            <FullScreenLoaderProvider>
                <LayoutProvider>
                    <StorageProvider>
                        <ConfigProvider>
                            <RedoUndoStackProvider>
                                <DiffProvider>
                                    <ChartDBProvider>
                                        <DiagramFilterProvider>
                                            <HistoryProvider>
                                                <ReactFlowProvider>
                                                    <CanvasProvider>
                                                        <ExportImageProvider>
                                                            <AlertProvider>
                                                                <DialogProvider>
                                                                    <KeyboardShortcutsProvider>
                                                                        <EditorPageComponent />
                                                                    </KeyboardShortcutsProvider>
                                                                </DialogProvider>
                                                            </AlertProvider>
                                                        </ExportImageProvider>
                                                    </CanvasProvider>
                                                </ReactFlowProvider>
                                            </HistoryProvider>
                                        </DiagramFilterProvider>
                                    </ChartDBProvider>
                                </DiffProvider>
                            </RedoUndoStackProvider>
                        </ConfigProvider>
                    </StorageProvider>
                </LayoutProvider>
            </FullScreenLoaderProvider>
        </ThemeProvider>
    </LocalConfigProvider>
);

/** In the desktop app the editor is only reachable for the open project. */
export const EditorPage: React.FC = () => {
    const project = useProject();
    const { diagramId } = useParams<{ diagramId: string }>();

    if (!isProjectMode()) return <EditorPageWithProviders />;
    if (!project) {
        const path = getSessionProjectPath();
        return (
            <Navigate
                replace
                to={path ? `/?open=${encodeURIComponent(path)}` : '/'}
            />
        );
    }
    if (project.project.diagram.id !== diagramId) {
        return (
            <Navigate replace to={`/diagrams/${project.project.diagram.id}`} />
        );
    }
    return <EditorPageWithProviders />;
};
