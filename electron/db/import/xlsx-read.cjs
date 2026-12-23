// Excel（.xlsx）流式读取：用 yauzl 解压、saxes 解析 XML，工作表按块解析、逐批交出行。
// 共享字符串表要整个读进内存（单元格只存编号）；工作表本身不整体读入。
// 数字保留文件里的原文，不经过 JS 浮点数，长编号不丢精度；日期格式的数字换成“年-月-日 时:分:秒”。
const yauzl = require('yauzl');
const { SaxesParser } = require('saxes');

// 内置的日期、时间格式编号；27–36、50–58 是中文、日文、韩文版 Excel 的日期格式。
const BUILTIN_DATE = new Set([
    14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57,
    58,
]);
const BUILTIN_TIME = new Set([18, 19, 20, 21, 32, 33, 45, 46, 47, 55, 56]);

const openZip = (file) =>
    new Promise((resolve, reject) =>
        yauzl.open(file, { lazyEntries: true, autoClose: false }, (e, zip) =>
            e ? reject(e) : resolve(zip)
        )
    );

function listEntries(zip) {
    return new Promise((resolve, reject) => {
        const map = new Map();
        zip.on('entry', (entry) => {
            map.set(entry.fileName, entry);
            zip.readEntry();
        });
        zip.once('end', () => resolve(map));
        zip.once('error', reject);
        zip.readEntry();
    });
}

const entryStream = (zip, entry) =>
    new Promise((resolve, reject) =>
        zip.openReadStream(entry, (e, stream) =>
            e ? reject(e) : resolve(stream)
        )
    );

const localName = (name) => name.slice(name.indexOf(':') + 1);

/** 整个解析一个较小的 XML 文件（工作簿、共享字符串、样式）。 */
async function parseEntry(zip, entry, handlers) {
    const stream = await entryStream(zip, entry);
    const parser = new SaxesParser();
    let failure = null;
    parser.on('error', (e) => {
        failure = failure ?? e;
    });
    parser.on('opentag', (t) =>
        handlers.open?.(localName(t.name), t.attributes)
    );
    parser.on('text', (t) => handlers.text?.(t));
    parser.on('closetag', (t) => handlers.close?.(localName(t.name)));
    stream.setEncoding('utf8');
    try {
        for await (const chunk of stream) {
            parser.write(chunk);
            if (failure) throw failure;
        }
        parser.close();
        if (failure) throw failure;
    } finally {
        stream.destroy();
    }
}

class XlsxFormatError extends Error {}

function fileError(error) {
    if (error instanceof XlsxFormatError) return error;
    return new XlsxFormatError(
        `不是有效的 Excel 文件（.xlsx），可能已损坏，或者是旧版的 .xls：${error?.message ?? error}`
    );
}

const resolveTarget = (target) => {
    const t = String(target ?? '').replace(/\\/g, '/');
    if (t.startsWith('/')) return t.slice(1);
    const parts = ['xl'];
    for (const p of t.split('/')) {
        if (p === '..') parts.pop();
        else if (p && p !== '.') parts.push(p);
    }
    return parts.join('/');
};

async function readWorkbook(zip, entries) {
    const workbook = entries.get('xl/workbook.xml');
    if (!workbook)
        throw new XlsxFormatError(
            '不是有效的 Excel 文件：缺少 xl/workbook.xml'
        );
    const sheets = [];
    let date1904 = false;
    await parseEntry(zip, workbook, {
        open: (name, attrs) => {
            if (name === 'sheet') {
                const rid = Object.entries(attrs).find(
                    ([k]) => localName(k) === 'id' && k !== 'sheetId'
                );
                sheets.push({
                    name: String(attrs.name ?? ''),
                    rid: rid ? String(rid[1]) : '',
                    hidden:
                        attrs.state === 'hidden' ||
                        attrs.state === 'veryHidden',
                });
            } else if (name === 'workbookPr') {
                date1904 = attrs.date1904 === '1' || attrs.date1904 === 'true';
            }
        },
    });
    const targets = new Map();
    const rels = entries.get('xl/_rels/workbook.xml.rels');
    if (rels) {
        await parseEntry(zip, rels, {
            open: (name, attrs) => {
                if (name === 'Relationship')
                    targets.set(String(attrs.Id), resolveTarget(attrs.Target));
            },
        });
    }
    return {
        date1904,
        sheets: sheets.map((s, i) => ({
            name: s.name,
            hidden: s.hidden,
            path: targets.get(s.rid) ?? `xl/worksheets/sheet${i + 1}.xml`,
        })),
    };
}

async function readSharedStrings(zip, entries) {
    const strings = [];
    const entry = entries.get('xl/sharedStrings.xml');
    if (!entry) return strings;
    let current = null;
    let inText = false;
    let phonetic = false;
    await parseEntry(zip, entry, {
        open: (name) => {
            if (name === 'si') current = '';
            else if (name === 'rPh') phonetic = true;
            else if (name === 't' && !phonetic) inText = true;
        },
        text: (t) => {
            if (inText && current !== null) current += t;
        },
        close: (name) => {
            if (name === 't') inText = false;
            else if (name === 'rPh') phonetic = false;
            else if (name === 'si') {
                strings.push(current ?? '');
                current = null;
            }
        },
    });
    return strings;
}

// 自定义格式里去掉引号里的文字、方括号（颜色、条件）后，有年月日的是日期，只有时分秒的是时间。
function customKind(code) {
    const plain = String(code ?? '')
        .replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')
        .toLowerCase();
    if (/[yd]/.test(plain) || /(^|[^h:])m{3,}/.test(plain)) return 'date';
    if (/[hs]/.test(plain)) return 'time';
    if (/m/.test(plain) && !/[0#?]/.test(plain)) return 'date';
    return null;
}

async function readStyles(zip, entries) {
    const kinds = [];
    const entry = entries.get('xl/styles.xml');
    if (!entry) return kinds;
    const custom = new Map();
    let inXfs = false;
    await parseEntry(zip, entry, {
        open: (name, attrs) => {
            if (name === 'numFmt') {
                const kind = customKind(attrs.formatCode);
                if (kind) custom.set(Number(attrs.numFmtId), kind);
            } else if (name === 'cellXfs') {
                inXfs = true;
            } else if (inXfs && name === 'xf') {
                const id = Number(attrs.numFmtId ?? 0);
                kinds.push(
                    custom.get(id) ??
                        (BUILTIN_DATE.has(id)
                            ? 'date'
                            : BUILTIN_TIME.has(id)
                              ? 'time'
                              : null)
                );
            }
        },
        close: (name) => {
            if (name === 'cellXfs') inXfs = false;
        },
    });
    return kinds;
}

const pad = (n, width = 2) => String(n).padStart(width, '0');

/** Excel 的日期序号换成文字；有时间部分时带时分秒（有毫秒时带毫秒）。 */
function serialToText(serial, kind, date1904) {
    const value = Number(serial);
    if (!Number.isFinite(value)) return String(serial);
    const totalMs = Math.round(value * 86400000);
    const dayMs = ((totalMs % 86400000) + 86400000) % 86400000;
    const time = `${pad(Math.floor(dayMs / 3600000))}:${pad(Math.floor((dayMs % 3600000) / 60000))}:${pad(Math.floor((dayMs % 60000) / 1000))}${dayMs % 1000 ? `.${pad(dayMs % 1000, 3)}` : ''}`;
    if (kind === 'time' && value < 1) return time;
    const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const d = new Date(epoch + totalMs);
    const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    return dayMs ? `${date} ${time}` : date;
}

const columnIndex = (ref) => {
    let n = 0;
    for (const ch of String(ref)) {
        const code = ch.charCodeAt(0);
        if (code < 65 || code > 90) break;
        n = n * 26 + code - 64;
    }
    return n - 1;
};

async function openWorkbook(file) {
    let zip;
    try {
        zip = await openZip(file);
        const entries = await listEntries(zip);
        const workbook = await readWorkbook(zip, entries);
        return { zip, entries, workbook };
    } catch (error) {
        zip?.close();
        throw fileError(error);
    }
}

/** 工作表名称（不含隐藏的）。 */
async function listSheets(file) {
    const { zip, workbook } = await openWorkbook(file);
    zip.close();
    return workbook.sheets.filter((s) => !s.hidden).map((s) => s.name);
}

/**
 * 逐批读出一个工作表的行：每批是 [{ line, values }]，line 是 Excel 里的行号。
 * 值都是文字（布尔为 TRUE/FALSE，错误值如 #N/A 原样）；没有内容的行跳过，行内缺的单元格为空文字。
 */
async function* readXlsx(file, { sheet } = {}) {
    const { zip, entries, workbook } = await openWorkbook(file);
    try {
        const visible = workbook.sheets.filter((s) => !s.hidden);
        const target = sheet
            ? workbook.sheets.find((s) => s.name === sheet)
            : (visible[0] ?? workbook.sheets[0]);
        if (!target) {
            throw new XlsxFormatError(
                sheet ? `找不到工作表“${sheet}”` : '文件里没有工作表'
            );
        }
        const entry = entries.get(target.path);
        if (!entry)
            throw new XlsxFormatError(`找不到工作表“${target.name}”的内容`);
        let strings;
        let styles;
        try {
            strings = await readSharedStrings(zip, entries);
            styles = await readStyles(zip, entries);
        } catch (error) {
            throw fileError(error);
        }
        let batch = [];
        let row = null;
        let rowLine = 0;
        let lastLine = 0;
        let cell = null;
        let text = '';
        let inValue = false;
        let nextColumn = 0;
        const handlers = {
            open: (name, attrs) => {
                if (name === 'row') {
                    row = [];
                    nextColumn = 0;
                    rowLine = attrs.r ? Number(attrs.r) : lastLine + 1;
                } else if (name === 'c' && row) {
                    const index = attrs.r ? columnIndex(attrs.r) : nextColumn;
                    nextColumn = index + 1;
                    cell = {
                        index,
                        type: attrs.t ?? 'n',
                        style: Number(attrs.s ?? 0),
                    };
                    text = '';
                } else if (cell && (name === 'v' || name === 't')) {
                    inValue = true;
                }
            },
            text: (t) => {
                if (inValue) text += t;
            },
            close: (name) => {
                if (name === 'v' || name === 't') {
                    inValue = false;
                } else if (name === 'c' && cell) {
                    let value = text;
                    if (cell.type === 's') value = strings[Number(text)] ?? '';
                    else if (cell.type === 'b')
                        value = text === '1' ? 'TRUE' : 'FALSE';
                    else if (cell.type === 'n' && text !== '') {
                        const kind = styles[cell.style];
                        if (kind)
                            value = serialToText(text, kind, workbook.date1904);
                    } else if (cell.type === 'd') {
                        value = text.replace('T', ' ').replace(/Z$/, '');
                    }
                    while (row.length < cell.index) row.push('');
                    row[cell.index] = value;
                    cell = null;
                } else if (name === 'row' && row) {
                    lastLine = rowLine;
                    if (row.some((v) => v !== ''))
                        batch.push({ line: rowLine, values: row });
                    row = null;
                }
            },
        };
        const parser = new SaxesParser();
        let failure = null;
        parser.on('error', (e) => {
            failure = failure ?? e;
        });
        parser.on('opentag', (t) =>
            handlers.open(localName(t.name), t.attributes)
        );
        parser.on('text', handlers.text);
        parser.on('closetag', (t) => handlers.close(localName(t.name)));
        let stream;
        try {
            stream = await entryStream(zip, entry);
        } catch (error) {
            throw fileError(error);
        }
        stream.setEncoding('utf8');
        try {
            for await (const chunk of stream) {
                parser.write(chunk);
                if (failure) throw fileError(failure);
                if (batch.length) {
                    const out = batch;
                    batch = [];
                    yield out;
                }
            }
            parser.close();
            if (failure) throw fileError(failure);
        } finally {
            stream.destroy();
        }
        if (batch.length) yield batch;
    } finally {
        zip.close();
    }
}

module.exports = {
    readXlsx,
    listSheets,
    serialToText,
    customKind,
    XlsxFormatError,
};
