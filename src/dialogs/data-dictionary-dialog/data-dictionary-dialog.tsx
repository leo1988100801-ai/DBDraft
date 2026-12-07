import React, { useMemo, useRef, useState } from 'react';
import {
    closeDataDictionaryDialog as closeDialog,
    useDataDictionaryRequest,
} from './data-dictionary-store';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Checkbox } from '@/components/checkbox/checkbox';
import { Spinner } from '@/components/spinner/spinner';
import { Textarea } from '@/components/textarea/textarea';
import { useChartDB } from '@/hooks/use-chartdb';
import { databaseTypeToLabelMap } from '@/lib/databases';
import { useProject } from '@/lib/desktop/project/project-store';
import {
    aiBridge,
    resolveProjectModel,
    useAiSettings,
} from '@/lib/ai/ai-settings-store';
import { projectMemoryText } from '@/lib/ai/project-memory';
import { errorText } from '@/lib/ai/skill-format';
import { buildDictionary } from '@/lib/data-dictionary/dictionary-model';
import { buildDictionaryDocx } from '@/lib/data-dictionary/dictionary-docx';
import { generateDescriptions } from '@/lib/data-dictionary/dictionary-ai';
import { getGroupUiState } from '@/pages/editor-page/side-panel/tables-section/table-groups/use-table-groups';

const UNGROUPED_KEY = '__ungrouped__';
const keyOf = (group: string | null) => group ?? UNGROUPED_KEY;

type Step =
    | { kind: 'options' }
    | { kind: 'generating'; done: number; total: number }
    | { kind: 'review' };

export const DataDictionaryDialog: React.FC = () => {
    const current = useDataDictionaryRequest();
    return current ? (
        <DictionaryDialogBody initialGroup={current.group} />
    ) : null;
};

const DictionaryDialogBody: React.FC<{
    initialGroup: string | null | undefined;
}> = ({ initialGroup }) => {
    const { currentDiagram, tables, relationships, databaseType } =
        useChartDB();
    const project = useProject();
    const { settings } = useAiSettings();
    const ai = project?.project.ai;
    const model = resolveProjectModel(settings, ai);
    const aiReason = !aiBridge
        ? '当前环境不支持 AI'
        : !ai?.enabled
          ? '本项目未开启 AI 助手'
          : !model
            ? '还没有配置模型'
            : undefined;

    const [includeViews, setIncludeViews] = useState(false);
    const [includeIndexes, setIncludeIndexes] = useState(true);
    const [includeRelations, setIncludeRelations] = useState(true);
    const [useAi, setUseAi] = useState(false);
    const [step, setStep] = useState<Step>({ kind: 'options' });
    const [descriptions, setDescriptions] = useState<Record<string, string>>(
        {}
    );
    const [error, setError] = useState<string>();
    const [exporting, setExporting] = useState(false);
    const cancelled = useRef(false);

    const diagram = useMemo(
        () => ({ ...currentDiagram, tables, relationships }),
        [currentDiagram, tables, relationships]
    );
    const groupComments = getGroupUiState(currentDiagram.id).comments;
    const allGroups = useMemo(
        () => buildDictionary(diagram, { includeViews: true, groupComments }),
        [diagram, groupComments]
    );
    const [chosen, setChosen] = useState<Set<string>>(
        () =>
            new Set(
                initialGroup !== undefined
                    ? [keyOf(initialGroup)]
                    : allGroups.map((g) => keyOf(g.name))
            )
    );
    const groups = useMemo(
        () =>
            buildDictionary(diagram, {
                includeViews,
                groupComments,
                groups: allGroups
                    .map((g) => g.name)
                    .filter((name) => chosen.has(keyOf(name))),
            }),
        [diagram, includeViews, groupComments, allGroups, chosen]
    );
    const chosenTables = groups.flatMap((g) => g.tables);
    const databaseLabel = databaseTypeToLabelMap[databaseType];

    const close = () => {
        cancelled.current = true;
        closeDialog();
    };

    const generate = async () => {
        if (!aiBridge) return;
        cancelled.current = false;
        setError(undefined);
        setStep({ kind: 'generating', done: 0, total: chosenTables.length });
        const result = await generateDescriptions({
            bridge: aiBridge,
            modelId: model?.id,
            tables: chosenTables,
            databaseLabel,
            background: projectMemoryText(ai) || undefined,
            onProgress: (done, total) =>
                setStep({ kind: 'generating', done, total }),
            isCancelled: () => cancelled.current,
        });
        if (cancelled.current) return;
        setDescriptions((prev) => ({ ...prev, ...result.descriptions }));
        if (result.errors.length) {
            setError(`部分表没有生成说明：${result.errors[0]}`);
        }
        setStep({ kind: 'review' });
    };

    const exportDocx = async () => {
        setExporting(true);
        setError(undefined);
        try {
            const blob = await buildDictionaryDocx(groups, {
                title: `${currentDiagram.name} 数据字典`,
                databaseLabel,
                includeIndexes,
                includeRelations,
                descriptions: useAi ? descriptions : undefined,
            });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `${currentDiagram.name}-数据字典.docx`.replace(
                /[\\/:*?"<>|]/g,
                '_'
            );
            link.click();
            URL.revokeObjectURL(url);
            closeDialog();
        } catch (e) {
            setError(`导出失败：${errorText(e)}`);
        } finally {
            setExporting(false);
        }
    };

    const toggleGroup = (key: string, checked: boolean) =>
        setChosen((prev) => {
            const next = new Set(prev);
            if (checked) next.add(key);
            else next.delete(key);
            return next;
        });

    const options = (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto text-sm">
            <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                    <span className="font-medium">导出范围</span>
                    <button
                        type="button"
                        className="text-xs text-primary hover:underline"
                        onClick={() =>
                            setChosen(
                                chosen.size === allGroups.length
                                    ? new Set()
                                    : new Set(
                                          allGroups.map((g) => keyOf(g.name))
                                      )
                            )
                        }
                    >
                        {chosen.size === allGroups.length ? '全不选' : '全选'}
                    </button>
                </div>
                <div className="grid max-h-48 grid-cols-2 gap-x-4 gap-y-1.5 overflow-y-auto rounded-md border p-2">
                    {allGroups.map((group) => (
                        <label
                            key={keyOf(group.name)}
                            className="flex items-center gap-2"
                        >
                            <Checkbox
                                checked={chosen.has(keyOf(group.name))}
                                onCheckedChange={(v) =>
                                    toggleGroup(keyOf(group.name), v === true)
                                }
                            />
                            <span className="truncate">
                                {group.name ?? '未分组'}
                            </span>
                            <span className="text-xs text-muted-foreground">
                                {group.tables.length}
                            </span>
                        </label>
                    ))}
                </div>
            </div>
            <div className="flex flex-col gap-1.5">
                <span className="font-medium">内容</span>
                <label className="flex items-center gap-2">
                    <Checkbox
                        checked={includeIndexes}
                        onCheckedChange={(v) => setIncludeIndexes(v === true)}
                    />
                    索引
                </label>
                <label className="flex items-center gap-2">
                    <Checkbox
                        checked={includeRelations}
                        onCheckedChange={(v) => setIncludeRelations(v === true)}
                    />
                    关联关系
                </label>
                <label className="flex items-center gap-2">
                    <Checkbox
                        checked={includeViews}
                        onCheckedChange={(v) => setIncludeViews(v === true)}
                    />
                    包含视图
                </label>
            </div>
            <div className="flex flex-col gap-1.5">
                <label
                    className={
                        aiReason
                            ? 'flex items-center gap-2 text-muted-foreground'
                            : 'flex items-center gap-2'
                    }
                >
                    <Checkbox
                        checked={useAi && !aiReason}
                        disabled={!!aiReason}
                        onCheckedChange={(v) => setUseAi(v === true)}
                    />
                    让 AI 补充每张表的业务说明
                </label>
                <div className="pl-6 text-xs text-muted-foreground">
                    {aiReason
                        ? `${aiReason}，暂时不能使用。`
                        : '只发送表结构和备注，不读取任何数据。生成后可以逐条修改，再导出。'}
                </div>
            </div>
        </div>
    );

    const review = (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
            {chosenTables.map((table) => (
                <div key={table.id} className="flex flex-col gap-1">
                    <div className="text-sm">
                        <span className="font-medium">{table.label}</span>
                        {table.comment ? (
                            <span className="ml-2 text-muted-foreground">
                                {table.comment}
                            </span>
                        ) : null}
                    </div>
                    <Textarea
                        rows={3}
                        className="text-sm"
                        placeholder="没有生成说明，可以自己填写，留空则不写"
                        value={descriptions[table.id] ?? ''}
                        onChange={(e) =>
                            setDescriptions((prev) => ({
                                ...prev,
                                [table.id]: e.target.value,
                            }))
                        }
                    />
                </div>
            ))}
        </div>
    );

    const generating = step.kind === 'generating';
    const nextIsAi = useAi && !aiReason && step.kind === 'options';

    return (
        <Dialog open onOpenChange={(open) => !open && close()}>
            <DialogContent
                className="flex max-h-[85vh] w-[min(760px,92vw)] max-w-none flex-col gap-3"
                showClose
                onInteractOutside={(e) => e.preventDefault()}
            >
                <DialogHeader>
                    <DialogTitle>导出数据字典</DialogTitle>
                    <DialogDescription>
                        {step.kind === 'review'
                            ? '检查并修改 AI 生成的业务说明，确认后导出 Word。'
                            : `按分组导出 Word 文档：表清单、字段、索引和关联关系。已选 ${chosenTables.length} 张表。`}
                    </DialogDescription>
                </DialogHeader>

                {step.kind === 'review' ? review : options}

                {generating ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Spinner size="small" />
                        正在生成业务说明（{step.done}/{step.total} 张表）…
                    </div>
                ) : null}
                {error ? (
                    <div className="text-sm text-destructive">{error}</div>
                ) : null}

                <DialogFooter className="gap-2">
                    {step.kind === 'review' ? (
                        <Button
                            variant="outline"
                            onClick={() => setStep({ kind: 'options' })}
                        >
                            上一步
                        </Button>
                    ) : null}
                    <Button variant="secondary" onClick={close}>
                        {generating ? '停止并关闭' : '取消'}
                    </Button>
                    {nextIsAi || generating ? (
                        <Button
                            disabled={generating || !chosenTables.length}
                            onClick={() => void generate()}
                        >
                            生成业务说明
                        </Button>
                    ) : (
                        <Button
                            disabled={exporting || !chosenTables.length}
                            onClick={() => void exportDocx()}
                        >
                            {exporting ? <Spinner size="small" /> : '导出 Word'}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
