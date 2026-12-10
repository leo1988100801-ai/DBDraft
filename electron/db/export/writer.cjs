// 把结果写进文件：先写到同目录的临时文件，写完再改名为目标文件；
// 取消或出错时删掉临时文件，原有的同名文件不受影响。
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { once } = require('node:events');
const {
    csvLine,
    jsonValue,
    uniqueNames,
    markdownHeader,
    markdownLine,
    qualifiedTable,
    insertStatement,
    isBinaryPreview,
} = require('./formats.cjs');
const { createXlsxWriter, MAX_SHEET_ROWS } = require('./xlsx.cjs');

const FORMATS = ['csv', 'xlsx', 'json', 'markdown', 'sql'];
const DEFAULT_ROWS_PER_INSERT = 100;

const partPath = (file) => `${file}.part`;

// 文本格式：每种格式给出开头、每批行和结尾的文字。
function textFormat(format, columns, databaseType, options) {
    switch (format) {
        case 'csv': {
            const csv = {
                delimiter: options.delimiter ?? ',',
                nullText: options.nullText ?? '',
            };
            const header =
                options.header === false
                    ? ''
                    : csvLine(
                          columns.map((c) => c.name),
                          csv
                      );
            return {
                head: `${options.bom === false ? '' : '\ufeff'}${header}`,
                rows: (rows) => rows.map((row) => csvLine(row, csv)).join(''),
                tail: () => '',
            };
        }
        case 'json': {
            const names = uniqueNames(columns);
            const object = (row) =>
                JSON.stringify(
                    Object.fromEntries(
                        names.map((n, i) => [
                            n,
                            jsonValue(row[i], columns[i]?.kind),
                        ])
                    )
                );
            if (options.style === 'lines') {
                return {
                    head: '',
                    rows: (rows) => rows.map((r) => `${object(r)}\n`).join(''),
                    tail: () => '',
                };
            }
            let first = true;
            return {
                head: '[',
                rows: (rows) =>
                    rows
                        .map((r) => {
                            const text = `${first ? '\n' : ',\n'}${object(r)}`;
                            first = false;
                            return text;
                        })
                        .join(''),
                tail: () => (first ? ']\n' : '\n]\n'),
            };
        }
        case 'markdown':
            return {
                head: markdownHeader(columns),
                rows: (rows) => rows.map(markdownLine).join(''),
                tail: () => '',
            };
        case 'sql': {
            const table = qualifiedTable(options.table, databaseType);
            const per = Math.max(
                1,
                Math.floor(
                    Number(options.rowsPerInsert) || DEFAULT_ROWS_PER_INSERT
                )
            );
            let pending = [];
            const flush = (all) => {
                let text = '';
                while (pending.length >= per || (all && pending.length)) {
                    text += insertStatement(
                        table,
                        columns,
                        pending.splice(0, per),
                        databaseType
                    );
                }
                return text;
            };
            return {
                head: '',
                rows: (rows) => {
                    pending.push(...rows);
                    return flush(false);
                },
                tail: () => flush(true),
            };
        }
        default:
            throw new Error(`不支持的导出格式：${format}`);
    }
}

/**
 * 打开一个导出。options 按格式：
 * csv { delimiter, header, bom, nullText }；json { style: 'array' | 'lines' }；
 * sql { table, rowsPerInsert }；xlsx { overflow: 'split' | 'stop' }。
 */
async function createExportWriter({
    file,
    format,
    columns,
    databaseType,
    options = {},
}) {
    if (!FORMATS.includes(format))
        throw new Error(`不支持的导出格式：${format}`);
    if (!columns?.length) throw new Error('没有可以导出的列');
    const text =
        format === 'xlsx'
            ? null
            : textFormat(format, columns, databaseType, options);
    const part = partPath(file);
    const output = fs.createWriteStream(part);
    let failure = null;
    output.on('error', (error) => {
        failure = failure ?? error;
    });
    await once(output, 'open');

    const xlsx =
        format === 'xlsx'
            ? createXlsxWriter(output, columns, {
                  overflow: options.overflow,
                  maxSheetRows: options.maxSheetRows ?? MAX_SHEET_ROWS,
              })
            : null;
    let rows = 0;
    let binaryPreviews = 0;
    let finished = false;

    const put = async (chunk) => {
        if (failure) throw failure;
        // 等待 drain 时出错，once 会直接抛出。
        if (chunk && !output.write(chunk)) await once(output, 'drain');
        if (failure) throw failure;
    };

    if (text) await put(text.head);

    return {
        /** 写入一批行；Excel 写满且设为停止时只写入一部分，返回实际写入的行数。 */
        async write(batch) {
            if (!batch.length) return 0;
            for (const row of batch) {
                for (const v of row)
                    if (isBinaryPreview(v)) binaryPreviews += 1;
            }
            const written = xlsx ? await xlsx.write(batch) : batch.length;
            if (text) await put(text.rows(batch));
            rows += written;
            return written;
        },
        get full() {
            return !!xlsx?.full;
        },
        async finish() {
            if (xlsx) await xlsx.finish();
            else await put(text.tail());
            if (!xlsx) output.end();
            if (!output.closed) await once(output, 'close');
            if (failure) throw failure;
            await fsp.rename(part, file).catch((error) => {
                throw ['EBUSY', 'EPERM', 'EACCES'].includes(error.code)
                    ? new Error(`无法写入 ${file}：文件可能正被其他程序打开`)
                    : error;
            });
            finished = true;
            const { size } = await fsp.stat(file);
            return {
                rows,
                bytes: size,
                ...(xlsx ? { sheets: xlsx.sheets, full: xlsx.full } : {}),
                ...(xlsx?.stats.truncatedCells
                    ? { truncatedCells: xlsx.stats.truncatedCells }
                    : {}),
                ...(binaryPreviews ? { binaryPreviews } : {}),
            };
        },
        async abort() {
            if (finished) return;
            xlsx?.abort();
            output.destroy();
            if (!output.closed) await once(output, 'close').catch(() => {});
            await fsp.rm(part, { force: true }).catch(() => {});
        },
    };
}

module.exports = { createExportWriter, FORMATS, partPath };
