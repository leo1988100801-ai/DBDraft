import React, { useState } from 'react';
import { Info } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { useTheme } from '@/hooks/use-theme';
import LogoLight from '@/assets/logo-light.png';
import LogoDark from '@/assets/logo-dark.png';
import licenseText from '../../../LICENSE?raw';
import {
    APP_NAME,
    APP_TITLE,
    APP_VERSION,
    LICENSE_NAME,
    LICENSE_URL,
    SOURCE_URL,
    UPSTREAM,
} from '@/lib/brand';

export interface AboutDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

const openExternal = (url: string) => window.open(url, '_blank');

export const AboutDialog: React.FC<AboutDialogProps> = ({
    open,
    onOpenChange,
}) => {
    const { effectiveTheme } = useTheme();
    const [showLicense, setShowLicense] = useState(false);

    return (
        <Dialog
            open={open}
            onOpenChange={(o) => {
                onOpenChange(o);
                if (!o) setShowLicense(false);
            }}
        >
            <DialogContent
                className="flex max-h-[85vh] w-[min(640px,92vw)] max-w-none flex-col gap-4"
                showClose
                data-testid="about-dialog"
            >
                <DialogHeader>
                    <DialogTitle className="sr-only">
                        关于 {APP_NAME}
                    </DialogTitle>
                    <img
                        src={effectiveTheme === 'light' ? LogoLight : LogoDark}
                        alt={APP_TITLE}
                        className="h-10 self-start"
                    />
                    <DialogDescription>
                        版本 {APP_VERSION} · 数据库表结构设计、导入与对比工具
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-2 text-sm leading-6">
                    <p>
                        {APP_NAME} 基于开源项目 {UPSTREAM.name}（
                        {UPSTREAM.version}）修改而来，原作品版权归 ChartDB
                        贡献者所有，修改部分版权归 {APP_NAME} 贡献者所有。
                    </p>
                    <p>
                        本程序是自由软件：你可以按照自由软件基金会发布的 GNU
                        Affero 通用公共许可证第 3
                        版（AGPL-3.0）重新分发和修改它。
                    </p>
                    <p className="font-medium">
                        本程序不提供任何担保，包括对适销性或特定用途适用性的默示担保。详情请阅读许可证全文。
                    </p>
                    <p className="text-muted-foreground">
                        按照许可证要求，你可以获取本程序对应版本的完整源代码
                        {SOURCE_URL ? '（见下方“查看源代码”）' : ''}。
                    </p>
                </div>

                <div className="flex flex-wrap gap-2">
                    {SOURCE_URL ? (
                        <Button
                            type="button"
                            size="sm"
                            onClick={() => openExternal(SOURCE_URL)}
                        >
                            查看源代码
                        </Button>
                    ) : null}
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setShowLicense((v) => !v)}
                    >
                        {showLicense ? '收起许可证' : '查看许可证全文'}
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => openExternal(LICENSE_URL)}
                    >
                        许可证官网
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => openExternal(UPSTREAM.url)}
                    >
                        原项目 {UPSTREAM.name}
                    </Button>
                </div>

                {showLicense ? (
                    <pre
                        className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-xs"
                        aria-label={LICENSE_NAME}
                    >
                        {licenseText}
                    </pre>
                ) : null}
            </DialogContent>
        </Dialog>
    );
};

export const AboutButton: React.FC = () => {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button
                type="button"
                variant="ghost"
                className="h-8 gap-1 px-2 text-xs"
                onClick={() => setOpen(true)}
                data-testid="about-button"
            >
                <Info className="size-4" />
                关于
            </Button>
            <AboutDialog open={open} onOpenChange={setOpen} />
        </>
    );
};
