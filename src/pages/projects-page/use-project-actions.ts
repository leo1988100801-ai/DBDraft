import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStorage } from '@/hooks/use-storage';
import type { DatabaseType } from '@/lib/domain/database-type';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import {
    createProjectFile,
    parseProject,
    serializeProject,
    type ProjectAiSettings,
    type ProjectFile,
} from '@/lib/desktop/project/project-file';
import {
    closeCurrentProject,
    setCurrentProject,
} from '@/lib/desktop/project/project-store';
import { setGroupUiState } from '@/pages/editor-page/side-panel/tables-section/table-groups/use-table-groups';

import { setErViews } from '@/pages/editor-page/er-views/er-view-store';

const GROUP_UI_PREFIX = 'chartdb-table-groups-';
const ER_VIEWS_PREFIX = 'dbdraft-er-views-';

const parseSqlFile = async (sqlContent: string, databaseType: DatabaseType) => {
    const { sqlImportToDiagram } = await import('@/lib/data/sql-import');
    let diagram;
    try {
        diagram = await sqlImportToDiagram({
            sqlContent,
            sourceDatabaseType: databaseType,
            targetDatabaseType: databaseType,
        });
    } catch (error) {
        throw new Error(
            `SQL 文件解析失败：${error instanceof Error ? error.message : String(error)}`
        );
    }
    if (!diagram.tables?.length) {
        throw new Error(
            'SQL 文件里没有找到建表语句（CREATE TABLE），请确认文件内容和数据库类型是否匹配'
        );
    }
    return diagram;
};

export const useProjectActions = () => {
    const storage = useStorage();
    const navigate = useNavigate();

    /** The local database only ever holds the project that is open. */
    const loadIntoWorkspace = useCallback(
        async (
            path: string,
            project: ProjectFile,
            options?: { importFromDatabase?: boolean }
        ) => {
            await closeCurrentProject();
            const existing = await storage.listDiagrams();
            for (const diagram of existing) {
                await storage.deleteDiagram(diagram.id);
                await storage.deleteDiagramFilter(diagram.id);
            }
            Object.keys(localStorage)
                .filter(
                    (key) =>
                        key.startsWith(GROUP_UI_PREFIX) ||
                        key.startsWith(ER_VIEWS_PREFIX)
                )
                .forEach((key) => localStorage.removeItem(key));

            await storage.addDiagram({ diagram: project.diagram });
            setGroupUiState(project.diagram.id, project.ui?.tableGroups);
            setErViews(project.diagram.id, project.ui?.erViews ?? []);
            await storage.updateConfig({
                defaultDiagramId: project.diagram.id,
            });
            setCurrentProject(path, project);
            navigate(
                `/diagrams/${project.diagram.id}${options?.importFromDatabase ? '?import=1' : ''}`
            );
        },
        [storage, navigate]
    );

    const openProject = useCallback(
        async (path: string) => {
            const bridge = desktopBridge?.projects;
            if (!bridge) throw new Error('当前环境不支持项目文件');
            const project = parseProject(await bridge.read(path));
            await loadIntoWorkspace(path, project);
        },
        [loadIntoWorkspace]
    );

    const createProject = useCallback(
        async ({
            name,
            databaseType,
            path,
            source,
            sqlContent,
            ai,
        }: {
            name: string;
            databaseType: DatabaseType;
            path: string;
            source: 'blank' | 'sql' | 'database';
            sqlContent?: string;
            ai?: ProjectAiSettings;
        }) => {
            const bridge = desktopBridge?.projects;
            if (!bridge) throw new Error('当前环境不支持项目文件');
            const project = createProjectFile({ name, databaseType, ai });
            if (source === 'sql' && sqlContent) {
                const imported = await parseSqlFile(sqlContent, databaseType);
                project.diagram = {
                    ...project.diagram,
                    tables: imported.tables ?? [],
                    relationships: imported.relationships ?? [],
                    dependencies: imported.dependencies ?? [],
                    customTypes: imported.customTypes ?? [],
                };
            }
            const saved = await bridge.write(path, serializeProject(project));
            await loadIntoWorkspace(saved.path, project, {
                importFromDatabase: source === 'database',
            });
        },
        [loadIntoWorkspace]
    );

    return { openProject, createProject };
};
