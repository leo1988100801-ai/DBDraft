#!/bin/bash
# Smoke test for the DBDraft remote MCP image (CI): build a sample project, grant the
# connection in a pseudo terminal, start the container with a token file and call it over HTTP.
# Usage: smoke-docker.sh [image]   Needs docker, curl, jq, openssl and script (util-linux).
set -euo pipefail

IMAGE=${1:-dbdraft-server:ci}
NAME=dbdraft-smoke
PORT=18765
WORK=$(mktemp -d)
VOLUME=dbdraft-smoke-config
BASE="http://127.0.0.1:$PORT"

step() { printf '\n==== %s\n' "$*"; }
fail() {
    printf 'FAILED: %s\n' "$*" >&2
    docker logs "$NAME" 2>&1 | tail -n 20 >&2 || true
    exit 1
}
cleanup() {
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    docker volume rm -f "$VOLUME" >/dev/null 2>&1 || true
    rm -rf "$WORK"
}
trap cleanup EXIT

mkdir -p "$WORK/projects"
chmod 777 "$WORK/projects"
docker volume create "$VOLUME" >/dev/null
RUN=(docker run --rm -v "$WORK/projects:/projects" -v "$VOLUME:/config")

step "sample SQLite database and project"
"${RUN[@]}" --entrypoint node "$IMAGE" -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/projects/demo.db');
db.exec(\"create table customers(id integer primary key, name text not null);\
 create table orders(id integer primary key, customer_id integer references customers(id), amount real);\
 insert into customers(name) values ('a'),('b');\
 insert into orders(customer_id, amount) values (1, 1.5),(1, 2.5),(2, 3);\")
"
printf '[demo]\ntype = sqlite\nhost = /projects/demo.db\nenv = test\n' >"$WORK/projects/demo.ini"
"${RUN[@]}" "$IMAGE" new demo.dbm --from-conn demo --conn-file demo.ini
rm "$WORK/projects/demo.ini"

step "conn allow in a terminal"
(sleep 3; printf 'demo\r'; sleep 5) |
    script -qec "docker run --rm -it -v $WORK/projects:/projects:ro -v $VOLUME:/config $IMAGE conn allow demo --project /projects/demo.dbm" /dev/null

step "start the server"
TOKEN=$(openssl rand -hex 32)
printf '%s\n' "$TOKEN" >"$WORK/token"
chmod 644 "$WORK/token"
docker run -d --name "$NAME" --init --read-only --tmpfs /tmp \
    -p "127.0.0.1:$PORT:8765" \
    -e DBDRAFT_MCP_TOKEN_FILE=/run/secrets/token \
    -v "$WORK/token:/run/secrets/token:ro" \
    -v "$WORK/projects:/projects:ro" \
    -v "$VOLUME:/config" \
    "$IMAGE" >/dev/null
for _ in $(seq 1 30); do
    curl -fsS "$BASE/healthz" >/dev/null 2>&1 && break
    sleep 1
done
curl -fsS "$BASE/healthz" | tee /dev/stderr | jq -e '.status == "ok"' >/dev/null || fail "healthz"

code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
mcp() { curl -sS -X POST "$BASE/mcp" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' "$@"; }
INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'

step "token required"
[ "$(code -X POST "$BASE/mcp" -H 'Content-Type: application/json' -d "$INIT")" = 401 ] || fail "no token should be 401"
[ "$(code -X POST "$BASE/mcp" -H 'Content-Type: application/json' -H 'Authorization: Bearer wrong-token-wrong-token' -d "$INIT")" = 401 ] || fail "wrong token should be 401"
[ "$(code -X POST "$BASE/mcp" -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -H 'Origin: https://evil.example' -d "$INIT")" = 403 ] || fail "browser origin should be 403"

step "initialize"
AUTH=(-H "Authorization: Bearer $TOKEN")
SID=$(mcp "${AUTH[@]}" -D - -o "$WORK/init.json" -d "$INIT" | tr -d '\r' | awk -F': ' 'tolower($1) == "mcp-session-id" { print $2 }')
cat "$WORK/init.json"
[ -n "$SID" ] || fail "no Mcp-Session-Id"
jq -e '.result.serverInfo.name == "dbdraft"' "$WORK/init.json" >/dev/null || fail "initialize"
S=("${AUTH[@]}" -H "Mcp-Session-Id: $SID")
[ "$(code -X POST "$BASE/mcp" "${S[@]}" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"notifications/initialized"}')" = 202 ] || fail "notification should be 202"

step "tools"
call() { mcp "${S[@]}" -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}"; }
mcp "${S[@]}" -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | jq -r '.result.tools[].name' | tee "$WORK/tools.txt"
grep -qx list_projects "$WORK/tools.txt" || fail "list_projects missing"
if grep -qx export_query "$WORK/tools.txt"; then fail "export_query should be hidden"; fi
call list_projects '{}' | jq -r '.result.content[0].text' | tee /dev/stderr | jq -e '.projects[0].name == "demo" and .projects[0].tableCount == 2' >/dev/null || fail "list_projects"
call run_query '{"project":"demo","connection":"demo","sql":"select count(*) as n from orders"}' | jq -r '.result.content[0].text' | tee /dev/stderr | jq -e '.rows[0][0] == 3' >/dev/null || fail "run_query"
call run_query '{"project":"demo","connection":"demo","sql":"delete from orders"}' | jq -e '.result.isError == true' >/dev/null || fail "write should be refused"
call get_diagram_overview '{"project":"/etc/passwd"}' | jq -e '.result.isError == true' >/dev/null || fail "path should be refused"
call get_diagram_overview '{"project":"../config/x"}' | jq -e '.result.isError == true' >/dev/null || fail "dotdot should be refused"

step "logs"
docker logs "$NAME" >"$WORK/logs.txt" 2>&1
tail -n 20 "$WORK/logs.txt"
if grep -qF "$TOKEN" "$WORK/logs.txt"; then fail "token in logs"; fi

step "graceful stop"
docker stop "$NAME" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$NAME")" = 0 ] || fail "exit code after stop"

printf '\nAll docker smoke tests passed.\n'
