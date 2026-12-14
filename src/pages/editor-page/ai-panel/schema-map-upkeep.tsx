import { useEffect, useRef } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';
import { resolveProjectModel, useAiSettings } from '@/lib/ai/ai-settings-store';
import { updateSchemaMap } from '@/lib/ai/schema-map-semantic';
import {
    checkDatabases,
    dbCheckDue,
    getCheckHours,
    useDbCheckVersion,
} from '@/lib/ai/schema-map-db';
import { useProject } from '@/lib/desktop/project/project-store';

/** 结构停止变化这么久之后再更新库表地图，避免连续编辑时反复调用模型。 */
export const SCHEMA_MAP_IDLE_MS = 5000;
/** 打开项目后等关系图加载完再检查真实库。 */
const DB_CHECK_DELAY_MS = 3000;

/**
 * 关系图变化（含导入）后在后台增量更新库表地图的语义部分；
 * 打开项目时和之后定时检查允许 AI 使用的连接对应的真实库。
 */
export const SchemaMapUpkeep: React.FC<{ projectId: string }> = ({
    projectId,
}) => {
    const { currentDiagram } = useChartDB();
    const diagramRef = useRef(currentDiagram);
    diagramRef.current = currentDiagram;
    const ai = useProject()?.project.ai;
    const { settings } = useAiSettings();
    const aiOn = !!ai?.enabled;
    const enabled = aiOn && ai.schemaMap?.auto !== false;
    const modelId = enabled ? resolveProjectModel(settings, ai)?.id : undefined;
    useDbCheckVersion();
    const checkHours = getCheckHours();

    useEffect(() => {
        if (!enabled) return;
        const timer = setTimeout(() => {
            void updateSchemaMap({
                projectId,
                diagram: diagramRef.current,
                modelId,
            });
        }, SCHEMA_MAP_IDLE_MS);
        return () => clearTimeout(timer);
    }, [currentDiagram.tables, enabled, modelId, projectId]);

    useEffect(() => {
        if (!aiOn || checkHours <= 0) return;
        const check = () =>
            void checkDatabases({ projectId, diagram: diagramRef.current });
        const first = setTimeout(() => {
            if (dbCheckDue(projectId)) check();
        }, DB_CHECK_DELAY_MS);
        const timer = setInterval(check, checkHours * 3600 * 1000);
        return () => {
            clearTimeout(first);
            clearInterval(timer);
        };
    }, [aiOn, checkHours, projectId]);

    return null;
};
