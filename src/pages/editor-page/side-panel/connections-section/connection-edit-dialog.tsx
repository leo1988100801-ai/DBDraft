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
import type { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    directConnectDefaults,
    type DatabaseConnection,
} from '@/lib/desktop/desktop-bridge';
import {
    cleanIpcError,
    loadProfiles,
    looksLikeProduction,
    saveProfile,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';

export interface ConnectionEditDialogProps {
    open: boolean;
    databaseType: DatabaseType;
    /** Undefined creates a new connection */
    profile?: ConnectionProfile;
    onOpenChange: (open: boolean) => void;
    onSaved?: (profile: ConnectionProfile) => void;
}

const emptyConnection = (databaseType: DatabaseType): DatabaseConnection => {
    const defaults = directConnectDefaults[databaseType];
    return {
        name: '',
        host: '',
        port: defaults?.port,
        user: defaults?.user,
        database: defaults?.database,
        ssl: false,
    };
};

export const ConnectionEditDialog: React.FC<ConnectionEditDialogProps> = ({
    open,
    databaseType,
    profile,
    onOpenChange,
    onSaved,
}) => {
    const [connection, setConnection] = useState<DatabaseConnection>(() =>
        emptyConnection(databaseType)
    );
    const [password, setPassword] = useState('');
    const [remember, setRemember] = useState(false);
    const [canEncrypt, setCanEncrypt] = useState(false);
    const [testing, setTesting] = useState(false);
    const [status, setStatus] = useState<{ ok: boolean; message: string }>();

    useEffect(() => {
        if (!open) return;
        setStatus(undefined);
        desktopBridge
            ?.canEncryptSecrets?.()
            .then(setCanEncrypt)
            .catch(() => setCanEncrypt(false));
        if (!profile) {
            setConnection(emptyConnection(databaseType));
            setPassword('');
            setRemember(false);
            return;
        }
        setConnection({
            name: profile.name,
            host: profile.host,
            port: profile.port,
            user: profile.user,
            database: profile.database,
            ssl: profile.ssl,
        });
        setRemember(!!profile.encryptedPassword);
        setPassword('');
        if (profile.encryptedPassword && desktopBridge?.decryptSecret) {
            desktopBridge
                .decryptSecret(profile.encryptedPassword)
                .then((plain) => setPassword(plain ?? ''));
        }
    }, [open, profile, databaseType]);

    const update = (patch: Partial<DatabaseConnection>) =>
        setConnection((prev) => ({ ...prev, ...patch }));

    const name = connection.name?.trim() ?? '';
    const duplicate =
        !!name &&
        loadProfiles(databaseType).some(
            (p) =>
                p.id !== profile?.id &&
                p.name.trim().toLowerCase() === name.toLowerCase()
        );
    const canSave = !!name && !!connection.host?.trim() && !duplicate;

    const test = async () => {
        if (!desktopBridge) return;
        setTesting(true);
        setStatus(undefined);
        try {
            await desktopBridge.fetchMetadata({
                databaseType,
                connection: { ...connection, password },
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
        let encryptedPassword: string | undefined;
        if (remember && canEncrypt) {
            encryptedPassword =
                password && desktopBridge?.encryptSecret
                    ? ((await desktopBridge.encryptSecret(password)) ??
                      undefined)
                    : profile?.encryptedPassword;
        }
        const saved = saveProfile(databaseType, {
            id: profile?.id,
            name,
            host: connection.host.trim(),
            port: connection.port,
            user: connection.user?.trim(),
            database: connection.database?.trim(),
            ssl: connection.ssl,
            encryptedPassword,
        });
        onSaved?.(saved);
        onOpenChange(false);
    };

    const isProd = looksLikeProduction(name);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg" showClose>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        {profile ? '编辑连接' : '新建连接'}
                        {isProd ? (
                            <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-medium text-white">
                                生产环境
                            </span>
                        ) : null}
                    </DialogTitle>
                    <DialogDescription>
                        连接信息保存在项目文件里，密码不会写进项目文件。
                    </DialogDescription>
                </DialogHeader>

                <div className="grid grid-cols-[5rem_1fr] items-center gap-x-3 gap-y-2.5">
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

                    <Label htmlFor="conn-host">主机</Label>
                    <div className="grid grid-cols-[1fr_6rem] gap-2">
                        <Input
                            id="conn-host"
                            placeholder="域名或 IP"
                            value={connection.host}
                            onChange={(e) => update({ host: e.target.value })}
                        />
                        <Input
                            id="conn-port"
                            placeholder="端口"
                            value={connection.port ?? ''}
                            onChange={(e) => update({ port: e.target.value })}
                        />
                    </div>

                    <Label htmlFor="conn-user">用户名</Label>
                    <Input
                        id="conn-user"
                        value={connection.user ?? ''}
                        onChange={(e) => update({ user: e.target.value })}
                    />

                    <Label htmlFor="conn-password">密码</Label>
                    <Input
                        id="conn-password"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                    />

                    <Label htmlFor="conn-database">数据库</Label>
                    <Input
                        id="conn-database"
                        value={connection.database ?? ''}
                        onChange={(e) => update({ database: e.target.value })}
                    />

                    <span />
                    <div className="flex items-center gap-5 text-sm">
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
                                onCheckedChange={(v) => setRemember(v === true)}
                            />
                            记住密码（仅保存在本机）
                        </label>
                    </div>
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
