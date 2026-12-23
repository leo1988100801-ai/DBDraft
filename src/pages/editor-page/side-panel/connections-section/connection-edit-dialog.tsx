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
import { Spinner } from '@/components/spinner/spinner';
import { DatabaseType } from '@/lib/domain/database-type';
import { databaseTypeToLabelMap } from '@/lib/databases';
import { cn } from '@/lib/utils';
import {
    desktopBridge,
    directConnectDefaults,
    isFileDatabase,
    type ConnectionLocalStatus,
    type DatabaseConnection,
} from '@/lib/desktop/desktop-bridge';
import {
    cleanIpcError,
    loadProfiles,
    profileToConnection,
    saveGrants,
    savePassword,
    saveProfile,
    useCanEncrypt,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import {
    CONNECTION_ENVS,
    connectionEnvLabel,
    connectionEnvStyle,
    guessConnectionEnv,
    type ConnectionEnv,
} from '@/lib/desktop/connection-env';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import { useProject } from '@/lib/desktop/project/project-store';
import {
    DEFAULT_SAMPLE_ROWS,
    MAX_SAMPLE_ROWS,
    parseColumnList,
    parseSampleRows,
} from '@/lib/desktop/ai-connection-options';

export interface ConnectionEditDialogProps {
    open: boolean;
    databaseType: DatabaseType;
    /** Undefined creates a new connection */
    profile?: ConnectionProfile;
    /** Saved password and grants of the edited connection on this machine */
    localStatus?: ConnectionLocalStatus;
    onOpenChange: (open: boolean) => void;
    onSaved?: (profile: ConnectionProfile) => void;
}

const emptyConnection = (databaseType: DatabaseType): DatabaseConnection => {
    const defaults = directConnectDefaults[databaseType];
    return {
        name: '',
        host: '',
        port: defaults?.port || undefined,
        user: defaults?.user,
        database: defaults?.database,
        ssl: false,
    };
};

export const ConnectionEditDialog: React.FC<ConnectionEditDialogProps> = ({
    open,
    databaseType,
    profile,
    localStatus,
    onOpenChange,
    onSaved,
}) => {
    const inProject = !!useProject();
    const fileDb = isFileDatabase(databaseType);
    const hasPassword = !!localStatus?.hasPassword;
    const [connection, setConnection] = useState<DatabaseConnection>(() =>
        emptyConnection(databaseType)
    );
    const [password, setPassword] = useState('');
    const [remember, setRemember] = useState(false);
    // Until picked by hand, a new connection's environment follows its name.
    const [env, setEnv] = useState<ConnectionEnv>();
    const [readOnly, setReadOnly] = useState<boolean>();
    const [allowAi, setAllowAi] = useState(false);
    const [allowCli, setAllowCli] = useState(false);
    const [sendRows, setSendRows] = useState(false);
    const [sampleRows, setSampleRows] = useState(String(DEFAULT_SAMPLE_ROWS));
    const [excludeText, setExcludeText] = useState('');
    const [autoRun, setAutoRun] = useState(false);
    const canEncrypt = useCanEncrypt();
    const [testing, setTesting] = useState(false);
    const [status, setStatus] = useState<{ ok: boolean; message: string }>();

    useEffect(() => {
        if (!open) return;
        setStatus(undefined);
        setPassword('');
        if (!profile) {
            setConnection(emptyConnection(databaseType));
            setRemember(false);
            setEnv(undefined);
            setReadOnly(undefined);
            setAllowAi(false);
            setAllowCli(false);
            setSendRows(false);
            setSampleRows(String(DEFAULT_SAMPLE_ROWS));
            setExcludeText('');
            setAutoRun(false);
            return;
        }
        const saved = toProjectConnection(profile);
        setConnection({
            name: saved.name,
            host: saved.host,
            port: saved.port,
            user: saved.user,
            database: saved.database,
            ssl: saved.ssl,
        });
        setEnv(saved.env);
        setReadOnly(saved.readOnly);
        setRemember(hasPassword);
        setAllowAi(!!localStatus?.ai);
        setAllowCli(!!localStatus?.cli);
        const options = localStatus?.ai ? localStatus.aiOptions : undefined;
        setSendRows(!!options?.sampleRows);
        setSampleRows(String(options?.sampleRows || DEFAULT_SAMPLE_ROWS));
        setExcludeText(options?.excludeColumns.join(', ') ?? '');
        setAutoRun(!!options?.autoRun);
        // Only re-initialise when the dialog opens or switches connection.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, profile, databaseType]);

    const update = (patch: Partial<DatabaseConnection>) =>
        setConnection((prev) => ({ ...prev, ...patch }));

    const name = connection.name?.trim() ?? '';
    const effectiveEnv = env ?? guessConnectionEnv(name);
    const effectiveReadOnly = readOnly ?? effectiveEnv === 'prod';
    const duplicate =
        !!name &&
        loadProfiles(databaseType).some(
            (p) =>
                p.id !== profile?.id &&
                p.name.trim().toLowerCase() === name.toLowerCase()
        );
    const canSave = !!name && !!connection.host?.trim() && !duplicate;

    const pickEnv = (next: ConnectionEnv) => {
        setEnv(next);
        // Production starts read-only; leaving it keeps what was chosen.
        if (next === 'prod') setReadOnly(true);
    };

    const test = async () => {
        if (!desktopBridge) return;
        setTesting(true);
        setStatus(undefined);
        try {
            await desktopBridge.fetchMetadata({
                databaseType,
                connection: profile
                    ? {
                          ...profileToConnection(
                              databaseType,
                              profile,
                              password
                          ),
                          ...connection,
                      }
                    : { ...connection, password },
                query: 'SELECT 1',
            });
            setStatus({ ok: true, message: '连接成功' });
        } catch (error) {
            setStatus({
                ok: false,
                message: `连接失败：${cleanIpcError(error)}`,
            });
        } finally {
            setTesting(false);
        }
    };

    const save = async () => {
        if (!canSave) return;
        const saved = saveProfile(databaseType, {
            id: profile?.id,
            name,
            host: connection.host.trim(),
            port: connection.port,
            user: connection.user?.trim(),
            database: connection.database?.trim(),
            ssl: connection.ssl,
            env: effectiveEnv,
            readOnly: effectiveReadOnly,
        });
        if (!remember || !canEncrypt) {
            if (hasPassword) await savePassword(databaseType, saved.id, '');
        } else if (password) {
            await savePassword(databaseType, saved.id, password);
        }
        if (inProject) {
            await saveGrants(databaseType, saved, {
                ai: allowAi,
                cli: allowCli,
                aiOptions: {
                    sampleRows: sendRows ? parseSampleRows(sampleRows) : 0,
                    excludeColumns: parseColumnList(excludeText),
                    autoRun: autoRun && effectiveEnv !== 'prod',
                },
            });
        }
        onSaved?.(saved);
        onOpenChange(false);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg" showClose>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        {profile ? '编辑连接' : '新建连接'}
                        <span
                            className={cn(
                                'rounded px-1.5 py-0.5 text-[10px] font-medium',
                                connectionEnvStyle[effectiveEnv].badge
                            )}
                        >
                            {connectionEnvLabel[effectiveEnv]}
                        </span>
                    </DialogTitle>
                    <DialogDescription>
                        连接信息保存在项目文件里，密码和授权只保存在本机。
                    </DialogDescription>
                </DialogHeader>

                <div className="grid grid-cols-[5rem_1fr] items-center gap-x-3 gap-y-2.5">
                    <span className="text-sm font-medium">数据库类型</span>
                    <span
                        className="text-sm text-muted-foreground"
                        data-testid="conn-database-type"
                    >
                        {databaseTypeToLabelMap[databaseType]}
                        {inProject ? '（与项目一致）' : ''}
                    </span>

                    <Label htmlFor="conn-name">连接名称</Label>
                    <div>
                        <Input
                            id="conn-name"
                            autoFocus
                            placeholder="例如：开发 / 测试 / 生产"
                            value={connection.name ?? ''}
                            onChange={(e) => update({ name: e.target.value })}
                        />
                        {duplicate ? (
                            <div className="mt-1 text-xs text-red-600">
                                已有同名连接
                            </div>
                        ) : null}
                    </div>

                    <span className="text-sm font-medium">环境</span>
                    <div className="flex gap-1.5" role="radiogroup">
                        {CONNECTION_ENVS.map((value) => (
                            <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={effectiveEnv === value}
                                data-env={value}
                                className={cn(
                                    'h-7 rounded-md border px-3 text-xs',
                                    effectiveEnv === value
                                        ? connectionEnvStyle[value].badge
                                        : 'bg-background text-muted-foreground hover:bg-accent'
                                )}
                                onClick={() => pickEnv(value)}
                            >
                                {connectionEnvLabel[value]}
                            </button>
                        ))}
                    </div>

                    {fileDb ? (
                        <>
                            <Label htmlFor="conn-host">数据库文件</Label>
                            <div className="flex gap-2">
                                <Input
                                    id="conn-host"
                                    placeholder="SQLite 数据库文件的完整路径"
                                    value={connection.host}
                                    onChange={(e) =>
                                        update({ host: e.target.value })
                                    }
                                />
                                <Button
                                    type="button"
                                    variant="outline"
                                    data-testid="conn-choose-file"
                                    disabled={!desktopBridge?.chooseSqliteFile}
                                    onClick={async () => {
                                        const file =
                                            await desktopBridge?.chooseSqliteFile?.();
                                        if (file) update({ host: file });
                                    }}
                                >
                                    选择…
                                </Button>
                            </div>
                        </>
                    ) : (
                        <>
                            <Label htmlFor="conn-host">主机</Label>
                            <div className="grid grid-cols-[1fr_6rem] gap-2">
                                <Input
                                    id="conn-host"
                                    placeholder={
                                        databaseType === DatabaseType.SQL_SERVER
                                            ? '域名或 IP；命名实例写 主机\\实例名'
                                            : databaseType ===
                                                DatabaseType.ORACLE
                                              ? '域名或 IP；也可以填以“(”开头的完整连接描述符'
                                              : '域名或 IP'
                                    }
                                    value={connection.host}
                                    onChange={(e) =>
                                        update({ host: e.target.value })
                                    }
                                />
                                <Input
                                    id="conn-port"
                                    placeholder="端口"
                                    value={connection.port ?? ''}
                                    onChange={(e) =>
                                        update({ port: e.target.value })
                                    }
                                />
                            </div>

                            <Label htmlFor="conn-user">用户名</Label>
                            <Input
                                id="conn-user"
                                value={connection.user ?? ''}
                                onChange={(e) =>
                                    update({ user: e.target.value })
                                }
                            />

                            <Label htmlFor="conn-password">密码</Label>
                            <Input
                                id="conn-password"
                                type="password"
                                placeholder={
                                    hasPassword && remember
                                        ? '已保存，留空则不修改'
                                        : undefined
                                }
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                            />

                            <Label htmlFor="conn-database">
                                {databaseType === DatabaseType.ORACLE
                                    ? '服务名'
                                    : '数据库'}
                            </Label>
                            <Input
                                id="conn-database"
                                placeholder={
                                    databaseType === DatabaseType.ORACLE
                                        ? '如 ORCLPDB1、FREEPDB1（不是 SID）'
                                        : undefined
                                }
                                value={connection.database ?? ''}
                                onChange={(e) =>
                                    update({ database: e.target.value })
                                }
                            />
                        </>
                    )}

                    <span />
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                        {fileDb ? null : (
                            <>
                                <label className="flex items-center gap-2">
                                    <Checkbox
                                        checked={!!connection.ssl}
                                        onCheckedChange={(v) =>
                                            update({ ssl: v === true })
                                        }
                                    />
                                    使用 SSL
                                </label>
                                <label
                                    className="flex items-center gap-2"
                                    title={
                                        canEncrypt
                                            ? undefined
                                            : '系统加密不可用，无法记住密码'
                                    }
                                >
                                    <Checkbox
                                        checked={remember && canEncrypt}
                                        disabled={!canEncrypt}
                                        onCheckedChange={(v) =>
                                            setRemember(v === true)
                                        }
                                    />
                                    记住密码（仅保存在本机）
                                </label>
                            </>
                        )}
                        <label
                            className="flex items-center gap-2"
                            title="只读连接上只能执行查询，写语句和 DDL 会被拦截"
                        >
                            <Checkbox
                                data-testid="conn-read-only"
                                checked={effectiveReadOnly}
                                onCheckedChange={(v) => setReadOnly(v === true)}
                            />
                            只读
                        </label>
                    </div>

                    {inProject ? (
                        <>
                            <span className="self-start pt-0.5 text-sm font-medium">
                                本机授权
                            </span>
                            <div className="flex flex-col gap-1.5 text-sm">
                                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                                    <label className="flex items-center gap-2">
                                        <Checkbox
                                            data-testid="conn-allow-ai"
                                            checked={allowAi}
                                            onCheckedChange={(v) =>
                                                setAllowAi(v === true)
                                            }
                                        />
                                        允许 AI 使用
                                    </label>
                                    <label className="flex items-center gap-2">
                                        <Checkbox
                                            data-testid="conn-allow-cli"
                                            checked={allowCli}
                                            onCheckedChange={(v) =>
                                                setAllowCli(v === true)
                                            }
                                        />
                                        允许命令行使用
                                    </label>
                                </div>
                                {allowAi ? (
                                    <div
                                        className="flex flex-col gap-1.5 rounded-md border bg-muted/40 p-2"
                                        data-testid="conn-ai-options"
                                    >
                                        <label className="flex items-center gap-2">
                                            <Checkbox
                                                data-testid="conn-ai-send-rows"
                                                checked={sendRows}
                                                onCheckedChange={(v) =>
                                                    setSendRows(v === true)
                                                }
                                            />
                                            查询结果发给 AI 时带前
                                            <Input
                                                className="h-6 w-14 px-1.5 text-xs"
                                                type="number"
                                                min={1}
                                                max={MAX_SAMPLE_ROWS}
                                                disabled={!sendRows}
                                                aria-label="样本行数"
                                                data-testid="conn-ai-sample-rows"
                                                value={sampleRows}
                                                onChange={(e) =>
                                                    setSampleRows(
                                                        e.target.value
                                                    )
                                                }
                                                onBlur={() =>
                                                    setSampleRows(
                                                        String(
                                                            parseSampleRows(
                                                                sampleRows
                                                            )
                                                        )
                                                    )
                                                }
                                            />
                                            行
                                        </label>
                                        {sendRows ? (
                                            <div className="flex items-center gap-2 pl-6">
                                                <span className="shrink-0 text-xs">
                                                    不发送的列
                                                </span>
                                                <Input
                                                    className="h-6 text-xs"
                                                    placeholder="如 phone, *id_card*, password（* 为通配）"
                                                    data-testid="conn-ai-exclude"
                                                    value={excludeText}
                                                    onChange={(e) =>
                                                        setExcludeText(
                                                            e.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                        ) : null}
                                        <div className="pl-6 text-xs text-muted-foreground">
                                            {sendRows
                                                ? '列名、行数和报错之外，还会把前几行发给模型；不发送的列只发列名。'
                                                : '默认只把列名、行数和报错发给模型，不发送任何行数据。'}
                                        </div>
                                        {effectiveEnv === 'prod' ? null : (
                                            <label
                                                className="flex items-center gap-2"
                                                title="AI 提交的只读查询不用点确认，直接执行；写语句仍要确认"
                                            >
                                                <Checkbox
                                                    data-testid="conn-ai-auto-run"
                                                    checked={autoRun}
                                                    onCheckedChange={(v) =>
                                                        setAutoRun(v === true)
                                                    }
                                                />
                                                只读查询自动执行（写语句仍要确认）
                                            </label>
                                        )}
                                    </div>
                                ) : null}
                                <div className="text-xs text-muted-foreground">
                                    只保存在本机，不写进项目文件，别人打开项目需要自己授权。
                                    {effectiveEnv === 'prod'
                                        ? '生产连接即使授权，也只能执行只读查询。'
                                        : ''}
                                </div>
                                {localStatus?.stale ? (
                                    <div className="text-xs text-amber-600">
                                        项目文件里的连接地址、环境或只读设置被改过，之前的授权已失效，需要重新勾选。
                                    </div>
                                ) : null}
                            </div>
                        </>
                    ) : null}
                </div>

                {status ? (
                    <div
                        className={
                            status.ok
                                ? 'text-sm text-green-600'
                                : 'whitespace-pre-wrap break-all text-sm text-red-600'
                        }
                    >
                        {status.message}
                    </div>
                ) : null}

                <DialogFooter className="sm:justify-between">
                    <Button
                        type="button"
                        variant="outline"
                        disabled={testing || !connection.host?.trim()}
                        onClick={test}
                    >
                        {testing ? <Spinner size="small" /> : '测试连接'}
                    </Button>
                    <div className="flex gap-2">
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={() => onOpenChange(false)}
                        >
                            取消
                        </Button>
                        <Button
                            type="button"
                            disabled={!canSave}
                            onClick={save}
                        >
                            保存
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
