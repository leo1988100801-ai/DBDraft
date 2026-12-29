# DBDraft 远程 MCP 服务（服务器版命令行，HTTP 方式）。
# 在仓库根目录构建：docker build -f deploy/server/Dockerfile -t dbdraft-server .
# 运行时只需要：/projects 放 .dbm 项目（建议只读挂载），/config 保存连接授权和加密后的密码，
# 访问令牌用 DBDRAFT_MCP_TOKEN_FILE（secret 文件）或 DBDRAFT_MCP_TOKEN 提供。

FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
# 不执行安装脚本：不下载 Electron，也不编译 ssh2 可选的原生模块（服务器版用纯 JS 实现）。
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN node scripts/build-server-cli.mjs --skip-node \
    && mv release-server/dbdraft-*-linux-x64 /out

FROM node:24-bookworm-slim
ENV DBDRAFT_HOME=/config
COPY --from=build /out /opt/dbdraft
# 不带 Node：启动脚本要的 lib/node/bin/node 指向镜像里的 Node。
RUN mkdir -p /opt/dbdraft/lib/node/bin \
    && ln -s /usr/local/bin/node /opt/dbdraft/lib/node/bin/node \
    && ln -s /opt/dbdraft/bin/dbdraft /usr/local/bin/dbdraft \
    && groupadd --system --gid 10001 dbdraft \
    && useradd --system --uid 10001 --gid dbdraft --home-dir /config --shell /usr/sbin/nologin dbdraft \
    && mkdir -p /projects /config \
    && chown dbdraft:dbdraft /config \
    && chmod 700 /config
USER dbdraft
WORKDIR /projects
VOLUME ["/config"]
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8765/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["dbdraft"]
# 容器里要监听 0.0.0.0，宿主机上只把端口映射到 127.0.0.1 或只给 Nginx 用。
CMD ["mcp", "--http", "--dir", "/projects", "--host", "0.0.0.0", "--port", "8765"]
