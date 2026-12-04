/**
 * Generates src/palettes.css: one block of shadcn/Tailwind HSL variables per
 * palette and light/dark mode. Run with `node scripts/generate-palettes.cjs`.
 *
 * Palette values follow the Antumi design tokens
 * (https://github.com/flyhero/antumi, Apache-2.0, DESIGN.md).
 * Translucent fills are blended onto the surface they sit on so that every
 * variable stays an opaque `H S% L%` triple (Tailwind's `/alpha` needs that).
 */
const fs = require('node:fs');
const path = require('node:path');

// [light, dark]; fills are [r, g, b, alpha] painted over surface/bg.
const PALETTES = {
    terracotta: {
        bg: ['#f8f8f8', '#000000'],
        surface: ['#ffffff', '#0d0d0d'],
        border: ['#eeeeee', '#1a1a1a'],
        border2: ['#e3e3e3', '#202020'],
        fill: [
            [0, 0, 0, 0.03],
            [255, 255, 255, 0.06],
        ],
        fill2: [
            [0, 0, 0, 0.06],
            [255, 255, 255, 0.1],
        ],
        text: ['#080808', '#ffffff'],
        textMuted: ['#666666', '#aaaaaa'],
        text3: ['#999999', '#6f6f6f'],
        accent: ['#c2542d', '#e0754c'],
        accentText: ['#ffffff', '#1a0f0a'],
        accentBg: [0.09, 0.14],
        info: ['#0072f5', '#60b1ff'],
        danger: ['#b3261e', '#ef6b62'],
        warning: ['#c79a1c', '#c79a1c'],
        success: ['#3b8a4f', '#3b8a4f'],
    },
    indigo: {
        bg: ['#fcfcfd', '#08090a'],
        surface: ['#ffffff', '#0f1011'],
        border: ['#ebebee', '#1c1e22'],
        border2: ['#dfe1e4', '#23252a'],
        fill: [
            [40, 42, 48, 0.03],
            [247, 248, 248, 0.05],
        ],
        fill2: [
            [40, 42, 48, 0.06],
            [247, 248, 248, 0.09],
        ],
        text: ['#282a30', '#f7f8f8'],
        textMuted: ['#6f6e77', '#8a8f98'],
        text3: ['#9b9ca2', '#62666d'],
        accent: ['#5e6ad2', '#7170ff'],
        accentText: ['#ffffff', '#ffffff'],
        accentBg: [0.1, 0.16],
        info: ['#3d7ae5', '#4ea7fc'],
        danger: ['#c52828', '#eb5757'],
        warning: ['#b7791f', '#d9a343'],
        success: ['#2d9d5c', '#4cb782'],
    },
    nord: {
        bg: ['#eceff4', '#2e3440'],
        surface: ['#f8f9fb', '#3b4252'],
        border: ['#d8dee9', '#434c5e'],
        border2: ['#c9d1de', '#4c566a'],
        fill: [
            [46, 52, 64, 0.04],
            [216, 222, 233, 0.06],
        ],
        fill2: [
            [46, 52, 64, 0.08],
            [216, 222, 233, 0.11],
        ],
        text: ['#2e3440', '#eceff4'],
        textMuted: ['#4c566a', '#d8dee9'],
        text3: ['#7b88a1', '#7b88a1'],
        accent: ['#5e81ac', '#88c0d0'],
        accentText: ['#eceff4', '#2e3440'],
        accentBg: [0.12, 0.16],
        info: ['#5e81ac', '#81a1c1'],
        danger: ['#bf616a', '#bf616a'],
        warning: ['#b58a2a', '#ebcb8b'],
        success: ['#6f9a5a', '#a3be8c'],
    },
    paper: {
        bg: ['#f4efe6', '#1a1714'],
        surface: ['#fbf8f2', '#231f1a'],
        border: ['#e8e1d4', '#2f2a24'],
        border2: ['#ddd4c3', '#3a332b'],
        fill: [
            [60, 45, 20, 0.04],
            [239, 232, 220, 0.06],
        ],
        fill2: [
            [60, 45, 20, 0.07],
            [239, 232, 220, 0.1],
        ],
        text: ['#2a241d', '#efe8dc'],
        textMuted: ['#6b6256', '#b3a897'],
        text3: ['#9a9082', '#7d7467'],
        accent: ['#a36d1c', '#d9a24f'],
        accentText: ['#ffffff', '#231a0d'],
        accentBg: [0.1, 0.14],
        info: ['#2f6fa8', '#7fb0e0'],
        danger: ['#b0423a', '#e07a70'],
        warning: ['#b58a2a', '#d9b55a'],
        success: ['#4a7f52', '#8dbb88'],
    },
    catppuccin: {
        bg: ['#e6e9ef', '#181825'],
        surface: ['#eff1f5', '#1e1e2e'],
        border: ['#dce0e8', '#313244'],
        border2: ['#ccd0da', '#45475a'],
        fill: [
            [76, 79, 105, 0.05],
            [205, 214, 244, 0.06],
        ],
        fill2: [
            [76, 79, 105, 0.09],
            [205, 214, 244, 0.1],
        ],
        text: ['#4c4f69', '#cdd6f4'],
        textMuted: ['#6c6f85', '#a6adc8'],
        text3: ['#9ca0b0', '#6c7086'],
        accent: ['#8839ef', '#cba6f7'],
        accentText: ['#eff1f5', '#1e1e2e'],
        accentBg: [0.1, 0.14],
        info: ['#1e66f5', '#89b4fa'],
        danger: ['#d20f39', '#f38ba8'],
        warning: ['#df8e1d', '#f9e2af'],
        success: ['#40a02b', '#a6e3a1'],
    },
};

const DEFAULT_PALETTE = 'terracotta';

const hexToRgb = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const blend = ([r, g, b, a], baseHex) => {
    const base = hexToRgb(baseHex);
    return [r, g, b].map((c, i) => Math.round(c * a + base[i] * (1 - a)));
};

const hsl = ([r, g, b]) => {
    const [rn, gn, bn] = [r / 255, g / 255, b / 255];
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
        else if (max === gn) h = (bn - rn) / d + 2;
        else h = (rn - gn) / d + 4;
        h *= 60;
    }
    const f = (v) => Number(v.toFixed(1));
    return `${f(h)} ${f(s * 100)}% ${f(l * 100)}%`;
};

const vars = (p, mode) => {
    const i = mode === 'light' ? 0 : 1;
    const hex = (key) => hsl(hexToRgb(p[key][i]));
    const surface = p.surface[i];
    const bg = p.bg[i];
    const accentBg = hsl(
        blend([...hexToRgb(p.accent[i]), p.accentBg[i]], surface)
    );
    const fill = hsl(blend(p.fill[i], surface));
    const fill2 = hsl(blend(p.fill2[i], surface));
    const fill2OnBg = hsl(blend(p.fill2[i], bg));
    return {
        background: hex('surface'),
        foreground: hex('text'),
        card: hex('surface'),
        'card-foreground': hex('text'),
        popover: hex('surface'),
        'popover-foreground': hex('text'),
        primary: hex('accent'),
        'primary-foreground': hex('accentText'),
        secondary: fill2,
        'secondary-foreground': hex('text'),
        muted: fill,
        'muted-foreground': hex('textMuted'),
        accent: fill2,
        'accent-foreground': hex('text'),
        destructive: hex('danger'),
        'destructive-foreground': '0 0% 100%',
        border: hex('border'),
        input: hex('border2'),
        ring: hex('accent'),
        subtitle: hex('textMuted'),
        canvas: hex('bg'),
        'text-faint': hex('text3'),
        'brand-soft': accentBg,
        info: hex('info'),
        success: hex('success'),
        warning: hex('warning'),
        'sidebar-background': hex('bg'),
        'sidebar-foreground': hex('textMuted'),
        'sidebar-primary': hex('accent'),
        'sidebar-primary-foreground': hex('accentText'),
        'sidebar-accent': fill2OnBg,
        'sidebar-accent-foreground': hex('text'),
        'sidebar-border': hex('border'),
        'sidebar-ring': hex('accent'),
    };
};

const block = (selector, entries, extra = []) =>
    [
        `${selector} {`,
        ...extra.map((line) => `    ${line}`),
        ...Object.entries(entries).map(([k, v]) => `    --${k}: ${v};`),
        '}',
    ].join('\n');

// Plain rules, no `@layer`: this file is imported on its own, outside the
// stylesheet that declares `@tailwind base`.
const out = [
    '/* Generated by scripts/generate-palettes.cjs. Do not edit by hand. */',
];
// `.palette-scope` lets a nested element (the palette previews in the
// appearance dialog) show another palette/mode than the window.
for (const [name, palette] of Object.entries(PALETTES)) {
    const light = [
        ...(name === DEFAULT_PALETTE ? [':root'] : []),
        `:root[data-palette='${name}']`,
        `.palette-scope[data-palette='${name}']`,
    ].join(',\n');
    const dark = [
        ...(name === DEFAULT_PALETTE ? [':root.dark'] : []),
        `:root.dark[data-palette='${name}']`,
        `.palette-scope.dark[data-palette='${name}']`,
    ].join(',\n');
    out.push(block(light, vars(palette, 'light'), ['color-scheme: light;']));
    out.push(block(dark, vars(palette, 'dark'), ['color-scheme: dark;']));
}
out.push('');

fs.writeFileSync(
    path.join(__dirname, '..', 'src', 'palettes.css'),
    out.join('\n')
);
console.log('wrote src/palettes.css');
