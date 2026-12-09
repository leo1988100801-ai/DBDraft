const CONNECT_TIMEOUT_MS = 15000;
const QUERY_TIMEOUT_MS = 300000;
// 查询结果最多读取的行数，超过时停止并提示。
const MAX_RESULT_ROWS = 500000;

// 粘贴来的主机地址常带空格、换行或零宽字符，会导致域名解析失败（ENOTFOUND）。
const invisible = /[\s\u200b-\u200d\u2060\ufeff]/g;

function normalizeConnection(connection) {
    const host = String(connection?.host ?? '')
        .replace(invisible, '')
        .replace(/^[a-z]+:\/\//i, '')
        .replace(/\/.*$/, '');
    return {
        ...connection,
        host,
        user: connection?.user?.trim(),
        database: connection?.database?.trim(),
        port: Number(String(connection?.port ?? '').trim()) || undefined,
    };
}

function explainNetworkError(error, connection) {
    const target = `${connection.host}${connection.port ? ':' + connection.port : ''}`;
    const hints = {
        ENOTFOUND: `找不到主机 ${connection.host}（域名解析失败）。请检查地址是否写错；如果是内网地址，需要先连上 VPN 或公司网络。`,
        EAI_AGAIN: `暂时无法解析主机 ${connection.host}，请检查网络/DNS 后重试。`,
        ECONNREFUSED: `${target} 拒绝连接，请检查端口是否正确、数据库是否允许外部访问。`,
        ETIMEDOUT: `连接 ${target} 超时。常见原因：本机 IP 不在数据库白名单里，或需要 VPN。`,
        ECONNRESET: `与 ${target} 的连接被断开，可能需要开启/关闭 SSL，或被防火墙拦截。`,
    };
    const hint = hints[error?.code];
    if (!hint) return error;
    const wrapped = new Error(`${hint}\n（原始错误：${error.message}）`);
    wrapped.code = error.code;
    return wrapped;
}

module.exports = {
    CONNECT_TIMEOUT_MS,
    QUERY_TIMEOUT_MS,
    MAX_RESULT_ROWS,
    normalizeConnection,
    explainNetworkError,
};
