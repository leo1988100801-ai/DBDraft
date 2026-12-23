// CSV 流式读取：按块解码、解析，逐批交出行；内存只跟一批的大小有关，不随文件行数增长。
// 编码自动识别：BOM 优先，没有 BOM 时按 UTF-8 解不通就当 GBK（Windows 中文版 Excel 另存的 CSV）。
const fs = require('node:fs');

const SAMPLE_BYTES = 64 * 1024;
const DELIMITERS = [',', '\t', ';', '|'];
const ENCODINGS = new Set(['utf-8', 'gbk', 'utf-16le', 'utf-16be']);

async function readSample(file) {
    const handle = await fs.promises.open(file, 'r');
    try {
        const buffer = Buffer.alloc(SAMPLE_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, SAMPLE_BYTES, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

function bomOf(sample) {
    if (sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) {
        return { encoding: 'utf-8', skip: 3 };
    }
    if (sample[0] === 0xff && sample[1] === 0xfe) {
        return { encoding: 'utf-16le', skip: 2 };
    }
    if (sample[0] === 0xfe && sample[1] === 0xff) {
        return { encoding: 'utf-16be', skip: 2 };
    }
    return null;
}

// 样本末尾可能截断了一个多字节字符，去掉最后几个字节再判断。
function looksUtf8(sample) {
    let end = sample.length;
    if (end === SAMPLE_BYTES) {
        while (end > 0 && (sample[end - 1] & 0xc0) === 0x80) end--;
        if (end > 0 && sample[end - 1] >= 0xc0) end--;
    }
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(
            sample.subarray(0, end)
        );
        return true;
    } catch {
        return false;
    }
}

// 第一条记录里（引号外）出现最多的分隔符。
function guessDelimiter(text) {
    const counts = new Map(DELIMITERS.map((d) => [d, 0]));
    let quoted = false;
    for (const ch of text) {
        if (ch === '"') quoted = !quoted;
        else if (!quoted && (ch === '\n' || ch === '\r')) break;
        else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
    }
    let best = ',';
    for (const [d, n] of counts) if (n > counts.get(best)) best = d;
    return best;
}

/** 识别编码和分隔符。encoding、delimiter 为 auto 或空时自动判断。 */
async function detectCsv(file, { encoding, delimiter } = {}) {
    const sample = await readSample(file);
    const bom = bomOf(sample);
    let chosen = ENCODINGS.has(encoding) ? encoding : undefined;
    if (!chosen)
        chosen = bom?.encoding ?? (looksUtf8(sample) ? 'utf-8' : 'gbk');
    const skip = bom && bom.encoding === chosen ? bom.skip : 0;
    const text = new TextDecoder(chosen).decode(sample.subarray(skip));
    const sep =
        typeof delimiter === 'string' && delimiter.length === 1
            ? delimiter
            : guessDelimiter(text);
    return { encoding: chosen, delimiter: sep, bom: skip > 0 };
}

/**
 * 逐批读出记录：每批是 [{ line, values }]，line 是记录在文件里的序号（从 1 开始，含列名行）。
 * 空行跳过。引号里可以有分隔符、换行和成对的双引号。
 */
async function* readCsv(file, options = {}) {
    const { encoding, delimiter } = await detectCsv(file, options);
    const decoder = new TextDecoder(encoding);
    const stream = fs.createReadStream(file, { highWaterMark: 256 * 1024 });
    let field = '';
    let record = [];
    let quoted = false;
    let afterQuote = false;
    let pendingCr = false;
    let line = 0;
    let first = true;
    let batch = [];
    const endField = () => {
        record.push(field);
        field = '';
        afterQuote = false;
    };
    const endRecord = () => {
        endField();
        line += 1;
        if (!(record.length === 1 && record[0] === '')) {
            batch.push({ line, values: record });
        }
        record = [];
    };
    const feed = (text) => {
        for (let i = 0; i < text.length; i++) {
            let ch = text[i];
            if (pendingCr) {
                pendingCr = false;
                if (ch === '\n') continue;
            }
            if (quoted) {
                if (ch === '"') {
                    if (i + 1 < text.length) {
                        if (text[i + 1] === '"') {
                            field += '"';
                            i++;
                        } else {
                            quoted = false;
                            afterQuote = true;
                        }
                    } else {
                        // 块尾的引号：看下一块的第一个字符再决定。
                        quoted = false;
                        afterQuote = true;
                    }
                } else {
                    field += ch;
                }
                continue;
            }
            if (afterQuote && ch === '"') {
                // 跨块的成对引号："" 被块边界分开。
                field += '"';
                quoted = true;
                afterQuote = false;
                continue;
            }
            if (ch === delimiter) {
                endField();
            } else if (ch === '\n' || ch === '\r') {
                if (ch === '\r') pendingCr = true;
                endRecord();
            } else if (ch === '"' && field === '' && !afterQuote) {
                quoted = true;
            } else {
                field += ch;
            }
        }
    };
    try {
        for await (const chunk of stream) {
            let text = decoder.decode(chunk, { stream: true });
            if (first) {
                first = false;
                if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
            }
            feed(text);
            if (batch.length) {
                const out = batch;
                batch = [];
                yield out;
            }
        }
        feed(decoder.decode());
        if (field !== '' || record.length || quoted) endRecord();
        if (batch.length) yield batch;
    } finally {
        stream.destroy();
    }
}

module.exports = { readCsv, detectCsv };
