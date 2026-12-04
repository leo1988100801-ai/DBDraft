export const PALETTES = [
    {
        id: 'terracotta',
        name: '赤陶',
        description: '默认。中性灰，深色纯黑',
        swatch: '#c2542d',
    },
    {
        id: 'indigo',
        name: '靛蓝',
        description: '冷灰，深色近黑',
        swatch: '#5e6ad2',
    },
    {
        id: 'nord',
        name: '极夜',
        description: '蓝灰：浅如雪，深如夜',
        swatch: '#5e81ac',
    },
    {
        id: 'paper',
        name: '宣纸',
        description: '暖纸色；深色是同一张纸在灯下',
        swatch: '#a36d1c',
    },
    {
        id: 'catppuccin',
        name: '猫爪',
        description: '淡紫灰对夜紫',
        swatch: '#8839ef',
    },
] as const;

export type PaletteId = (typeof PALETTES)[number]['id'];

export const DEFAULT_PALETTE: PaletteId = 'terracotta';
const STORAGE_KEY = 'dbdraft-palette';

const isPalette = (value: unknown): value is PaletteId =>
    PALETTES.some((p) => p.id === value);

export const getStoredPalette = (): PaletteId => {
    try {
        const value = localStorage.getItem(STORAGE_KEY);
        return isPalette(value) ? value : DEFAULT_PALETTE;
    } catch {
        return DEFAULT_PALETTE;
    }
};

export const applyPalette = (palette: PaletteId) => {
    document.documentElement.dataset.palette = palette;
};

export const storePalette = (palette: PaletteId) => {
    try {
        localStorage.setItem(STORAGE_KEY, palette);
    } catch {
        // Storage unavailable: the choice lasts for this session only.
    }
    applyPalette(palette);
};

/** Runs before React mounts so the first paint already has the palette. */
export const applyStoredPalette = () => applyPalette(getStoredPalette());
