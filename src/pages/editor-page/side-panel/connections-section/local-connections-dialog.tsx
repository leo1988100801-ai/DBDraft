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
import { Checkbox } from '@/components/checkbox/checkbox';
import { cn } from '@/lib/utils';
import type { DatabaseType } from '@/lib/domain/database-type';
import { databaseTypeToLabelMap } from '@/lib/databases';
import {
    addLocalProfilesToProject,
    localConnectionRef,
    markLocalProfilesOffered,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import {
    connectionEnvLabel,
    connectionEnvStyle,
} from '@/lib/desktop/connection-env';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import { toProjectConnection } from '@/lib/desktop/project/project-file';

export interface LocalConnectionsDialogProps {
    open: boolean;
    databaseType: DatabaseType;
    candidates: ConnectionProfile[];
    onOpenChange: (open: boolean) => void;
}

const describe = (p: ConnectionProfile) =>
    `${p.host}${p.port ? `:${p.port}` : ''}${p.database ? ` / ${p.database}` : ''}${
        p.user ? `（${p.user}）` : ''
    }`;

/** Offers the connections saved on this machine to the open project. */
export const LocalConnectionsDialog: React.FC<LocalConnectionsDialogProps> = ({
    open,
    databaseType,
    candidates,
    onOpenChange,
}) => {
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [withPassword, setWithPassword] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!open) return;
        setSelected(new Set(candidates.map((p) => p.id)));
        const bridge = desktopBridge?.connections;
        if (!bridge || !candidates.length) return;
        const scope = localConnectionRef(databaseType, '').scope;
        bridge
            .status(
                scope,
                candidates.map((p) => {
                    const c = toProjectConnection(p);
                    return { ...c, id: p.id };
                })
            )
            .then((status) =>
                setWithPassword(
                    new Set(
                        Object.entries(status)
                            .filter(([, s]) => s.hasPassword)
                            .map(([id]) => id)
                    )
                )
            )
            .catch(() => setWithPassword(new Set()));
    }, [open, candidates, databaseType]);

    const toggle = (id: string, on: boolean) =>
        setSelected((prev) => {
            const next = new Set(prev);
            if (on) next.add(id);
            else next.delete(id);
            return next;
        });

    const add = async () => {
        setBusy(true);
        try {
            await addLocalProfilesToProject(
                databaseType,
                candidates.filter((p) => selected.has(p.id))
            );
            markLocalProfilesOffered(candidates.map((p) => p.id));
            onOpenChange(false);
        } finally {
            setBusy(false);
        }
    };

    const skip = () => {
        markLocalProfilesOffered(candidates.map((p) => p.id));
        onOpenChange(false);
    };

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => (next ? onOpenChange(true) : skip())}
        >
            <DialogContent className="max-w-lg" showClose>
                <DialogHeader>
                    <DialogTitle>加入本机已保存的连接</DialogTitle>
                    <DialogDescription>
                        本机保存过 {candidates.length} 个
                        {databaseTypeToLabelMap[databaseType]}
                        连接，项目里还没有。加入后连接信息写进项目文件，已保存的密码一起带过来，不用重填。
                    </DialogDescription>
                </DialogHeader>
                <div
                    className="flex max-h-72 flex-col gap-1.5 overflow-y-auto"
                    data-testid="local-connections-list"
                >
                    {candidates.map((p) => {
                        const c = toProjectConnection(p);
                        return (
                            <label
                                key={p.id}
                                data-local-connection={p.name}
                                className={cn(
                                    'flex cursor-pointer items-start gap-2 rounded-md border p-2',
                                    connectionEnvStyle[c.env].border
                                )}
                            >
                                <Checkbox
                                    className="mt-0.5"
                                    checked={selected.has(p.id)}
                                    onCheckedChange={(v) =>
                                        toggle(p.id, v === true)
                                    }
                                />
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                        <span className="truncate text-sm font-medium">
                                            {p.name}
                                        </span>
                                        <span
                                            className={cn(
                                                'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                                                connectionEnvStyle[c.env].badge
                                            )}
                                        >
                                            {connectionEnvLabel[c.env]}
                                        </span>
                                        {withPassword.has(p.id) ? (
                                            <span className="text-[10px] text-muted-foreground">
                                                已保存密码
                                            </span>
                                        ) : null}
                                    </div>
                                    <div className="truncate text-xs text-muted-foreground">
                                        {describe(p)}
                                    </div>
                                </div>
                            </label>
                        );
                    })}
                </div>
                <div className="text-xs text-muted-foreground">
                    环境按连接名称推断，加入后可在连接设置里修改。“允许 AI
                    使用”“允许命令行使用”需要加入后单独勾选。
                </div>
                <DialogFooter>
                    <Button type="button" variant="secondary" onClick={skip}>
                        暂不加入
                    </Button>
                    <Button
                        type="button"
                        disabled={busy || selected.size === 0}
                        onClick={add}
                    >
                        加入项目（{selected.size}）
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
