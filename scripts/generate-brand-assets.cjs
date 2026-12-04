// Renders the DBDraft logo, app icon and favicon from SVG.
// Usage: npx electron scripts/generate-brand-assets.cjs
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

const ICON_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="SIZE" height="SIZE">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#2563eb"/>
      <stop offset="1" stop-color="#7c3aed"/>
    </linearGradient>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="108" fill="url(#g)"/>
  <rect x="104" y="124" width="304" height="264" rx="30" fill="#ffffff"/>
  <path d="M104 154 a30 30 0 0 1 30 -30 h244 a30 30 0 0 1 30 30 v50 h-304 z" fill="#dbeafe"/>
  <circle cx="146" cy="164" r="13" fill="#2563eb"/>
  <rect x="174" y="157" width="132" height="14" rx="7" fill="#2563eb"/>
  <line x1="196" y1="214" x2="196" y2="372" stroke="#c7d2fe" stroke-width="10"/>
  <line x1="128" y1="258" x2="384" y2="258" stroke="#c7d2fe" stroke-width="10" stroke-linecap="round"/>
  <line x1="128" y1="318" x2="384" y2="318" stroke="#c7d2fe" stroke-width="10" stroke-linecap="round"/>
  <g transform="rotate(45 372 352)">
    <rect x="344" y="236" width="56" height="150" rx="10" fill="#f59e0b" stroke="#ffffff" stroke-width="12"/>
    <rect x="344" y="236" width="56" height="30" rx="10" fill="#f472b6" stroke="#ffffff" stroke-width="12"/>
    <path d="M344 386 h56 l-28 52 z" fill="#fde68a" stroke="#ffffff" stroke-width="12" stroke-linejoin="round"/>
    <path d="M362 420 h20 l-10 18 z" fill="#1e293b"/>
  </g>
</svg>`;

const icon = (size) => ICON_SVG.replace(/SIZE/g, String(size));

const page = (body) => `<!doctype html><html><head><meta charset="utf-8">
<style>
  html, body { margin: 0; background: transparent; }
  #root { display: inline-flex; align-items: center; }
  .name { font-family: 'Microsoft YaHei', 'PingFang SC', sans-serif; font-weight: 700; }
  .en { font-family: 'Segoe UI', 'Helvetica Neue', Arial, sans-serif; font-weight: 600; }
</style></head><body><div id="root">${body}</div></body></html>`;

const wordmark = (textColor, subColor) =>
    page(`${icon(200)}
      <span class="en" style="font-size:140px;font-weight:700;line-height:224px;margin-left:28px;color:${textColor}">DBDraft</span>
      <span class="name" style="font-size:84px;font-weight:400;line-height:224px;margin-left:26px;margin-right:12px;color:${subColor}">库稿</span>`);

async function render(html, file) {
    const win = new BrowserWindow({
        show: false,
        width: 2000,
        height: 1000,
        transparent: true,
        frame: false,
        backgroundColor: '#00000000',
        webPreferences: { offscreen: true },
    });
    win.webContents.setZoomFactor(1);
    await win.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
    );
    await new Promise((r) => setTimeout(r, 300));
    const rect = await win.webContents.executeJavaScript(
        `(() => { const r = document.getElementById('root').getBoundingClientRect();
                  return { x: 0, y: 0, width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`
    );
    const image = await win.webContents.capturePage(rect);
    win.destroy();
    if (file) fs.writeFileSync(path.join(root, file), image.toPNG());
    return image;
}

/** ICO container holding PNG-encoded images (supported since Windows Vista). */
function writeIco(file, images) {
    const header = Buffer.alloc(6 + 16 * images.length);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    let offset = header.length;
    const payloads = images.map(({ size, png }, i) => {
        const entry = 6 + 16 * i;
        header.writeUInt8(size >= 256 ? 0 : size, entry);
        header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
        header.writeUInt16LE(1, entry + 4);
        header.writeUInt16LE(32, entry + 6);
        header.writeUInt32LE(png.length, entry + 8);
        header.writeUInt32LE(offset, entry + 12);
        offset += png.length;
        return png;
    });
    fs.writeFileSync(
        path.join(root, file),
        Buffer.concat([header, ...payloads])
    );
}

app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
    await render(wordmark('#0f172a', '#64748b'), 'src/assets/logo-light.png');
    await render(wordmark('#f8fafc', '#94a3b8'), 'src/assets/logo-dark.png');
    await render(page(icon(512)), 'build/icon.png');
    // Window icon on Linux (Windows uses favicon.ico, macOS the app bundle).
    await render(page(icon(512)), 'public/icon-512.png');
    await render(
        page(
            `<div style="width:1280px;height:789px;display:flex;align-items:center;justify-content:center">${icon(520)}</div>`
        ),
        'src/assets/logo-2.png'
    );
    const big = await render(page(icon(256)));
    writeIco(
        'public/favicon.ico',
        [16, 32, 48, 256].map((size) => ({
            size,
            png: (size === 256
                ? big
                : nativeImage
                      .createFromBuffer(big.toPNG())
                      .resize({ width: size, height: size, quality: 'best' })
            ).toPNG(),
        }))
    );
    app.exit(0);
});
