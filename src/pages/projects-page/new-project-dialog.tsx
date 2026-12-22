import React, { useEffect, useMemo, useRef, useState } from 'react';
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
    isFileDatabase,
    supportsDirectConnect,
} from '@/lib/desktop/desktop-bridge';
import { cn } from '@/lib/utils';
import { PROJECT_EXT } from '@/lib/brand';
import { Database, FileCode2, FilePlus2, FolderOpen } from 'lucide-react';
import { Checkbox } from '@/components/checkbox/checkbox';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import {
    toProjectConnection,
    type ProjectAiSettings,
} from '@/lib/desktop/project/project-file';
import {
    loadLocalProfiles,
    useConnectionStatus,
} from '@/lib/desktop/connection-profiles';
import {
    connectionEnvLabel,
    connectionEnvStyle,
} from '@/lib/desktop/connection-env';
import {
    isAiSupported,
    openAiSettingsDialog,
    useAiSettings,
} from '@/lib/ai/ai-settings-store';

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
        title: '从连接新建',
        description: '选择或新建数据库连接，读取库的表结构',
        icon: Database,
    },
];

const NEW_CONNECTION = '__new__';

export interface NewProjectValues {
    name: string;
    databaseType: DatabaseType;
    path: string;
    source: ProjectSource;
    sqlContent?: string;
    ai?: ProjectAiSettings;
    localConnectionId?: string;
}

export interface NewProjectDialogProps {
    open: boolean;
    /** Creation method selected when the dialog opens */
    initialSource?: ProjectSource;
    onOpenChange: (open: boolean) => void;
    onCreate: (values: NewProjectValues) => Promise<void>;
}

export const NewProjectDialog: React.FC<NewProjectDialogProps> = ({
    open,
    initialSource = 'blank',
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
    const [localId, setLocalId] = useState(NEW_CONNECTION);
    const [path, setPath] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const fileInput = useRef<HTMLInputElement>(null);
    const { settings } = useAiSettings();
    const aiModels = settings?.models ?? [];
    const [aiEnabled, setAiEnabled] = useState(false);
    const [aiModelId, setAiModelId] = useState<string>();
    const aiModel =
        aiModels.find((m) => m.id === aiModelId) ??
        aiModels.find((m) => m.id === settings?.defaultModelId) ??
        aiModels[0];

    useEffect(() => {
        if (!open) return;
        setAiEnabled(aiModels.length > 0);
        setAiModelId(undefined);
        // Defaults are taken once per opening.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    useEffect(() => {
        if (!open) return;
        setName('');
        setPath(undefined);
        setSource(initialSource);
        setSqlFile(undefined);
        setLocalId(NEW_CONNECTION);
        setError(undefined);
        setBusy(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const canConnect = supportsDirectConnect(databaseType);
    useEffect(() => {
        if (source === 'database' && !canConnect) setSource('blank');
    }, [source, canConnect]);

    const localProfiles = useMemo(
        () => (open && canConnect ? loadLocalProfiles(databaseType) : []),
        [open, canConnect, databaseType]
    );
    const localStatus = useConnectionStatus(databaseType, localProfiles);
    const local = localProfiles.find((p) => p.id === localId);
    useEffect(() => {
        if (localId !== NEW_CONNECTION && !local) setLocalId(NEW_CONNECTION);
    }, [localId, local]);

    const pickLocal = (id: string) => {
        setLocalId(id);
        const picked = localProfiles.find((p) => p.id === id);
        if (picked && !name.trim()) setName(picked.database || picked.name);
    };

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
                localConnectionId:
                    source === 'database' && local ? local.id : undefined,
                ai: isAiSupported()
                    ? {
                          enabled: aiEnabled,
                          ...(aiEnabled && aiModel
                              ? {
                                    preferredModel: {
                                        vendor: aiModel.vendor,
                                        model: aiModel.model,
                                    },
                                }
                              : {}),
                      }
                    : undefined,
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
                            <div className="flex flex-col gap-1.5">
                                <div className="flex items-center gap-2 text-sm">
                                    <span className="shrink-0 text-muted-foreground">
                                        使用连接
                                    </span>
                                    <Select
                                        value={localId}
                                        onValueChange={pickLocal}
                                    >
                                        <SelectTrigger
                                            className="h-8"
                                            data-testid="new-project-connection"
                                        >
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value={NEW_CONNECTION}>
                                                创建后新建连接
                                            </SelectItem>
                                            {localProfiles.map((p) => {
                                                const env =
                                                    toProjectConnection(p).env;
                                                return (
                                                    <SelectItem
                                                        key={p.id}
                                                        value={p.id}
                                                    >
                                                        <span className="flex items-center gap-2">
                                                            {p.name}
                                                            <span
                                                                className={cn(
                                                                    'rounded px-1 text-[10px]',
                                                                    connectionEnvStyle[
                                                                        env
                                                                    ].badge
                                                                )}
                                                            >
                                                                {
                                                                    connectionEnvLabel[
                                                                        env
                                                                    ]
                                                                }
                                                            </span>
                                                            <span className="text-xs text-muted-foreground">
                                                                {p.host}
                                                                {p.database
                                                                    ? `/${p.database}`
                                                                    : ''}
                                                            </span>
                                                        </span>
                                                    </SelectItem>
                                                );
                                            })}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="text-xs text-muted-foreground">
                                    {isFileDatabase(databaseType)
                                        ? local
                                            ? '创建后自动读取这个文件的表结构，确认后点“导入”。连接会加入项目。'
                                            : '创建后会弹出连接窗口，选择 SQLite 数据库文件后读取表结构，连接会保存到项目里。'
                                        : !local
                                          ? localProfiles.length
                                              ? '可以选择本机保存过的连接；或创建后在弹出的窗口里填写地址、账号，连接会保存到项目里。'
                                              : '创建后会弹出连接窗口，填写数据库地址、账号后读取表结构，连接会保存到项目里。'
                                          : localStatus[local.id]?.hasPassword
                                            ? '创建后自动读取这个库的表结构，确认后点“导入”。连接和已保存的密码会一起加入项目。'
                                            : '这个连接没有保存密码，创建后在弹出的窗口里填写密码再读取。'}
                                </div>
                            </div>
                        ) : null}
                    </div>

                    {isAiSupported() ? (
                        <div className="flex flex-col gap-2 rounded-md border p-3">
                            <label className="flex items-center gap-2 text-sm font-medium">
                                <Checkbox
                                    checked={aiEnabled}
                                    onCheckedChange={(v) =>
                                        setAiEnabled(v === true)
                                    }
                                    data-testid="new-project-ai"
                                />
                                开启 AI 助手
                                <span className="text-xs font-normal text-muted-foreground">
                                    不开启则本项目不会调用任何模型
                                </span>
                            </label>
                            {aiEnabled ? (
                                aiModels.length ? (
                                    <div className="flex items-center gap-2 text-sm">
                                        <span className="shrink-0 text-muted-foreground">
                                            偏好模型
                                        </span>
                                        <Select
                                            value={aiModel?.id}
                                            onValueChange={setAiModelId}
                                        >
                                            <SelectTrigger className="h-8">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {aiModels.map((m) => (
                                                    <SelectItem
                                                        key={m.id}
                                                        value={m.id}
                                                    >
                                                        {m.name}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                ) : (
                                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                        本机还没有配置模型，API Key
                                        只保存在本机、不写入项目文件。
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            className="h-7"
                                            onClick={openAiSettingsDialog}
                                        >
                                            去配置模型
                                        </Button>
                                    </div>
                                )
                            ) : null}
                        </div>
                    ) : null}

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
