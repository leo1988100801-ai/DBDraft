import { useEffect, useRef } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';
import { resolveProjectModel, useAiSettings } from '@/lib/ai/ai-settings-store';
import { updateSchemaMap } from '@/lib/ai/schema-map-semantic';
import { useProject } from '@/lib/desktop/project/project-store';

/** 结构停止变化这么久之后再更新库表地图，避免连续编辑时反复调用模型。 */
export const SCHEMA_MAP_IDLE_MS = 5000;

/** 关系图变化（含导入）后在后台增量更新库表地图的语义部分。 */
export const SchemaMapUpkeep: React.FC<{ projectId: string }> = ({
    projectId,
}) => {
    const { currentDiagram } = useChartDB();
    const diagramRef = useRef(currentDiagram);
    diagramRef.current = currentDiagram;
    const ai = useProject()?.project.ai;
    const { settings } = useAiSettings();
    const enabled = !!ai?.enabled && ai.schemaMap?.auto !== false;
    const modelId = enabled ? resolveProjectModel(settings, ai)?.id : undefined;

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

    return null;
};
