import React, { useEffect, useState } from 'react';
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
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import type { ExportFormat, ExportOptions } from '@/lib/desktop/desktop-bridge';
import {
    EXPORT_FORMATS,
    FORMAT_LABELS,
    loadExportSettings,
    optionsFor,
    saveExportSettings,
    type ExportSettings,
} from '@/lib/desktop/query/export-options';

export type ExportMode = 'result' | 'query';

export interface ExportDialogProps {
    open: boolean;
    mode: ExportMode;
    /** 当前结果导出时要写的行数 */
    rowCount: number;
    /** 当前结果是否只是一部分（筛选过，或还没读完） */
    partial: boolean;
    hasBinary: boolean;
    statement: string;
    defaultName: string;
    defaultTable: string;
    onOpenChange: (open: boolean) => void;
    onStart: (request: {
        name: string;
        format: ExportFormat;
        options: ExportOptions;
    }) => void;
}

const DELIMITERS: {
    value: NonNullable<ExportOptions['delimiter']>;
    label: string;
}[] = [
    { value: ',', label: '逗号 ,' },
    { value: '\t', label: '制表符' },
    { value: ';', label: '分号 ;' },
    { value: '|', label: '竖线 |' },
];

const Row: React.FC<{
    label: string;
    htmlFor?: string;
    children: React.ReactNode;
}> = ({ label, htmlFor, children }) => (
    <div className="grid grid-cols-[6rem_1fr] items-center gap-2">
        <Label htmlFor={htmlFor} className="text-xs">
            {label}
        </Label>
        <div>{children}</div>
    </div>
);

const Check: React.FC<{
    id: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    children: React.ReactNode;
}> = ({ id, checked, onChange, children }) => (
    <label htmlFor={id} className="flex items-center gap-2 text-xs">
        <Checkbox
            id={id}
            checked={checked}
            onCheckedChange={(v) => onChange(v === true)}
        />
        {children}
    </label>
);

export const ExportDialog: React.FC<ExportDialogProps> = ({
    open,
    mode,
    rowCount,
    partial,
    hasBinary,
    statement,
    defaultName,
    defaultTable,
    onOpenChange,
    onStart,
}) => {
    const [settings, setSettings] =
        useState<ExportSettings>(loadExportSettings);
    const [name, setName] = useState(defaultName);
    const [table, setTable] = useState(defaultTable);

    useEffect(() => {
        if (!open) return;
        setSettings(loadExportSettings());
        setName(defaultName);
        setTable(defaultTable);
    }, [open, defaultName, defaultTable]);

    const { format } = settings;
    const patch = <K extends Exclude<keyof ExportSettings, 'format'>>(
        key: K,
        value: Partial<ExportSettings[K]>
    ) => setSettings((s) => ({ ...s, [key]: { ...s[key], ...value } }));

    const rowsPerInsert = settings.sql.rowsPerInsert;
    const problem = !name.trim()
        ? '请填写文件名'
        : format === 'sql' && !table.trim()
          ? '请填写 INSERT 语句的表名'
          : format === 'sql' &&
              !(
                  Number.isInteger(rowsPerInsert) &&
                  rowsPerInsert >= 1 &&
                  rowsPerInsert <= 10000
              )
            ? '每条 INSERT 的行数要在 1 到 10000 之间'
            : undefined;

    const submit = () => {
        if (problem) return;
        saveExportSettings(settings);
        onStart({
            name: name.trim(),
            format,
            options: optionsFor(settings, format, table.trim()),
        });
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="max-w-lg"
                showClose
                data-testid="export-dialog"
            >
                <DialogHeader>
                    <DialogTitle>
                        {mode === 'result' ? '导出显示的行' : '整条查询导出'}
                    </DialogTitle>
                    <DialogDescription className="text-xs">
                        {mode === 'result'
                            ? `导出结果网格里显示的 ${rowCount.toLocaleString('zh-CN')} 行，按当前的筛选和排序。`
                            : '在单独的只读会话里重新执行这条语句，边读边写，导出全部行，不影响当前标签。'}
                    </DialogDescription>
                </DialogHeader>
                {mode === 'result' && partial ? (
                    <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                        这只是已读取或筛选后的部分行；要导出全部行，请用“整条查询导出”。
                    </p>
                ) : null}
                {mode === 'result' && hasBinary ? (
                    <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                        二进制列在结果里只有前 64
                        字节的预览，导出的内容不完整；要完整内容请用“整条查询导出”。
                    </p>
                ) : null}
                {mode === 'query' ? (
                    <pre
                        className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-muted px-2 py-1 font-mono text-[11px]"
                        title="要导出的语句"
                    >
                        {statement}
                    </pre>
                ) : null}
                <div className="grid gap-2.5">
                    <Row label="格式">
                        <Select
                            value={format}
                            onValueChange={(v) =>
                                setSettings((s) => ({
                                    ...s,
                                    format: v as ExportFormat,
                                }))
                            }
                        >
                            <SelectTrigger
                                className="h-8 text-xs"
                                data-testid="export-format"
                            >
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {EXPORT_FORMATS.map((f) => (
                                    <SelectItem
                                        key={f}
                                        value={f}
                                        className="text-xs"
                                    >
                                        {FORMAT_LABELS[f]}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </Row>
                    {format === 'csv' ? (
                        <>
                            <Row label="分隔符">
                                <Select
                                    value={settings.csv.delimiter}
                                    onValueChange={(v) =>
                                        patch('csv', {
                                            delimiter:
                                                v as ExportSettings['csv']['delimiter'],
                                        })
                                    }
                                >
                                    <SelectTrigger className="h-8 text-xs">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {DELIMITERS.map((d) => (
                                            <SelectItem
                                                key={d.label}
                                                value={d.value}
                                                className="text-xs"
                                            >
                                                {d.label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </Row>
                            <Row label="空值写成">
                                <Select
                                    value={settings.csv.nullText || 'empty'}
                                    onValueChange={(v) =>
                                        patch('csv', {
                                            nullText:
                                                v === 'NULL' ? 'NULL' : '',
                                        })
                                    }
                                >
                                    <SelectTrigger className="h-8 text-xs">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem
                                            value="empty"
                                            className="text-xs"
                                        >
                                            空（空字符串写成 ""）
                                        </SelectItem>
                                        <SelectItem
                                            value="NULL"
                                            className="text-xs"
                                        >
                                            NULL
                                        </SelectItem>
                                    </SelectContent>
                                </Select>
                            </Row>
                            <Row label="">
                                <div className="flex flex-wrap gap-4">
                                    <Check
                                        id="export-csv-header"
                                        checked={settings.csv.header}
                                        onChange={(header) =>
                                            patch('csv', { header })
                                        }
                                    >
                                        第一行写列名
                                    </Check>
                                    <Check
                                        id="export-csv-bom"
                                        checked={settings.csv.bom}
                                        onChange={(bom) =>
                                            patch('csv', { bom })
                                        }
                                    >
                                        带 BOM（Excel 打开中文不乱码）
                                    </Check>
                                </div>
                            </Row>
                        </>
                    ) : null}
                    {format === 'json' ? (
                        <Row label="写法">
                            <Select
                                value={settings.json.style}
                                onValueChange={(v) =>
                                    patch('json', {
                                        style: v as 'array' | 'lines',
                                    })
                                }
                            >
                                <SelectTrigger className="h-8 text-xs">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem
                                        value="array"
                                        className="text-xs"
                                    >
                                        一个数组
                                    </SelectItem>
                                    <SelectItem
                                        value="lines"
                                        className="text-xs"
                                    >
                                        一行一条（JSON Lines）
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                        </Row>
                    ) : null}
                    {format === 'sql' ? (
                        <>
                            <Row label="表名" htmlFor="export-table">
                                <Input
                                    id="export-table"
                                    value={table}
                                    placeholder="例如 public.orders"
                                    className="h-8 font-mono text-xs"
                                    onChange={(e) => setTable(e.target.value)}
                                />
                            </Row>
                            <Row
                                label="每条语句行数"
                                htmlFor="export-rows-per-insert"
                            >
                                <Input
                                    id="export-rows-per-insert"
                                    type="number"
                                    min={1}
                                    max={10000}
                                    value={rowsPerInsert}
                                    className="h-8 w-28 text-xs"
                                    onChange={(e) =>
                                        patch('sql', {
                                            rowsPerInsert: Number(
                                                e.target.value
                                            ),
                                        })
                                    }
                                />
                            </Row>
                        </>
                    ) : null}
                    {format === 'xlsx' && mode === 'query' ? (
                        <Row label="超过 104 万行">
                            <Select
                                value={settings.xlsx.overflow}
                                onValueChange={(v) =>
                                    patch('xlsx', {
                                        overflow: v as 'split' | 'stop',
                                    })
                                }
                            >
                                <SelectTrigger className="h-8 text-xs">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem
                                        value="split"
                                        className="text-xs"
                                    >
                                        分到多个工作表
                                    </SelectItem>
                                    <SelectItem
                                        value="stop"
                                        className="text-xs"
                                    >
                                        写满一个工作表后停止
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                        </Row>
                    ) : null}
                    {format === 'xlsx' ? (
                        <p className="text-xs text-muted-foreground">
                            日期时间按数据库里的值写成 Excel
                            日期，不换算时区；带时区或超出 Excel
                            范围的值写成文本。很大的整数和小数写成文本，避免丢精度。
                        </p>
                    ) : null}
                    <Row label="文件名" htmlFor="export-name">
                        <Input
                            id="export-name"
                            value={name}
                            className="h-8 text-xs"
                            onChange={(e) => setName(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') submit();
                            }}
                        />
                    </Row>
                </div>
                {problem ? (
                    <p className="text-xs text-red-600">{problem}</p>
                ) : null}
                <DialogFooter>
                    <Button
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                    >
                        取消
                    </Button>
                    <Button
                        disabled={!!problem}
                        onClick={submit}
                        data-testid="export-start"
                    >
                        选择保存位置并导出
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
