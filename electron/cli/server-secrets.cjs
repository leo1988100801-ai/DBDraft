// 服务器版命令行的密码加密：AES-256-GCM，密钥是第一次用时随机生成的本机密钥文件（只有本用户能读）。
// 密文格式 v1:<base64(12 字节 IV | 16 字节校验 | 密文)>。
const fs = require('node:fs');
const path = require('node:path');
const {
    randomBytes,
    createCipheriv,
    createDecipheriv,
} = require('node:crypto');

const KEY_FILE = 'secret.key';
const PREFIX = 'v1:';

function loadOrCreateKey(dir) {
    const file = path.join(dir, KEY_FILE);
    try {
        const key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
        if (key.length === 32) return key;
        throw new Error(`密钥文件已损坏：${file}`);
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = randomBytes(32);
    try {
        // wx：两个进程同时第一次运行时只有一个能建出文件，另一个读它的。
        fs.writeFileSync(file, `${key.toString('base64')}\n`, {
            mode: 0o600,
            flag: 'wx',
        });
    } catch (error) {
        if (error?.code === 'EEXIST') return loadOrCreateKey(dir);
        throw error;
    }
    return key;
}

/** 给 connection-secrets.cjs 用的加密方式；密钥在第一次加密或解密时才读或生成。 */
function createFileCipher(dir) {
    let key = null;
    const keyOf = () => (key ??= loadOrCreateKey(dir));
    return {
        available: () => true,
        encrypt: (plain) => {
            const iv = randomBytes(12);
            const c = createCipheriv('aes-256-gcm', keyOf(), iv);
            const body = Buffer.concat([
                c.update(String(plain), 'utf8'),
                c.final(),
            ]);
            return (
                PREFIX +
                Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')
            );
        },
        decrypt: (cipher) => {
            if (!String(cipher).startsWith(PREFIX)) {
                throw new Error('不认识的密文格式');
            }
            const raw = Buffer.from(
                String(cipher).slice(PREFIX.length),
                'base64'
            );
            const d = createDecipheriv(
                'aes-256-gcm',
                keyOf(),
                raw.subarray(0, 12)
            );
            d.setAuthTag(raw.subarray(12, 28));
            return Buffer.concat([
                d.update(raw.subarray(28)),
                d.final(),
            ]).toString('utf8');
        },
    };
}

module.exports = { createFileCipher, KEY_FILE };
