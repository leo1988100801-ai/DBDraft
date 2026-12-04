import React, { useState } from 'react';
import { Check, Monitor, Moon, Palette, Sun } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { useTheme } from '@/hooks/use-theme';
import { PALETTES, type PaletteId } from '@/lib/palette';
import type { Theme } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface AppearanceDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

const MODES: {
    id: Theme;
    label: string;
    icon: React.FC<{ className?: string }>;
}[] = [
    { id: 'system', label: '跟随系统', icon: Monitor },
    { id: 'light', label: '浅色', icon: Sun },
    { id: 'dark', label: '深色', icon: Moon },
];

/** A tiny window mock painted with the palette's own variables. */
const PalettePreview: React.FC<{ palette: PaletteId; dark: boolean }> = ({
    palette,
    dark,
}) => (
    <div
        data-palette={palette}
        className={cn(
            'palette-scope flex h-14 flex-1 overflow-hidden rounded-md border border-border bg-background',
            dark && 'dark'
        )}
    >
        <div className="w-1/3 border-r border-border bg-canvas p-1.5">
            <div className="mb-1 h-1.5 w-3/4 rounded-sm bg-foreground/70" />
            <div className="mb-1 h-1.5 w-full rounded-sm bg-accent" />
            <div className="h-1.5 w-2/3 rounded-sm bg-muted-foreground/40" />
        </div>
        <div className="flex flex-1 flex-col justify-between p-1.5">
            <div className="h-1.5 w-1/2 rounded-sm bg-foreground/70" />
            <div className="h-3 w-2/3 rounded-sm border border-border bg-card" />
            <div className="h-2 w-8 self-end rounded-sm bg-primary" />
        </div>
    </div>
);

export const AppearanceDialog: React.FC<AppearanceDialogProps> = ({
    open,
    onOpenChange,
}) => {
    const { theme, setTheme, palette, setPalette } = useTheme();

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="w-[min(640px,92vw)] max-w-none"
                showClose
                data-testid="appearance-dialog"
                onOpenAutoFocus={(e) => e.preventDefault()}
            >
                <DialogHeader>
                    <DialogTitle>外观设置</DialogTitle>
                    <DialogDescription>
                        选择配色和明暗模式，设置保存在本机。
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-2">
                    <div className="text-sm font-semibold">明暗</div>
                    <div className="inline-flex w-fit rounded-lg border border-input bg-muted p-0.5">
                        {MODES.map(({ id, label, icon: Icon }) => (
                            <button
                                key={id}
                                type="button"
                                data-theme-mode={id}
                                className={cn(
                                    'flex h-7 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground transition-colors hover:text-foreground',
                                    theme === id &&
                                        'bg-background text-foreground shadow-sm'
                                )}
                                onClick={() => setTheme(id)}
                            >
                                <Icon className="size-3.5" />
                                {label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="flex flex-col gap-2">
                    <div className="text-sm font-semibold">配色</div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {PALETTES.map((p) => {
                            const selected = palette === p.id;
                            return (
                                <button
                                    key={p.id}
                                    type="button"
                                    data-palette-option={p.id}
                                    className={cn(
                                        'flex flex-col gap-2 rounded-lg border p-2.5 text-left transition-colors hover:bg-accent/60',
                                        selected
                                            ? 'border-primary ring-1 ring-primary'
                                            : 'border-border'
                                    )}
                                    onClick={() => setPalette(p.id)}
                                >
                                    <div className="flex items-center gap-2">
                                        <span
                                            className="size-3 shrink-0 rounded-full"
                                            style={{ background: p.swatch }}
                                        />
                                        <span className="text-sm font-semibold">
                                            {p.name}
                                        </span>
                                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                                            {p.description}
                                        </span>
                                        {selected ? (
                                            <Check className="size-4 shrink-0 text-primary" />
                                        ) : null}
                                    </div>
                                    <div className="flex gap-1.5">
                                        <PalettePreview
                                            palette={p.id}
                                            dark={false}
                                        />
                                        <PalettePreview palette={p.id} dark />
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
};

export const AppearanceButton: React.FC<{ className?: string }> = ({
    className,
}) => {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button
                type="button"
                variant="ghost"
                className={cn('h-8 gap-1 px-2 text-xs', className)}
                onClick={() => setOpen(true)}
                data-testid="appearance-button"
                title="外观设置"
            >
                <Palette className="size-4" />
                外观
            </Button>
            <AppearanceDialog open={open} onOpenChange={setOpen} />
        </>
    );
};

const ROUND_ICON_BUTTON = 'size-6 rounded-full md:size-8';

export const ThemeModeToggle: React.FC = () => {
    const { effectiveTheme, setTheme } = useTheme();
    const isDark = effectiveTheme === 'dark';
    const label = isDark ? '切换到浅色' : '切换到深色';
    return (
        <Button
            type="button"
            variant="outline"
            size="icon"
            className={ROUND_ICON_BUTTON}
            onClick={() => setTheme(isDark ? 'light' : 'dark')}
            title={label}
            aria-label={label}
            data-testid="theme-mode-toggle"
        >
            {isDark ? (
                <Sun className="size-3.5 md:size-4" />
            ) : (
                <Moon className="size-3.5 md:size-4" />
            )}
        </Button>
    );
};

export const AppearanceIconButton: React.FC = () => {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button
                type="button"
                variant="outline"
                size="icon"
                className={ROUND_ICON_BUTTON}
                onClick={() => setOpen(true)}
                title="外观设置（配色、明暗）"
                aria-label="外观设置"
                data-testid="appearance-icon-button"
            >
                <Palette className="size-3.5 md:size-4" />
            </Button>
            <AppearanceDialog open={open} onOpenChange={setOpen} />
        </>
    );
};
