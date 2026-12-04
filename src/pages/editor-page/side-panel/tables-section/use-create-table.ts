import { useCallback } from 'react';
import { useViewport } from '@xyflow/react';
import { useChartDB } from '@/hooks/use-chartdb';
import { useDialog } from '@/hooks/use-dialog';
import { useDiagramFilter } from '@/context/diagram-filter-context/use-diagram-filter';
import type { DBSchema } from '@/lib/domain';

export interface CreateTableOptions {
    view?: boolean;
    /** Group the new table starts in; omitted or null means ungrouped. */
    group?: string | null;
}

/**
 * Creates a table (or view) near the top-left of the visible canvas and opens
 * it in the large table editor. Asks for the schema first when the diagram
 * shows more than one.
 */
export const useCreateTable = () => {
    const { createTable } = useChartDB();
    const { schemasDisplayed } = useDiagramFilter();
    const { openTableSchemaDialog, openTableEditorDialog } = useDialog();
    const viewport = useViewport();

    return useCallback(
        ({ view = false, group = null }: CreateTableOptions = {}) => {
            const create = async ({ schema }: { schema?: DBSchema }) => {
                const padding = 80;
                const table = await createTable({
                    x: -viewport.x / viewport.zoom + padding / viewport.zoom,
                    y: -viewport.y / viewport.zoom + padding / viewport.zoom,
                    schema: schema?.name,
                    ...(view ? { isView: true } : {}),
                    ...(group ? { group } : {}),
                });
                openTableEditorDialog({ tableId: table.id });
            };

            if (schemasDisplayed.length > 1) {
                openTableSchemaDialog({
                    onConfirm: create,
                    schemas: schemasDisplayed,
                });
            } else {
                create({
                    schema:
                        schemasDisplayed.length === 1
                            ? schemasDisplayed[0]
                            : undefined,
                });
            }
        },
        [
            createTable,
            schemasDisplayed,
            openTableSchemaDialog,
            openTableEditorDialog,
            viewport.x,
            viewport.y,
            viewport.zoom,
        ]
    );
};
