import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useChartDB } from '@/hooks/use-chartdb';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import {
    flushProject,
    markProjectDirty,
    registerProjectSnapshotSource,
} from '@/lib/desktop/project/project-store';
import {
    getGroupUiState,
    subscribeGroupUi,
} from '../side-panel/tables-section/table-groups/use-table-groups';
import { getErViews, subscribeErViews } from '../er-views/er-view-store';

const uiSnapshot = (diagramId: string) => ({
    tableGroups: getGroupUiState(diagramId),
    erViews: getErViews(diagramId),
});

/**
 * Keeps the open project file in sync with the editor: autosaves shortly
 * after every change and flushes when leaving the editor or closing the app.
 */
export const ProjectSync: React.FC = () => {
    const { currentDiagram } = useChartDB();
    const navigate = useNavigate();
    const diagramRef = useRef(currentDiagram);
    diagramRef.current = currentDiagram;
    const diagramId = currentDiagram.id;

    useEffect(() => {
        if (!diagramId) return;
        const unregister = registerProjectSnapshotSource(() => ({
            diagram: diagramRef.current,
            ui: uiSnapshot(diagramRef.current.id),
        }));
        desktopBridge?.projects?.setFlushHandler(flushProject);
        return () => {
            unregister();
            desktopBridge?.projects?.setFlushHandler(null);
            flushProject();
        };
    }, [diagramId]);

    const loadedRef = useRef<string>();
    useEffect(() => {
        if (!currentDiagram.id) return;
        // The first render of a freshly loaded diagram is not an edit.
        if (loadedRef.current !== currentDiagram.id) {
            loadedRef.current = currentDiagram.id;
            return;
        }
        markProjectDirty();
    }, [currentDiagram]);

    useEffect(() => {
        if (!diagramId) return;
        let last = JSON.stringify(uiSnapshot(diagramId));
        const onChange = () => {
            const next = JSON.stringify(uiSnapshot(diagramId));
            if (next === last) return;
            last = next;
            markProjectDirty();
        };
        const unsubscribeGroups = subscribeGroupUi(onChange);
        const unsubscribeViews = subscribeErViews(onChange);
        return () => {
            unsubscribeGroups();
            unsubscribeViews();
        };
    }, [diagramId]);

    useEffect(
        () =>
            desktopBridge?.projects?.onOpenRequest((path) => {
                navigate(`/?open=${encodeURIComponent(path)}`);
            }),
        [navigate]
    );

    return null;
};
