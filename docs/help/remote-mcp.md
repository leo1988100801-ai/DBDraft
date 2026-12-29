# 远程 MCP 服务

3.1 中加入。在一台服务器上运行 `dbdraft mcp --http`，团队成员的 Agent（Cursor、Claude Code 等）通过 HTTPS 调用，不用每人在本机装 DBDraft、配连接。服务按 MCP 标准的 Streamable HTTP 提供，地址是 `/mcp`。

和本机 MCP 的工具相同，但远程方式更严格：

- 每个请求都要带访问令牌（`Authorization: Bearer <令牌>`），没有令牌或令牌不对返回 401；
- 默认只监听 `127.0.0.1`，对外要经 Nginx 等反向代理加 HTTPS；
- 只开放 `--dir` 目录里的项目，Agent 先用 `list_projects` 查看，调用时 `project` 只能写项目名，写路径（含 `..`、`/`、`\`）一律拒绝；
- 不提供 `export_query`、`export_dict`、`new_project`、`open_project`，其他工具没有 `out` 参数，不会在服务器上写文件；
- 查询和命令行一样只执行只读语句，连接要在服务器上授权并保存密码；
- 拒绝带 `Origin` 头的请求（浏览器发来的），防止网页借用户的浏览器访问；
- 访问日志写到标准错误：时间、方法、地址、状态码、耗时和会话号的前 8 位，不记录令牌和请求内容。

工具和参数见 [MCP 工具参考 · 远程方式](./mcp-reference.md#远程方式http)。

## 启动参数

```bash
DBDRAFT_MCP_TOKEN=<令牌> dbdraft mcp --http --dir /srv/dbdraft/projects --port 8765
```

| 参数                  | 说明                                                                        |
| --------------------- | --------------------------------------------------------------------------- |
| `--http`              | 以 HTTP 方式提供服务，必须同时写 `--dir`                                    |
| `--dir <目录>`        | 开放的项目目录，Agent 只能访问其中的 `.dbm`                                 |
| `--host <地址>`       | 监听地址，默认 `127.0.0.1`；写 `0.0.0.0` 时启动会提示只应经反向代理对外提供 |
| `--port <端口>`       | 端口，默认 `8765`                                                           |
| `--token-file <文件>` | 令牌文件，取第一行；文件其他用户也能读时提示 `chmod 600`                    |

令牌按这个顺序读取：`--token-file`，环境变量 `DBDRAFT_MCP_TOKEN_FILE` 指定的文件（容器里用 secret 文件），环境变量 `DBDRAFT_MCP_TOKEN`。没有令牌或不足 16 个字符时拒绝启动。令牌不能写在参数里（`--token` 等会被拒绝），参数会留在命令历史和进程列表里。生成令牌：

```bash
openssl rand -hex 32
```

其他约定：

- 只接受 `POST /mcp`，直接返回 JSON（不用 SSE）；通知返回 202；`DELETE /mcp` 结束会话；
- `initialize` 时发会话号（响应头 `Mcp-Session-Id`），之后的请求都要带上；会话空闲 30 分钟后失效，失效后返回 404，客户端重新 `initialize` 即可；
- `GET /healthz` 不要令牌，返回 `{"status":"ok","version":"…"}`，给负载均衡和容器健康检查用；
- 请求最大 1 MB；
- 所有会话的工具调用排队执行，同一时间只有一条查询，取消时不会停错；
- 收到 SIGINT、SIGTERM 时取消正在执行的查询，停止服务后退出（退出码 0）。

只有服务器版命令行提供 HTTP 方式；桌面版执行 `dbdraft mcp --http` 会提示改用服务器版。

## 直接装在服务器上

1. 安装服务器版命令行（见 [命令行和 MCP · 服务器版](./cli.md#服务器版linux)），建议建一个专用用户运行，如 `dbdraft`。
2. 把 `.dbm` 项目放进一个目录，如 `/srv/dbdraft/projects`，这个用户能读即可。
3. 用这个用户在终端里为每个要用的连接授权并保存密码（或改用环境变量 `DBDRAFT_PASSWORD_<连接标识>`）：

    ```bash
    sudo -u dbdraft -H dbdraft conn allow <连接名> --project /srv/dbdraft/projects/<项目>.dbm
    sudo -u dbdraft -H dbdraft conn password <连接名> --project /srv/dbdraft/projects/<项目>.dbm
    ```

4. 生成令牌：`sudo -u dbdraft sh -c 'umask 077; openssl rand -hex 32 > ~/.config/dbdraft/mcp-token'`。
5. 用 systemd 运行（`/etc/systemd/system/dbdraft-mcp.service`）：

    ```ini
    [Unit]
    Description=DBDraft MCP (HTTP)
    After=network-online.target

    [Service]
    User=dbdraft
    ExecStart=/usr/bin/dbdraft mcp --http --dir /srv/dbdraft/projects --port 8765 --token-file /home/dbdraft/.config/dbdraft/mcp-token
    Restart=on-failure
    NoNewPrivileges=true
    PrivateTmp=true
    ProtectSystem=strict
    ReadWritePaths=/home/dbdraft/.config/dbdraft
    ReadOnlyPaths=/srv/dbdraft/projects

    [Install]
    WantedBy=multi-user.target
    ```

    `sudo systemctl enable --now dbdraft-mcp`，日志用 `journalctl -u dbdraft-mcp` 查看。

6. 用 Nginx 提供 HTTPS，配置参考仓库里的 `deploy/server/nginx.conf`（把 `proxy_pass` 改成 `http://127.0.0.1:8765`）。

## 用 Docker 运行

仓库的 `deploy/server` 目录有 `Dockerfile`、`compose.yaml`（dbdraft 加 Nginx）和 `nginx.conf`：

```bash
cd deploy/server
mkdir projects certs
cp /path/to/*.dbm projects/                        # 项目
openssl rand -hex 32 > token                       # 令牌
sudo chown 10001 token && sudo chmod 400 token     # 容器里以 10001 用户运行
cp fullchain.pem privkey.pem certs/                # 证书；再把 nginx.conf 里的域名改成自己的
docker compose build
docker compose run --rm -it dbdraft conn allow <连接名> --project /projects/<项目>.dbm
docker compose run --rm -it dbdraft conn password <连接名> --project /projects/<项目>.dbm
docker compose up -d
```

- 镜像以非 root 用户运行，根文件系统只读；`/projects` 只读挂载，授权和加密后的密码保存在 `dbdraft-config` 卷（`/config`）里，删除这个卷就要重新授权；
- 令牌经 compose 的 secret 提供（`DBDRAFT_MCP_TOKEN_FILE=/run/secrets/dbdraft_mcp_token`），不出现在 `docker inspect` 的环境变量里；
- dbdraft 只在 compose 的内部网络监听，宿主机只开放 Nginx 的 80、443；
- 不用 compose 时：`docker run -d -p 127.0.0.1:8765:8765 -v /srv/dbdraft/projects:/projects:ro -v dbdraft-config:/config -e DBDRAFT_MCP_TOKEN_FILE=/run/secrets/token -v /srv/dbdraft/token:/run/secrets/token:ro dbdraft-server`；
- 镜像自带健康检查（`/healthz`），`docker ps` 里能看到状态。

## Agent 里的配置

Cursor（`.cursor/mcp.json` 或 `~/.cursor/mcp.json`）：

```json
{
    "mcpServers": {
        "dbdraft": {
            "url": "https://dbdraft.example.com/mcp",
            "headers": { "Authorization": "Bearer ${env:DBDRAFT_MCP_TOKEN}" }
        }
    }
}
```

令牌放在本机的环境变量 `DBDRAFT_MCP_TOKEN` 里，不要写进会提交到仓库的配置文件。

Claude Code：

```bash
claude mcp add --transport http dbdraft https://dbdraft.example.com/mcp --header "Authorization: Bearer $DBDRAFT_MCP_TOKEN"
```

其他支持 Streamable HTTP 的 Agent 同样填地址和 `Authorization` 头。连上后 Agent 会先调用 `list_projects`，之后用项目名调用其他工具。

## 安全建议

- 令牌等同于读库权限，只发给需要的人；怀疑泄露时换一个令牌并重启服务；
- 服务器上只授权给 Agent 用的连接，优先用只读账号；
- 不要直接把 8765 端口暴露到公网，经 Nginx 加 HTTPS，可以再用 `allow`/`deny` 限制来源网段；
- Nginx 示例配置已对 `/mcp` 限流（每个 IP 每秒 10 次，突发 20 次）；
- 执行历史和执行日志照常记录（发起方为“MCP”），可以在服务器的 `~/.config/dbdraft`（容器里是 `/config`）里查看。
