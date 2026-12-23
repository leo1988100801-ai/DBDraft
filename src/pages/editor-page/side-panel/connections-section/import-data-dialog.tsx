import React, { useEffect, useRef, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Label } from '@/components/label/label';
import { Checkbox } from '@/components/checkbox/checkbox';
import { Spinner } from '@/components/spinner/spinner';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import { cn } from '@/lib/utils';
import type { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type DatabaseConnection,
    type ImportColumn,
    type ImportMapping,
    type ImportPreview,
    type ImportResult,
    type ImportSourceOptions,
    type ImportTableInfo,
} from '@/lib/desktop/desktop-bridge';
import { cleanIpcError } from '@/lib/desktop/connection-profiles';

export interface ImportDataDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    databaseType: DatabaseType;
    connection: DatabaseConnection;
    table: { database?: string; schema?: string; name: string };
    /** 连接设置：环境、只读、名字 */
    guard: { env?: string; readOnly?: boolean; name: string };
}

type ChosenFile = {
    token: string;
    name: string;
    format: 'csv' | 'xlsx';
    size: number;
};

type Progress = { read: number; imported: number; skipped: number };

const DEFAULT_OPTIONS: ImportSourceOptions = {
    encoding: 'auto',
    delimiter: 'auto',
    header: true,
    emptyAsNull: true,
};

const ENCODINGS: { value: string; label: string }[] = [
    { value: 'auto', label: '自动识别' },
    { value: 'utf-8', label: 'UTF-8' },
    { value: 'gbk', label: 'GBK（GB18030）' },
    { value: 'utf-16le', label: 'UTF-16 LE' },
    { value: 'utf-16be', label: 'UTF-16 BE' },
];

const DELIMITERS: { value: string; label: string }[] = [
    { value: 'auto', label: '自动识别' },
    { value: ',', label: '逗号 ,' },
    { value: '\t', label: '制表符' },
    { value: ';', label: '分号 ;' },
    { value: '|', label: '竖线 |' },
];

const ENCODING_LABELS: Record<string, string> = {
    'utf-8': 'UTF-8',
    gbk: 'GBK',
    'utf-16le': 'UTF-16 LE',
    'utf-16be': 'UTF-16 BE',
};

const delimiterLabel = (d?: string) =>
    DELIMITERS.find((x) => x.value === d)?.label ?? d ?? '';

const formatSize = (size: number) =>
    size >= 1024 * 1024
        ? `${(size / 1024 / 1024).toFixed(1)} MB`
        : `${Math.max(1, Math.round(size / 1024))} KB`;

const count = (n: number) => n.toLocaleString('zh-CN');

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({
    label,
    children,
}) => (
    <div className="grid grid-cols-[6rem_1fr] items-center gap-2">
        <Label className="text-xs">{label}</Label>
        <div className="min-w-0">{children}</div>
    </div>
);

const Check: React.FC<{
    id: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
    children: React.ReactNode;
}> = ({ id, checked, disabled, onChange, children }) => (
    <label htmlFor={id} className="flex items-center gap-2 text-xs">
        <Checkbox
            id={id}
            checked={checked}
            disabled={disabled}
            onCheckedChange={(v) => onChange(v === true)}
        />
        {children}
    </label>
);

const SmallSelect: React.FC<{
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    items: { value: string; label: string }[];
    className?: string;
    testId?: string;
}> = ({ value, onChange, disabled, items, className, testId }) => (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger
            className={cn('h-7 text-xs', className)}
            data-testid={testId}
        >
            <SelectValue />
        </SelectTrigger>
        <SelectContent>
            {items.map((i) => (
                <SelectItem key={i.value} value={i.value} className="text-xs">
                    {i.label}
                </SelectItem>
            ))}
        </SelectContent>
    </Select>
);

/** 表的每一列对应文件里的哪一列 */
const MappingGrid: React.FC<{
    columns: ImportColumn[];
    mapping: ImportMapping[];
    header: string[];
    disabled: boolean;
    onChange: (column: string, source: number | null) => void;
}> = ({ columns, mapping, header, disabled, onChange }) => {
    const items = [
        { value: 'none', label: '（不导入）' },
        ...header.map((name, i) => ({
            value: String(i),
            label: `第 ${i + 1} 列：${name}`,
        })),
    ];
    return (
        <div className="grid grid-cols-[minmax(8rem,1fr)_minmax(8rem,1fr)_minmax(12rem,1.4fr)] items-center gap-x-2 gap-y-1 rounded-md border p-2 text-xs">
            {columns.map((c) => {
                const source = mapping.find((m) => m.column === c.name)?.source;
                return (
                    <React.Fragment key={c.name}>
                        <span className="truncate font-mono" title={c.name}>
                            {c.name}
                            {c.notNull ? (
                                <span
                                    className="ml-1 text-red-600"
                                    title="非空"
                                >
                                    *
                                </span>
                            ) : null}
                        </span>
                        <span
                            className="truncate text-muted-foreground"
                            title={c.type}
                        >
                            {c.type}
                        </span>
                        {c.readOnly ? (
                            <span className="text-muted-foreground">
                                不能导入：{c.readOnly}
                            </span>
                        ) : (
                            <SmallSelect
                                value={
                                    source === null || source === undefined
                                        ? 'none'
                                        : String(source)
                                }
                                disabled={disabled}
                                onChange={(v) =>
                                    onChange(
                                        c.name,
                                        v === 'none' ? null : Number(v)
                                    )
                                }
                                items={items}
                                testId={`import-map-${c.name}`}
                            />
                        )}
                    </React.Fragment>
                );
            })}
        </div>
    );
};

/** 按对应好的列显示文件的前 20 行，不合法的值标红 */
const PreviewTable: React.FC<{
    preview: ImportPreview;
    mapped: ImportMapping[];
}> = ({ preview, mapped }) => (
    <div className="max-h-64 overflow-auto rounded-md border">
        <table
            className="w-max min-w-full border-collapse text-xs"
            data-testid="import-preview"
        >
            <thead className="sticky top-0 bg-muted">
                <tr>
                    <th className="px-2 py-1 text-right font-normal text-muted-foreground">
                        行号
                    </th>
                    {mapped.map((m) => (
                        <th
                            key={m.column}
                            className="px-2 py-1 text-left font-mono font-medium"
                        >
                            {m.column}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {preview.rows.map((r, i) => {
                    const checks = preview.checks?.[i] ?? [];
                    return (
                        <tr key={r.line} className="border-t">
                            <td className="px-2 py-0.5 text-right text-muted-foreground">
                                {r.line}
                            </td>
                            {mapped.map((m) => {
                                const bad = checks.find(
                                    (c) => c.column === m.column
                                );
                                return (
                                    <td
                                        key={m.column}
                                        title={bad?.error}
                                        className={cn(
                                            'max-w-60 truncate whitespace-pre px-2 py-0.5',
                                            bad &&
                                                'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                        )}
                                        data-bad={bad ? 'true' : undefined}
                                    >
                                        {r.values[m.source ?? -1] ?? ''}
                                    </td>
                                );
                            })}
                        </tr>
                    );
                })}
            </tbody>
        </table>
    </div>
);

/** 把 CSV 或 Excel 文件导入到已有的表：选文件、对应列、预览，然后在一个事务里写入。 */
export const ImportDataDialog: React.FC<ImportDataDialogProps> = ({
    open,
    onOpenChange,
    databaseType,
    connection,
    table,
    guard,
}) => {
    const [info, setInfo] = useState<ImportTableInfo>();
    const [infoError, setInfoError] = useState<string>();
    const [file, setFile] = useState<ChosenFile>();
    const [options, setOptions] =
        useState<ImportSourceOptions>(DEFAULT_OPTIONS);
    const [preview, setPreview] = useState<ImportPreview>();
    const [previewError, setPreviewError] = useState<string>();
    const [loading, setLoading] = useState(false);
    const [mapping, setMapping] = useState<ImportMapping[]>([]);
    const [mode, setMode] = useState<'all' | 'skip'>('all');
    const [confirmName, setConfirmName] = useState('');
    const [running, setRunning] = useState(false);
    const [progress, setProgress] = useState<Progress>();
    const [result, setResult] = useState<ImportResult>();
    const [cancelling, setCancelling] = useState(false);
    const jobId = useRef<string>();
    const previewSeq = useRef(0);
    const bridge = desktopBridge?.imports;
    const prod = guard.env === 'prod';
    const transactional = info?.transactional !== false;

    useEffect(() => {
        if (!open) return;
        setInfo(undefined);
        setInfoError(undefined);
        setFile(undefined);
        setOptions(DEFAULT_OPTIONS);
        setPreview(undefined);
        setPreviewError(undefined);
        setMapping([]);
        setMode('all');
        setConfirmName('');
        setProgress(undefined);
        setResult(undefined);
        setCancelling(false);
        if (!bridge) {
            setInfoError('只有桌面版可以导入数据');
            return;
        }
        let stale = false;
        bridge
            .tableInfo({ databaseType, connection, table })
            .then((out) => !stale && setInfo(out))
            .catch((e) => !stale && setInfoError(cleanIpcError(e)));
        return () => {
            stale = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    /** 读文件的前 20 行；不给 mapping 时按列名自动对上。 */
    const loadPreview = async (
        chosen: ChosenFile,
        next: ImportSourceOptions,
        nextMapping?: ImportMapping[]
    ) => {
        if (!bridge || !info?.columns) return;
        const seq = ++previewSeq.current;
        setLoading(true);
        setPreviewError(undefined);
        try {
            const out = await bridge.preview({
                token: chosen.token,
                options: next,
                databaseType,
                columns: info.columns,
                mapping: nextMapping,
            });
            if (seq !== previewSeq.current) return;
            setPreview(out);
            setMapping(out.mapping ?? []);
            if (out.format === 'xlsx' && out.sheet && !next.sheet) {
                setOptions({ ...next, sheet: out.sheet });
            }
        } catch (e) {
            if (seq !== previewSeq.current) return;
            setPreview(undefined);
            setPreviewError(cleanIpcError(e));
        } finally {
            if (seq === previewSeq.current) setLoading(false);
        }
    };

    const chooseFile = async () => {
        if (!bridge) return;
        try {
            const chosen = await bridge.chooseFile();
            if (!chosen) return;
            setFile(chosen);
            setResult(undefined);
            setProgress(undefined);
            setOptions(DEFAULT_OPTIONS);
            setPreview(undefined);
            void loadPreview(chosen, DEFAULT_OPTIONS);
        } catch (e) {
            setPreviewError(cleanIpcError(e));
        }
    };

    const changeOptions = (patch: Partial<ImportSourceOptions>) => {
        const next = { ...options, ...patch };
        setOptions(next);
        setResult(undefined);
        // 换了工作表、编码、分隔符或列名行，列也跟着变：重新自动对应。
        const keepMapping = Object.keys(patch).every(
            (k) => k === 'emptyAsNull'
        );
        if (file)
            void loadPreview(file, next, keepMapping ? mapping : undefined);
    };

    const changeMapping = (column: string, source: number | null) => {
        const next = mapping.map((m) =>
            m.column === column
                ? { ...m, source }
                : source !== null && m.source === source
                  ? { ...m, source: null }
                  : m
        );
        setMapping(next);
        setResult(undefined);
        if (file) void loadPreview(file, options, next);
    };

    const run = async () => {
        if (!bridge || !file) return;
        const id = crypto.randomUUID();
        jobId.current = id;
        setRunning(true);
        setCancelling(false);
        setResult(undefined);
        setProgress({ read: 0, imported: 0, skipped: 0 });
        const stop = bridge.onProgress((p) => {
            if (p.jobId === id) setProgress(p);
        });
        try {
            const out = await bridge.run({
                jobId: id,
                token: file.token,
                databaseType,
                connection,
                guard,
                confirm: { name: confirmName },
                table,
                options,
                mapping,
                mode,
            });
            setResult(out);
            setProgress({
                read: out.read,
                imported: out.imported,
                skipped: out.skipped,
            });
        } catch (e) {
            setResult({
                status: 'failed',
                read: 0,
                imported: 0,
                skipped: 0,
                rolledBack: false,
                transactional,
                ms: 0,
                error: cleanIpcError(e),
            });
        } finally {
            stop();
            setRunning(false);
        }
    };

    const cancel = () => {
        if (!bridge || !jobId.current) return;
        setCancelling(true);
        void bridge.cancel({ jobId: jobId.current }).catch(() => {});
    };

    const reveal = () => {
        if (!bridge || !jobId.current) return;
        bridge
            .reveal({ jobId: jobId.current })
            .catch((e) =>
                setResult((r) => r && { ...r, error: cleanIpcError(e) })
            );
    };

    const columns = info?.columns ?? [];
    const header = preview?.header ?? [];
    const mapped = mapping.filter((m) => m.source !== null);
    const badRows = preview?.checks?.filter((c) => c.length).length ?? 0;
    const problem = !file
        ? '请选择要导入的文件'
        : loading
          ? '正在读取文件…'
          : previewError
            ? previewError
            : preview?.mappingError
              ? preview.mappingError
              : !mapped.length
                ? '至少要给一列选择对应的文件列'
                : prod && confirmName.trim() !== guard.name.trim()
                  ? `这是生产连接，请输入连接名「${guard.name}」确认`
                  : undefined;
    const done = result?.status === 'done';

    return (
        <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
            <DialogContent
                className="flex max-h-[90vh] w-[min(960px,94vw)] max-w-none flex-col gap-3"
                showClose
                onInteractOutside={(e) => e.preventDefault()}
                data-testid="import-dialog"
            >
                <DialogHeader>
                    <DialogTitle>导入数据到 {table.name}</DialogTitle>
                    <DialogDescription className="text-xs">
                        从 CSV 或 Excel（.xlsx）文件把数据追加到已有的表
                        {info?.target ? `（${info.target}）` : ''}
                        ，连接：{guard.name}
                        。边读边写，大文件也不会占用太多内存。
                    </DialogDescription>
                </DialogHeader>
                {infoError || (info && !info.importable) ? (
                    <p className="rounded-md border border-red-300 bg-red-50 px-2 py-1.5 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
                        {infoError ?? info?.reason}
                    </p>
                ) : !info ? (
                    <p className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Spinner size="small" />
                        正在读取表结构…
                    </p>
                ) : (
                    <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 py-0.5">
                        <Row label="文件">
                            <div className="flex items-center gap-2">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs"
                                    disabled={running}
                                    onClick={chooseFile}
                                    data-testid="import-choose"
                                >
                                    {file ? '换一个文件…' : '选择文件…'}
                                </Button>
                                {file ? (
                                    <span
                                        className="truncate text-xs"
                                        title={file.name}
                                        data-testid="import-file"
                                    >
                                        {file.name}（{formatSize(file.size)}）
                                    </span>
                                ) : null}
                            </div>
                        </Row>
                        {file && preview?.format === 'xlsx' ? (
                            <Row label="工作表">
                                <SmallSelect
                                    className="w-60"
                                    value={options.sheet ?? preview.sheet ?? ''}
                                    disabled={running}
                                    onChange={(sheet) =>
                                        changeOptions({ sheet })
                                    }
                                    items={(preview.sheets ?? []).map((s) => ({
                                        value: s,
                                        label: s,
                                    }))}
                                    testId="import-sheet"
                                />
                            </Row>
                        ) : null}
                        {file && file.format === 'csv' ? (
                            <Row label="编码和分隔符">
                                <div className="flex flex-wrap items-center gap-2">
                                    <SmallSelect
                                        className="w-40"
                                        value={options.encoding ?? 'auto'}
                                        disabled={running}
                                        onChange={(encoding) =>
                                            changeOptions({ encoding })
                                        }
                                        items={ENCODINGS}
                                        testId="import-encoding"
                                    />
                                    <SmallSelect
                                        className="w-32"
                                        value={options.delimiter ?? 'auto'}
                                        disabled={running}
                                        onChange={(delimiter) =>
                                            changeOptions({ delimiter })
                                        }
                                        items={DELIMITERS}
                                    />
                                    {preview ? (
                                        <span className="text-xs text-muted-foreground">
                                            按{' '}
                                            {ENCODING_LABELS[
                                                preview.encoding ?? ''
                                            ] ?? preview.encoding}
                                            、
                                            {delimiterLabel(preview.delimiter)}{' '}
                                            读取
                                        </span>
                                    ) : null}
                                </div>
                            </Row>
                        ) : null}
                        {file ? (
                            <Row label="">
                                <div className="flex flex-wrap gap-4">
                                    <Check
                                        id="import-header"
                                        checked={options.header !== false}
                                        disabled={running}
                                        onChange={(h) =>
                                            changeOptions({ header: h })
                                        }
                                    >
                                        第一行是列名
                                    </Check>
                                    <Check
                                        id="import-empty-null"
                                        checked={options.emptyAsNull !== false}
                                        disabled={running}
                                        onChange={(v) =>
                                            changeOptions({ emptyAsNull: v })
                                        }
                                    >
                                        文字列的空单元格写成
                                        NULL（数字、日期列的空单元格总是 NULL）
                                    </Check>
                                </div>
                            </Row>
                        ) : null}
                        {loading && !preview ? (
                            <p className="flex items-center gap-2 text-xs text-muted-foreground">
                                <Spinner size="small" />
                                正在读取文件…
                            </p>
                        ) : null}
                        {file && preview ? (
                            <>
                                <div className="flex flex-col gap-1">
                                    <div className="text-xs font-medium">
                                        列的对应
                                        <span className="ml-2 font-normal text-muted-foreground">
                                            同名的列已自动对上（不区分大小写）；没对上的列不导入，写入表的默认值
                                        </span>
                                    </div>
                                    <MappingGrid
                                        columns={columns}
                                        mapping={mapping}
                                        header={header}
                                        disabled={running}
                                        onChange={changeMapping}
                                    />
                                </div>
                                <div className="flex flex-col gap-1">
                                    <div className="text-xs font-medium">
                                        预览前 {preview.rows.length} 行
                                        {badRows ? (
                                            <span
                                                className="ml-2 font-normal text-red-600"
                                                data-testid="import-bad-rows"
                                            >
                                                其中 {badRows}{' '}
                                                行有不合法的值（标红，鼠标停留看原因）
                                            </span>
                                        ) : null}
                                        {loading ? (
                                            <Spinner
                                                size="small"
                                                className="ml-2 inline"
                                            />
                                        ) : null}
                                    </div>
                                    {mapped.length ? (
                                        <PreviewTable
                                            preview={preview}
                                            mapped={mapped}
                                        />
                                    ) : null}
                                </div>
                                <Row label="出错时">
                                    <SmallSelect
                                        className="w-full max-w-md"
                                        value={mode}
                                        disabled={running}
                                        onChange={(v) =>
                                            setMode(v as 'all' | 'skip')
                                        }
                                        items={[
                                            {
                                                value: 'all',
                                                label: transactional
                                                    ? '全部回滚：有一行出错，整个文件都不导入'
                                                    : '停止：有一行出错就停下',
                                            },
                                            {
                                                value: 'skip',
                                                label: '跳过出错的行，写到单独的文件，其余行照常导入',
                                            },
                                        ]}
                                        testId="import-mode"
                                    />
                                </Row>
                                {!transactional ? (
                                    <p
                                        className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200"
                                        data-testid="import-no-rollback"
                                    >
                                        ClickHouse 没有事务，不能回滚：按每批
                                        1000
                                        行写入，出错或取消时已写入的批次保留，需要的话请自己清理。
                                    </p>
                                ) : null}
                                {prod ? (
                                    <div className="flex flex-col gap-1 rounded-md border border-red-300 p-2 text-xs">
                                        <span className="text-red-700 dark:text-red-300">
                                            这是生产连接。请输入连接名「
                                            {guard.name}」确认：
                                        </span>
                                        <Input
                                            className="h-8"
                                            value={confirmName}
                                            disabled={running}
                                            placeholder={guard.name}
                                            onChange={(e) =>
                                                setConfirmName(e.target.value)
                                            }
                                            data-testid="import-prod-name"
                                        />
                                    </div>
                                ) : null}
                            </>
                        ) : null}
                        {previewError ? (
                            <p className="text-xs text-red-600">
                                {previewError}
                            </p>
                        ) : null}
                    </div>
                )}
                {progress ? (
                    <div
                        className={cn(
                            'rounded-md border px-2 py-1.5 text-sm',
                            result && !done
                                ? 'border-red-300 bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300'
                                : done
                                  ? 'border-green-300 bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-200'
                                  : ''
                        )}
                        data-testid="import-status"
                    >
                        {running ? (
                            <span className="flex items-center gap-2">
                                <Spinner size="small" />
                                {cancelling ? '正在取消…' : '正在导入：'}
                                已读取 {count(progress.read)} 行，已写入{' '}
                                {count(progress.imported)} 行
                                {progress.skipped
                                    ? `，跳过 ${count(progress.skipped)} 行`
                                    : ''}
                            </span>
                        ) : result ? (
                            <div className="flex flex-col gap-1">
                                <span className="whitespace-pre-wrap break-all">
                                    {done
                                        ? `导入完成：写入 ${count(result.imported)} 行${
                                              result.skipped
                                                  ? `，跳过 ${count(result.skipped)} 行`
                                                  : ''
                                          }，用时 ${(result.ms / 1000).toFixed(1)} 秒`
                                        : result.error}
                                </span>
                                {!done &&
                                result.transactional &&
                                result.status === 'failed' &&
                                result.rolledBack ? (
                                    <span className="text-xs">
                                        已全部回滚，表里的数据没有变化。
                                    </span>
                                ) : null}
                                {!done && !result.transactional ? (
                                    <span className="text-xs">
                                        ClickHouse 不能回滚：已写入{' '}
                                        {count(result.imported)} 行保留。
                                    </span>
                                ) : null}
                                {result.errorFile ? (
                                    <span className="flex flex-wrap items-center gap-2 text-xs">
                                        出错的行写在 {result.errorFile}
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-6 text-xs"
                                            onClick={reveal}
                                            data-testid="import-reveal"
                                        >
                                            打开所在文件夹
                                        </Button>
                                    </span>
                                ) : null}
                            </div>
                        ) : null}
                    </div>
                ) : null}
                <DialogFooter className="items-center">
                    {!running && problem && file && !result ? (
                        <span className="mr-auto text-xs text-muted-foreground">
                            {problem}
                        </span>
                    ) : null}
                    {running ? (
                        <Button
                            variant="outline"
                            disabled={cancelling}
                            onClick={cancel}
                            data-testid="import-cancel"
                        >
                            取消导入
                        </Button>
                    ) : (
                        <Button
                            variant="outline"
                            onClick={() => onOpenChange(false)}
                        >
                            {done ? '关闭' : '取消'}
                        </Button>
                    )}
                    {!done ? (
                        <Button
                            disabled={
                                running ||
                                !!problem ||
                                !info?.importable ||
                                !!infoError
                            }
                            onClick={run}
                            data-testid="import-run"
                        >
                            {running ? <Spinner size="small" /> : null}
                            开始导入
                        </Button>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
