import React, { useEffect } from 'react';
import {
    ResizableHandle,
    ResizablePanel,
    ResizablePanelGroup,
} from '@/components/resizable/resizable';
import { SidePanel } from './side-panel/side-panel';
import { Canvas } from './canvas/canvas';
import { useLayout } from '@/hooks/use-layout';
import type { Diagram } from '@/lib/domain/diagram';
import { cn } from '@/lib/utils';
import { SidebarProvider } from '@/components/sidebar/sidebar';
import { EditorSidebar } from './editor-sidebar/editor-sidebar';
import { TopNavbar } from './top-navbar/top-navbar';
import { useProject } from '@/lib/desktop/project/project-store';
import { isAiSupported } from '@/lib/ai/ai-settings-store';
import { AiSettingsDialog } from '@/dialogs/ai-settings-dialog/ai-settings-dialog';
import { DataDictionaryDialog } from '@/dialogs/data-dictionary-dialog/data-dictionary-dialog';
import { AiPanel } from './ai-panel/ai-panel';
import { AiToolHost } from './ai-panel/ai-tool-host';
import { SchemaMapUpkeep } from './ai-panel/schema-map-upkeep';
import { useAiPanelOpen } from './ai-panel/ai-panel-store';
import { WorkArea } from './work-area/work-area';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';

export interface EditorDesktopLayoutProps {
    initialDiagram?: Diagram;
}
export const EditorDesktopLayout: React.FC<EditorDesktopLayoutProps> = ({
    initialDiagram,
}) => {
    const { isSidePanelShowed } = useLayout();
    const project = useProject();
    const projectId = project?.project.id;
    const projectName = project?.project.name;
    const envs = JSON.stringify(
        Object.fromEntries(
            (project?.project.connections ?? []).map((c) => [c.id, c.env])
        )
    );
    useEffect(() => {
        const execLog = desktopBridge?.execLog;
        if (!execLog || !projectId) return;
        execLog.setProject({
            id: projectId,
            name: projectName ?? '',
            envs: JSON.parse(envs),
        });
        return () => execLog.setProject(null);
    }, [projectId, projectName, envs]);
    const aiPanelOpen = useAiPanelOpen();
    const aiAvailable = !!project && isAiSupported();
    const showAiPanel = aiAvailable && aiPanelOpen;
    const canvas = <Canvas initialTables={initialDiagram?.tables ?? []} />;

    return (
        <>
            <TopNavbar />
            <DataDictionaryDialog />
            {aiAvailable ? (
                <>
                    <AiToolHost sessionKey={project.project.id} />
                    <SchemaMapUpkeep projectId={project.project.id} />
                    <AiSettingsDialog />
                </>
            ) : null}
            <SidebarProvider
                defaultOpen={false}
                open={false}
                className="h-full min-h-0"
            >
                <EditorSidebar />
                <ResizablePanelGroup direction="horizontal">
                    <ResizablePanel
                        id="side-panel"
                        order={1}
                        defaultSize={25}
                        minSize={25}
                        maxSize={isSidePanelShowed ? 99 : 0}
                        className={cn('transition-[flex-grow] duration-200', {
                            'min-w-[350px]': isSidePanelShowed,
                        })}
                    >
                        <SidePanel />
                    </ResizablePanel>
                    <ResizableHandle
                        disabled={!isSidePanelShowed}
                        className={!isSidePanelShowed ? 'hidden' : ''}
                    />
                    <ResizablePanel id="canvas" order={2} defaultSize={75}>
                        {project && desktopBridge?.query ? (
                            <WorkArea
                                projectId={project.project.id}
                                diagram={canvas}
                            />
                        ) : (
                            canvas
                        )}
                    </ResizablePanel>
                    {showAiPanel ? (
                        <>
                            <ResizableHandle />
                            <ResizablePanel
                                id="ai-panel"
                                order={3}
                                defaultSize={26}
                                minSize={18}
                                maxSize={50}
                                className="min-w-[320px]"
                            >
                                <AiPanel />
                            </ResizablePanel>
                        </>
                    ) : null}
                </ResizablePanelGroup>
            </SidebarProvider>
        </>
    );
};

export default EditorDesktopLayout;
