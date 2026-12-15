// Agent 工具的 mcp.json：只增删指定的一项，其他内容原样保留。

/** 解析 mcp.json 的文本；空文本当作空配置。解析不了时返回原因。 */
function parseMcpConfig(text) {
    if (!text || !text.trim()) return { config: {} };
    let config;
    try {
        config = JSON.parse(text);
    } catch {
        return { error: '不是合法的 JSON' };
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
        return { error: '内容不是 JSON 对象' };
    }
    const servers = config.mcpServers;
    if (
        servers !== undefined &&
        (!servers || typeof servers !== 'object' || Array.isArray(servers))
    ) {
        return { error: 'mcpServers 不是对象' };
    }
    return { config };
}

const withServer = (config, name, entry) => ({
    ...config,
    mcpServers: { ...(config.mcpServers ?? {}), [name]: entry },
});

const withoutServer = (config, name) => {
    const servers = { ...(config.mcpServers ?? {}) };
    delete servers[name];
    return { ...config, mcpServers: servers };
};

/** 按原文件的换行符写回。 */
const serializeMcpConfig = (config, previousText) => {
    const eol = previousText?.includes('\r\n') ? '\r\n' : '\n';
    return `${JSON.stringify(config, null, 2).replace(/\n/g, eol)}${eol}`;
};

const sameEntry = (a, b) =>
    !!a &&
    a.command === b.command &&
    JSON.stringify(a.args ?? []) === JSON.stringify(b.args ?? []);

module.exports = {
    parseMcpConfig,
    withServer,
    withoutServer,
    serializeMcpConfig,
    sameEntry,
};
