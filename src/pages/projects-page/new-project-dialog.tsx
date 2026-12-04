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
import { DatabaseType } from '@/lib/domain/database-type';
import { getDatabaseLogo } from '@/lib/databases';
import { databaseTypeLabel } from './labels';
import { useTheme } from '@/hooks/use-theme';
import {
    desktopBridge,
    supportsDirectConnect,
} from '@/lib/desktop/desktop-bridge';
import { cn } from '@/lib/utils';
import { PROJECT_EXT } from '@/lib/brand';
import { Database, FileCode2, FilePlus2, FolderOpen } from 'lucide-react';

const projectDatabaseTypes: DatabaseType[] = [
    DatabaseType.POSTGRESQL,
    DatabaseType.MYSQL,
    DatabaseType.MARIADB,
    DatabaseType.CLICKHOUSE,
    DatabaseType.COCKROACHDB,
    DatabaseType.SQL_SERVER,
    DatabaseType.ORACLE,
    DatabaseType.SQLITE,
    DatabaseType.GENERIC,
];

export type ProjectSource = 'blank' | 'sql' | 'database';

const sources: {
    value: ProjectSource;
    title: string;
    description: string;
    icon: React.FC<{ className?: string }>;
}[] = [
    {
        value: 'blank',
        title: '空白项目',
        description: '从零开始画表结构',
        icon: FilePlus2,
    },
    {
        value: 'sql',
        title: '从 SQL 文件导入',
        description: '读取建表语句（CREATE TABLE）',
        icon: FileCode2,
    },
    {
        value: 'database',
        title: '从数据库导入',
        description: '新建连接，读取现有库的表结构',
        icon: Database,
    },
];

export interface NewProjectValues {
    name: string;
    databaseType: DatabaseType;
    path: string;
    source: ProjectSource;
    sqlContent?: string;
}

export interface NewProjectDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCreate: (values: NewProjectValues) => Promise<void>;
}

export const NewProjectDialog: React.FC<NewProjectDialogProps> = ({
    open,
    onOpenChange,
    onCreate,
}) => {
    const { effectiveTheme } = useTheme();
    const [name, setName] = useState('');
    const [databaseType, setDatabaseType] = useState<DatabaseType>(
        DatabaseType.POSTGRESQL
    );
    const [source, setSource] = useState<ProjectSource>('blank');
    const [sqlFile, setSqlFile] = useState<{ name: string; content: string }>();
    const [path, setPath] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const fileInput = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!open) return;
        setName('');
        setPath(undefined);
        setSource('blank');
        setSqlFile(undefined);
        setError(undefined);
        setBusy(false);
    }, [open]);

    const canConnect = supportsDirectConnect(databaseType);
    useEffect(() => {
        if (source === 'database' && !canConnect) setSource('blank');
    }, [source, canConnect]);

    const trimmedName = name.trim();
    const ready =
        !!trimmedName && !busy && (source !== 'sql' || !!sqlFile?.content);

    const choosePath = async () => {
        const chosen = await desktopBridge?.projects?.chooseNewPath(
            trimmedName || '新项目'
        );
        if (chosen) setPath(chosen);
        return chosen ?? undefined;
    };

    const pickSqlFile = async (file?: File) => {
        if (!file) return;
        setError(undefined);
        const content = await file.text();
        if (!content.trim()) {
            setError('选择的 SQL 文件是空的');
            return;
        }
        setSqlFile({ name: file.name, content });
        if (!trimmedName) setName(file.name.replace(/\.[^.]+$/, ''));
    };

    const submit = async () => {
        if (!ready) return;
        setError(undefined);
        const target = path ?? (await choosePath());
        if (!target) return;
        setBusy(true);
        try {
            await onCreate({
                name: trimmedName,
                databaseType,
                path: target,
                source,
                sqlContent: source === 'sql' ? sqlFile?.content : undefined,
            });
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
            <DialogContent className="max-w-xl" showClose>
                <DialogHeader>
                    <DialogTitle>新建项目</DialogTitle>
                    <DialogDescription>
                        项目会保存为一个 .{PROJECT_EXT}
                        文件，表结构和数据库连接（不含密码）都在里面，复制到别的电脑上可以直接打开。
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="project-name">项目名称</Label>
                        <Input
                            id="project-name"
                            autoFocus
                            placeholder="例如：订单中心"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') submit();
                            }}
                        />
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <Label>数据库类型</Label>
                        <div className="grid grid-cols-3 gap-2">
                            {projectDatabaseTypes.map((type) => (
                                <button
                                    key={type}
                                    type="button"
                                    data-db-type={type}
                                    onClick={() => setDatabaseType(type)}
                                    className={cn(
                                        'flex h-11 items-center gap-2 rounded-md border px-3 text-left text-sm transition-colors hover:bg-accent',
                                        databaseType === type &&
                                            'border-primary bg-accent ring-1 ring-primary'
                                    )}
                                >
                                    <img
                                        src={getDatabaseLogo(
                                            type,
                                            effectiveTheme
                                        )}
                                        alt=""
                                        className="h-6 max-w-12 object-contain"
                                    />
                                    <span className="truncate">
                                        {databaseTypeLabel(type)}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <Label>创建方式</Label>
                        <div className="grid grid-cols-3 gap-2">
                            {sources.map((item) => {
                                const disabled =
                                    item.value === 'database' && !canConnect;
                                return (
                                    <button
                                        key={item.value}
                                        type="button"
                                        data-source={item.value}
                                        disabled={disabled}
                                        title={
                                            disabled
                                                ? `${databaseTypeLabel(databaseType)} 暂不支持直连数据库`
                                                : undefined
                                        }
                                        onClick={() => setSource(item.value)}
                                        className={cn(
                                            'flex flex-col items-start gap-1 rounded-md border p-3 text-left transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50',
                                            source === item.value &&
                                                'border-primary bg-accent ring-1 ring-primary'
                                        )}
                                    >
                                        <item.icon className="size-5 text-primary" />
                                        <span className="text-sm font-medium">
                                            {item.title}
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                            {item.description}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                        {source === 'sql' ? (
                            <div className="flex items-center gap-2">
                                <div
                                    className="flex h-9 flex-1 items-center truncate rounded-md border bg-muted/40 px-3 text-sm text-muted-foreground"
                                    data-testid="sql-file"
                                >
                                    {sqlFile
                                        ? `${sqlFile.name}（${Math.ceil(sqlFile.content.length / 1024)} KB）`
                                        : '请选择 .sql 文件'}
                                </div>
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => fileInput.current?.click()}
                                >
                                    选择 SQL 文件...
                                </Button>
                                <input
                                    ref={fileInput}
                                    type="file"
                                    accept=".sql,.ddl,.txt"
                                    className="hidden"
                                    data-testid="sql-file-input"
                                    onChange={(e) => {
                                        pickSqlFile(e.target.files?.[0]);
                                        e.target.value = '';
                                    }}
                                />
                            </div>
                        ) : source === 'database' ? (
                            <div className="text-xs text-muted-foreground">
                                创建后会弹出连接窗口，填写数据库地址、账号后读取表结构，连接会保存到项目里。
                            </div>
                        ) : null}
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <Label>保存位置</Label>
                        <div className="flex gap-2">
                            <div
                                className="flex h-9 flex-1 items-center truncate rounded-md border bg-muted/40 px-3 text-sm text-muted-foreground"
                                title={path}
                                data-testid="project-path"
                            >
                                {path ??
                                    '尚未选择，点击右侧按钮选择目录和文件名'}
                            </div>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={choosePath}
                                disabled={busy}
                            >
                                <FolderOpen className="mr-1.5 size-4" />
                                选择...
                            </Button>
                        </div>
                    </div>

                    {error ? (
                        <div className="whitespace-pre-wrap rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                            {error}
                        </div>
                    ) : null}
                </div>

                <DialogFooter>
                    <Button
                        type="button"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => onOpenChange(false)}
                    >
                        取消
                    </Button>
                    <Button type="button" disabled={!ready} onClick={submit}>
                        {busy ? '创建中...' : '创建项目'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
