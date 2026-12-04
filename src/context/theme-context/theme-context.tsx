import { createContext } from 'react';
import { emptyFn } from '@/lib/utils';
import type { Theme, EffectiveTheme } from '@/lib/types';
import { DEFAULT_PALETTE, type PaletteId } from '@/lib/palette';
export type { Theme, EffectiveTheme };

export interface ThemeContext {
    theme: Theme;
    setTheme: (theme: Theme) => void;
    effectiveTheme: EffectiveTheme;
    palette: PaletteId;
    setPalette: (palette: PaletteId) => void;
}

export const ThemeContext = createContext<ThemeContext>({
    theme: 'system',
    setTheme: emptyFn,
    effectiveTheme: 'light',
    palette: DEFAULT_PALETTE,
    setPalette: emptyFn,
});
