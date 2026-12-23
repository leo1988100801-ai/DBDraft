import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Checkbox } from '@/components/checkbox/checkbox';
import { Spinner } from '@/components/spinner/spinner';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    directConnectDefaults,
    isFileDatabase,
    type DatabaseConnection,
} from '@/lib/desktop/desktop-bridge';
import {
    deleteProfile,
    getLastUsedProfileId,
    hasSavedPassword,
    isProductionProfile,
    loadProfiles,
    looksLikeProduction,
    profileToConnection,
    savePassword,
    saveProfile,
    setLastUsedProfileId,
    takeAutoConnect,
    useCanEncrypt,
    useConnectionStatus,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import {
    fixMetadataJson,
    isStringMetadataJson,
} from '@/lib/data/import-metadata/utils';

const NEW_PROFILE = '__new__';

const labels = {
    zh: {
        title: '直连数据库读取表结构',
        profile: '已保存的连接',
        newProfile: '新建连接',
        name: '连接名称（如 dev / uat / prod）',
        save: '保存连接',
        remove: '删除这个连接',
        host: '主机',
        hostInstance: '主机（命名实例写 主机\\实例名）',
        hostDescriptor: '主机（也可以填以“(”开头的完整连接描述符）',
        serviceName: '服务名（如 ORCLPDB1，不是 SID）',
        file: 'SQLite 数据库文件的完整路径',
        chooseFile: '选择…',
        fileHint: '只读取表结构，不修改文件。',
        port: '端口',
        user: '用户名',
        password: '密码',
        database: '数据库',
        ssl: '使用 SSL / HTTPS',
        remember: '记住密码',
        rememberUnavailable: '系统加密不可用，无法保存密码',
        connect: '连接并读取',
        success: '读取成功，可以点击"导入"',
        failed: '读取失败：',
        hint: '密码不会保存。',
        hintRemember:
            '密码用系统加密（Windows DPAPI）保存在本机，只有当前用户能解密。',
        savedPassword: '已保存，留空则不修改',
        nameRequired: '请先填写连接名称',
        saved: (name: string) => `已保存连接「${name}」`,
        removed: (name: string) => `已删除连接「${name}」`,
        prod: '生产环境',
    },
    en: {
        title: 'Read schema from a live database',
        profile: 'Saved connections',
        newProfile: 'New connection',
        name: 'Connection name (e.g. dev / uat / prod)',
        save: 'Save connection',
        remove: 'Delete this connection',
        host: 'Host',
        hostInstance: 'Host (named instance: host\\instance)',
        hostDescriptor: 'Host (or a full connect descriptor starting with "(")',
        serviceName: 'Service name (e.g. ORCLPDB1, not a SID)',
        file: 'Full path of the SQLite database file',
        chooseFile: 'Browse…',
        fileHint: 'Only the schema is read; the file is not modified.',
        port: 'Port',
        user: 'User',
        password: 'Password',
        database: 'Database',
        ssl: 'Use SSL / HTTPS',
        remember: 'Remember password',
        rememberUnavailable:
            'OS encryption unavailable; passwords cannot be saved',
        connect: 'Connect & read',
        success: 'Schema loaded, click "Import"',
        failed: 'Failed: ',
        hint: 'The password is never saved.',
        hintRemember:
            'The password is encrypted with the OS keychain and stored on this machine only.',
        savedPassword: 'Saved; leave empty to keep it',
        nameRequired: 'Enter a connection name first',
        saved: (name: string) => `Saved "${name}"`,
        removed: (name: string) => `Deleted "${name}"`,
        prod: 'production',
    },
};

const legacyKey = (databaseType: DatabaseType) =>
    `chartdb-desktop-connection-${databaseType}`;

const defaultConnection = (databaseType: DatabaseType): DatabaseConnection => {
    const defaults = directConnectDefaults[databaseType];
    const initial: DatabaseConnection = {
        name: '',
        host: isFileDatabase(databaseType) ? '' : 'localhost',
        port: defaults?.port || undefined,
        user: defaults?.user,
        database: defaults?.database,
        ssl: false,
    };
    try {
        const saved = localStorage.getItem(legacyKey(databaseType));
        return saved ? { ...initial, ...JSON.parse(saved), name: '' } : initial;
    } catch {
        return initial;
    }
};

export interface DirectConnectProps {
    databaseType: DatabaseType;
    query: string;
    onResult: (
        metadataJson: string,
        connection: DatabaseConnection
    ) => void | Promise<void>;
    title?: string;
    successMessage?: string;
}

export const DirectConnect: React.FC<DirectConnectProps> = ({
    databaseType,
    query,
    onResult,
    title,
    successMessage,
}) => {
    const { i18n } = useTranslation();
    const text = i18n.resolvedLanguage?.startsWith('zh')
        ? labels.zh
        : labels.en;
    const [profiles, setProfiles] = useState<ConnectionProfile[]>(() =>
        loadProfiles(databaseType)
    );
    const [selectedId, setSelectedId] = useState<string>(NEW_PROFILE);
    const [connection, setConnection] = useState<DatabaseConnection>(() =>
        defaultConnection(databaseType)
    );
    const [password, setPassword] = useState('');
    const [remember, setRemember] = useState(false);
    const canEncrypt = useCanEncrypt();
    const [loading, setLoading] = useState(false);
    const [status, setStatus] = useState<{ ok: boolean; message: string }>();
    const fileDb = isFileDatabase(databaseType);
    const saved = useConnectionStatus(databaseType, profiles);
    const selected = profiles.find((p) => p.id === selectedId);
    const hasPassword = !!selected && !!saved[selected.id]?.hasPassword;

    const update = useCallback(
        (patch: Partial<DatabaseConnection>) =>
            setConnection((prev) => ({ ...prev, ...patch })),
        []
    );

    const selectProfile = useCallback(
        async (id: string) => {
            setStatus(undefined);
            setSelectedId(id);
            const profile = loadProfiles(databaseType).find((p) => p.id === id);
            if (!profile) {
                // Keep the current fields so a new connection can start from them.
                update({ name: '' });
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
            setPassword('');
            setRemember(await hasSavedPassword(databaseType, profile));
        },
        [databaseType, update]
    );

    const [autoConnect, setAutoConnect] = useState<string>();

    useEffect(() => {
        const list = loadProfiles(databaseType);
        setProfiles(list);
        const last = getLastUsedProfileId(databaseType);
        if (last && list.some((p) => p.id === last)) {
            selectProfile(last).then(() => {
                if (takeAutoConnect(last)) setAutoConnect(last);
            });
        } else {
            setSelectedId(NEW_PROFILE);
            setConnection(defaultConnection(databaseType));
            setPassword('');
            setRemember(false);
        }
    }, [databaseType, selectProfile]);

    const persistProfile = useCallback(async () => {
        const name = connection.name?.trim();
        if (!name) return null;
        const saved = saveProfile(databaseType, {
            id: selectedId === NEW_PROFILE ? undefined : selectedId,
            name,
            host: connection.host,
            port: connection.port,
            user: connection.user,
            database: connection.database,
            ssl: connection.ssl,
        });
        if (!remember || !canEncrypt) {
            if (hasPassword) await savePassword(databaseType, saved.id, '');
        } else if (password) {
            await savePassword(databaseType, saved.id, password);
        }
        setProfiles(loadProfiles(databaseType));
        setSelectedId(saved.id);
        setLastUsedProfileId(databaseType, saved.id);
        return saved;
    }, [
        connection,
        remember,
        canEncrypt,
        hasPassword,
        password,
        databaseType,
        selectedId,
    ]);

    const save = useCallback(async () => {
        if (!connection.name?.trim()) {
            setStatus({ ok: false, message: text.nameRequired });
            return;
        }
        const saved = await persistProfile();
        if (saved) setStatus({ ok: true, message: text.saved(saved.name) });
    }, [connection.name, persistProfile, text]);

    const remove = useCallback(() => {
        const profile = profiles.find((p) => p.id === selectedId);
        if (!profile) return;
        void deleteProfile(databaseType, profile.id);
        setProfiles(loadProfiles(databaseType));
        setSelectedId(NEW_PROFILE);
        setRemember(false);
        setStatus({ ok: true, message: text.removed(profile.name) });
    }, [profiles, selectedId, databaseType, text]);

    const connect = useCallback(async () => {
        if (!desktopBridge || !query) return;
        setLoading(true);
        setStatus(undefined);
        try {
            let profile: ConnectionProfile | null = null;
            if (selectedId !== NEW_PROFILE || connection.name?.trim()) {
                profile = await persistProfile();
            } else {
                localStorage.setItem(
                    legacyKey(databaseType),
                    JSON.stringify({ ...connection, name: undefined })
                );
            }
            const target = profile
                ? profileToConnection(databaseType, profile, password)
                : { ...connection, password };
            const raw = await desktopBridge.fetchMetadata({
                databaseType,
                connection: target,
                query,
            });
            await onResult(
                isStringMetadataJson(raw) ? raw : fixMetadataJson(raw),
                target
            );
            setStatus({ ok: true, message: successMessage ?? text.success });
        } catch (error) {
            const message = (error as Error)?.message ?? String(error);
            setStatus({
                ok: false,
                message:
                    text.failed +
                    message.replace(
                        /^Error invoking remote method '[^']+': (Error: )?/,
                        ''
                    ),
            });
        } finally {
            setLoading(false);
        }
    }, [
        connection,
        password,
        databaseType,
        query,
        onResult,
        text,
        successMessage,
        selectedId,
        persistProfile,
    ]);

    // A project just created from a saved connection reads it right away.
    useEffect(() => {
        if (!autoConnect || !query || loading) return;
        if (selectedId !== autoConnect || !connection.host) return;
        setAutoConnect(undefined);
        void connect();
    }, [autoConnect, query, loading, selectedId, connection.host, connect]);

    const isProd = selected
        ? isProductionProfile(selected)
        : looksLikeProduction(connection.name);

    return (
        <div
            className={
                isProd
                    ? 'flex flex-col gap-2 rounded-md border border-red-400 bg-background p-2'
                    : 'flex flex-col gap-2 rounded-md border bg-background p-2'
            }
        >
            <div className="flex items-center gap-2 text-sm font-semibold">
                {title ?? text.title}
                {isProd ? (
                    <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-medium text-white">
                        {text.prod}
                    </span>
                ) : null}
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] gap-2">
                <Select value={selectedId} onValueChange={selectProfile}>
                    <SelectTrigger
                        className="h-8"
                        aria-label={text.profile}
                        title={text.profile}
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={NEW_PROFILE}>
                            {text.newProfile}
                        </SelectItem>
                        {profiles.map((profile) => (
                            <SelectItem key={profile.id} value={profile.id}>
                                {profile.name}
                                <span className="ml-2 text-xs text-muted-foreground">
                                    {profile.host}
                                    {profile.database
                                        ? `/${profile.database}`
                                        : ''}
                                </span>
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Input
                    className="h-8"
                    placeholder={text.name}
                    value={connection.name ?? ''}
                    onChange={(e) => update({ name: e.target.value })}
                />
                <Button
                    type="button"
                    variant="outline"
                    className="size-8 p-0"
                    title={text.save}
                    aria-label={text.save}
                    onClick={save}
                >
                    <Save className="size-4" />
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    className="size-8 p-0 text-muted-foreground hover:text-red-700"
                    title={text.remove}
                    aria-label={text.remove}
                    disabled={selectedId === NEW_PROFILE}
                    onClick={remove}
                >
                    <Trash2 className="size-4" />
                </Button>
            </div>
            {fileDb ? (
                <div className="flex gap-2">
                    <Input
                        className="h-8"
                        placeholder={text.file}
                        data-testid="direct-connect-file"
                        value={connection.host}
                        onChange={(e) => update({ host: e.target.value })}
                    />
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8"
                        disabled={!desktopBridge?.chooseSqliteFile}
                        onClick={async () => {
                            const file =
                                await desktopBridge?.chooseSqliteFile?.();
                            if (file) update({ host: file });
                        }}
                    >
                        {text.chooseFile}
                    </Button>
                </div>
            ) : (
                <>
                    <div className="grid grid-cols-[1fr_6rem] gap-2">
                        <Input
                            className="h-8"
                            placeholder={
                                databaseType === DatabaseType.SQL_SERVER
                                    ? text.hostInstance
                                    : databaseType === DatabaseType.ORACLE
                                      ? text.hostDescriptor
                                      : text.host
                            }
                            value={connection.host}
                            onChange={(e) => update({ host: e.target.value })}
                        />
                        <Input
                            className="h-8"
                            placeholder={text.port}
                            value={connection.port ?? ''}
                            onChange={(e) => update({ port: e.target.value })}
                        />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <Input
                            className="h-8"
                            placeholder={text.user}
                            value={connection.user ?? ''}
                            onChange={(e) => update({ user: e.target.value })}
                        />
                        <Input
                            className="h-8"
                            type="password"
                            placeholder={
                                hasPassword && remember
                                    ? text.savedPassword
                                    : text.password
                            }
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                        />
                    </div>
                    <Input
                        className="h-8"
                        placeholder={
                            databaseType === DatabaseType.ORACLE
                                ? text.serviceName
                                : text.database
                        }
                        value={connection.database ?? ''}
                        onChange={(e) => update({ database: e.target.value })}
                    />
                </>
            )}
            <div className="flex items-center justify-between gap-2">
                <div className={fileDb ? 'hidden' : 'flex items-center gap-4'}>
                    <label className="flex items-center gap-2 text-xs">
                        <Checkbox
                            checked={!!connection.ssl}
                            onCheckedChange={(checked) =>
                                update({ ssl: checked === true })
                            }
                        />
                        {text.ssl}
                    </label>
                    <label
                        className="flex items-center gap-2 text-xs"
                        title={
                            canEncrypt ? undefined : text.rememberUnavailable
                        }
                    >
                        <Checkbox
                            checked={remember && canEncrypt}
                            disabled={!canEncrypt}
                            onCheckedChange={(checked) =>
                                setRemember(checked === true)
                            }
                        />
                        {text.remember}
                    </label>
                </div>
                <Button
                    type="button"
                    size="sm"
                    disabled={loading || !query || !connection.host}
                    onClick={connect}
                >
                    {loading ? <Spinner size="small" /> : text.connect}
                </Button>
            </div>
            {status ? (
                <div
                    className={
                        status.ok
                            ? 'text-xs text-green-600'
                            : 'break-all text-xs text-red-600'
                    }
                >
                    {status.message}
                </div>
            ) : (
                <div className="text-xs text-muted-foreground">
                    {fileDb
                        ? text.fileHint
                        : remember && canEncrypt
                          ? text.hintRemember
                          : text.hint}
                </div>
            )}
        </div>
    );
};
