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
import { Checkbox } from '@/components/checkbox/checkbox';
import {
    cleanIpcError,
    useCanEncrypt,
} from '@/lib/desktop/connection-profiles';
import {
    cancelPassword,
    submitPassword,
    usePasswordRequest,
} from '@/lib/desktop/password-prompt';

/** 执行查询等操作前，连接没有密码可用或密码被拒绝时弹出。 */
export const PasswordPromptDialog: React.FC = () => {
    const request = usePasswordRequest();
    const canEncrypt = useCanEncrypt();
    const [password, setPassword] = useState('');
    const [remember, setRemember] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        setPassword('');
        setRemember(true);
        setBusy(false);
        setError('');
    }, [request]);

    if (!request) return null;
    const { profile, retry } = request;
    const target = `${profile.user ? `${profile.user}@` : ''}${profile.host}${
        profile.port ? `:${profile.port}` : ''
    }${profile.database ? `/${profile.database}` : ''}`;

    const submit = async () => {
        setBusy(true);
        setError('');
        try {
            await submitPassword(password, remember && canEncrypt);
        } catch (e) {
            setError(cleanIpcError(e));
            setBusy(false);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && cancelPassword()}>
            <DialogContent
                className="max-w-md"
                data-testid="password-prompt"
                showClose
            >
                <DialogHeader>
                    <DialogTitle>填写连接「{profile.name}」的密码</DialogTitle>
                    <DialogDescription className="break-all">
                        {target}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3 text-sm">
                    <p className={retry ? 'text-red-600' : undefined}>
                        {retry
                            ? '数据库拒绝了刚才的用户名或密码，请重新填写。用户名不对时请到连接设置里修改。'
                            : '这台电脑上还没有保存这个连接的密码。密码不会写进项目文件。'}
                    </p>
                    <Input
                        type="password"
                        autoFocus
                        placeholder="数据库密码"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !busy) void submit();
                        }}
                        data-testid="password-prompt-input"
                    />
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
                        记住密码（用系统加密保存在本机）
                    </label>
                    <p className="text-xs text-muted-foreground">
                        不记住时只在本次运行期间使用，关闭程序后需要重新填写。这个用户不需要密码时留空即可。
                    </p>
                    {error ? (
                        <p className="text-xs text-red-600">{error}</p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={cancelPassword}>
                        取消
                    </Button>
                    <Button
                        onClick={() => void submit()}
                        disabled={busy}
                        data-testid="password-prompt-submit"
                    >
                        确定
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
