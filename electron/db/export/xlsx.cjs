// 边读边写的 Excel（.xlsx）：工作表 XML 逐行生成，字符串直接写在单元格里（不用共享字符串表），
// 压缩后按输出流的背压写盘，内存不随行数增长。
const { once } = require('node:events');
const { PassThrough } = require('node:stream');
const archiver = require('archiver');
const { asNumber, plainText } = require('./formats.cjs');

/** 一个工作表最多 1048576 行，第一行是列名。 */
const MAX_SHEET_ROWS = 1048575;
const MAX_CELL_CHARS = 32767;

// 样式编号：0 默认，1 列名加粗，2 日期，3 日期时间，4 带毫秒的日期时间，5 时间，
// 6 整数（不用科学计数），7 带小数的大数字。
const STYLE = {
    header: 1,
    date: 2,
    datetime: 3,
    datetimeMs: 4,
    time: 5,
    integer: 6,
    bigDecimal: 7,
};

// “常规”格式最多显示 11 位，整数部分超过 11 位的数字会显示成科学计数（如 1.031E+12）。
const GENERAL_LIMIT = 1e11;

function numberStyle(number) {
    if (Math.abs(number) < GENERAL_LIMIT) return undefined;
    return Number.isInteger(number) ? STYLE.integer : STYLE.bigDecimal;
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL =
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

const STYLES_XML =
    `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">` +
    '<numFmts count="5">' +
    '<numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>' +
    '<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/>' +
    '<numFmt numFmtId="166" formatCode="yyyy-mm-dd hh:mm:ss.000"/>' +
    '<numFmt numFmtId="167" formatCode="hh:mm:ss"/>' +
    '<numFmt numFmtId="168" formatCode="0.0##"/>' +
    '</numFmts>' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="8">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="168" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

const xmlText = (text) =>
    text
        .replace(
            /[&<>"]/g,
            (c) =>
                ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
        )
        // 读 XML 时原样的回车会变成换行，要写成字符引用才能保留。
        .replace(/\r/g, '&#13;')
        // XML 里不允许的控制字符去掉。
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');

const columnLetter = (index) => {
    let s = '';
    for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) {
        s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
    }
    return s;
};

const DAY_MS = 86400000;
// Excel 的日期序号从 1899-12-30 起算；1900-03-01 之前有 Excel 自己的闰年错误，按文字写。
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const MIN_DATE = Date.UTC(1900, 2, 1);
const MAX_DATE = Date.UTC(10000, 0, 1);

const DATE_TIME =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2})(\.\d+)?)?$/;
const TIME_ONLY = /^(\d{2}):(\d{2}):(\d{2})(\.\d+)?$/;

/**
 * 日期时间文字转成 Excel 的日期序号，按文字里的时间原样，不换算时区。
 * 带时区、超出 Excel 范围或不是合法日期时返回 undefined（按文字写）。
 */
function excelDate(text) {
    const t = TIME_ONLY.exec(text);
    if (t) {
        const [h, m, s] = [Number(t[1]), Number(t[2]), Number(t[3])];
        if (h > 23 || m > 59 || s > 59) return undefined;
        const seconds = h * 3600 + m * 60 + s + Number(t[4] ?? 0);
        return { serial: seconds / 86400, style: STYLE.time };
    }
    const d = DATE_TIME.exec(text);
    if (!d) return undefined;
    const [year, month, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
    const ms = Date.UTC(year, month - 1, day);
    const check = new Date(ms);
    if (
        check.getUTCFullYear() !== year ||
        check.getUTCMonth() !== month - 1 ||
        check.getUTCDate() !== day ||
        ms < MIN_DATE ||
        ms >= MAX_DATE
    ) {
        return undefined;
    }
    const days = (ms - EXCEL_EPOCH) / DAY_MS;
    if (d[4] === undefined) return { serial: days, style: STYLE.date };
    const [h, m, s] = [Number(d[4]), Number(d[5]), Number(d[6])];
    if (h > 23 || m > 59 || s > 59) return undefined;
    const fraction = Number(d[7] ?? 0);
    return {
        serial: days + (h * 3600 + m * 60 + s + fraction) / 86400,
        style: fraction ? STYLE.datetimeMs : STYLE.datetime,
    };
}

/** 一个单元格的 XML；truncated 记录被截断的长文字。 */
function cellXml(value, kind, ref, stats) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'boolean') {
        return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
    }
    const number = asNumber(value, kind);
    if (number !== undefined) {
        const style = numberStyle(number);
        return style === undefined
            ? `<c r="${ref}"><v>${number}</v></c>`
            : `<c r="${ref}" s="${style}"><v>${number}</v></c>`;
    }
    if (kind === 'time' && typeof value === 'string') {
        const date = excelDate(value);
        if (date) {
            return `<c r="${ref}" s="${date.style}"><v>${date.serial}</v></c>`;
        }
    }
    let text = plainText(value);
    if (text.length > MAX_CELL_CHARS) {
        text = text.slice(0, MAX_CELL_CHARS);
        stats.truncatedCells += 1;
    }
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`;
}

// 中文等宽字符按两个字符宽。
const displayWidth = (text) => {
    let width = 0;
    for (const ch of text) width += ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
    return width;
};

// 按列名和第一批数据估算列宽。
function columnWidths(columns, rows) {
    return columns.map((c, i) => {
        let width = displayWidth(c.name);
        for (const row of rows.slice(0, 200)) {
            const v = row[i];
            if (v === null || v === undefined) continue;
            const w =
                c.kind === 'time'
                    ? 20
                    : displayWidth(plainText(v).slice(0, 80));
            if (w > width) width = w;
        }
        return Math.min(Math.max(width + 2, 8), 60);
    });
}

/**
 * 写到 output（可写流）。overflow：一个工作表写满后 'split' 续到下一个工作表，'stop' 停止。
 * write(rows) 返回实际写入的行数；写满且 overflow 为 'stop' 时 full 为 true。
 */
function createXlsxWriter(
    output,
    columns,
    { overflow = 'split', maxSheetRows = MAX_SHEET_ROWS } = {}
) {
    const zip = archiver('zip', { zlib: { level: 6 } });
    let failure = null;
    zip.on('error', (error) => {
        failure = failure ?? error;
    });
    zip.on('warning', (error) => {
        failure = failure ?? error;
    });
    zip.pipe(output);

    const stats = { truncatedCells: 0 };
    let sheets = 0;
    let sheet = null;
    let sheetRows = 0;
    let widths = null;
    let full = false;

    const check = () => {
        if (failure) throw failure;
    };
    const put = async (text) => {
        check();
        if (!sheet.write(text)) await once(sheet, 'drain');
        check();
    };

    const rowXml = (values, rowNumber, style) => {
        const cells = values
            .map((v, i) => {
                const ref = `${columnLetter(i)}${rowNumber}`;
                if (style !== undefined) {
                    return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xmlText(String(v))}</t></is></c>`;
                }
                return cellXml(v, columns[i]?.kind, ref, stats);
            })
            .join('');
        return `<row r="${rowNumber}">${cells}</row>`;
    };

    const openSheet = async () => {
        sheets += 1;
        sheet = new PassThrough({ highWaterMark: 1 << 20 });
        zip.append(sheet, { name: `xl/worksheets/sheet${sheets}.xml` });
        sheetRows = 0;
        const cols = widths
            .map(
                (w, i) =>
                    `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
            )
            .join('');
        await put(
            `${XML_HEAD}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
                '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
                `<sheetFormatPr defaultRowHeight="15"/>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>` +
                rowXml(
                    columns.map((c) => c.name),
                    1,
                    STYLE.header
                )
        );
    };

    const closeSheet = async () => {
        if (!sheet) return;
        await put('</sheetData></worksheet>');
        sheet.end();
        sheet = null;
    };

    return {
        get full() {
            return full;
        },
        get sheets() {
            return sheets;
        },
        stats,
        async write(rows) {
            if (full) return 0;
            if (!widths) widths = columnWidths(columns, rows);
            if (!sheet && sheets === 0) await openSheet();
            let written = 0;
            let chunk = '';
            for (const row of rows) {
                if (sheetRows >= maxSheetRows) {
                    if (chunk) await put(chunk);
                    chunk = '';
                    if (overflow !== 'split') {
                        full = true;
                        break;
                    }
                    await closeSheet();
                    await openSheet();
                }
                sheetRows += 1;
                chunk += rowXml(row, sheetRows + 1);
                written += 1;
                if (chunk.length > 1 << 18) {
                    await put(chunk);
                    chunk = '';
                }
            }
            if (chunk) await put(chunk);
            return written;
        },
        async finish() {
            if (!widths) widths = columnWidths(columns, []);
            if (sheets === 0) await openSheet();
            await closeSheet();
            const ids = Array.from({ length: sheets }, (_, i) => i + 1);
            zip.append(
                `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
                    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
                    '<Default Extension="xml" ContentType="application/xml"/>' +
                    `<Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>` +
                    `<Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/>` +
                    ids
                        .map(
                            (i) =>
                                `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="${CT}.worksheet+xml"/>`
                        )
                        .join('') +
                    '</Types>',
                { name: '[Content_Types].xml' }
            );
            zip.append(
                `${XML_HEAD}<Relationships xmlns="${NS_PKG}"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
                { name: '_rels/.rels' }
            );
            zip.append(
                `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>` +
                    ids
                        .map(
                            (i) =>
                                `<sheet name="${i === 1 ? '结果' : `结果 ${i}`}" sheetId="${i}" r:id="rId${i}"/>`
                        )
                        .join('') +
                    '</sheets></workbook>',
                { name: 'xl/workbook.xml' }
            );
            zip.append(
                `${XML_HEAD}<Relationships xmlns="${NS_PKG}">` +
                    ids
                        .map(
                            (i) =>
                                `<Relationship Id="rId${i}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`
                        )
                        .join('') +
                    `<Relationship Id="rId${sheets + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
                    '</Relationships>',
                { name: 'xl/_rels/workbook.xml.rels' }
            );
            zip.append(STYLES_XML, { name: 'xl/styles.xml' });
            await zip.finalize();
            check();
        },
        abort() {
            sheet?.destroy();
            zip.abort();
        },
    };
}

module.exports = { createXlsxWriter, excelDate, MAX_SHEET_ROWS };
