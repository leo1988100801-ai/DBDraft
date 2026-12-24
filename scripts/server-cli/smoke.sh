#!/bin/sh
# Smoke test for the server edition, run in CI containers after installing a package.
# Usage: smoke.sh [dbdraft command]   (default: dbdraft on PATH)
# Needs `script` (util-linux) to answer the interactive prompts through a pseudo terminal.
set -eu

DBDRAFT=$(command -v "${1:-dbdraft}")
ROOT=$(dirname "$(dirname "$(readlink -f "$DBDRAFT")")")
NODE="$ROOT/lib/node/bin/node"
WORK=$(mktemp -d)
export HOME="$WORK/home"
mkdir -p "$HOME"
cd "$WORK"

step() { printf '\n==== %s\n' "$*"; }
fail() { printf 'FAILED: %s\n' "$*" >&2; exit 1; }

# Run a command expecting exit code $1; the rest is the command.
expect_code() {
    want=$1
    shift
    set +e
    "$@" >"$WORK/out.txt" 2>"$WORK/err.txt"
    got=$?
    set -e
    cat "$WORK/out.txt" "$WORK/err.txt"
    [ "$got" -eq "$want" ] || fail "exit code $got, expected $want: $*"
}

# Answer one prompt in a pseudo terminal: tty_answer <text> <command line>
tty_answer() {
    (sleep 2; printf '%s\r' "$1"; sleep 5) | script -qec "$2" /dev/null
}

# Print a field of the JSON on stdin: json <js expression on r>
json() { "$NODE" -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log($1)"; }

perm() { stat -c %a "$1"; }

step "version"
"$DBDRAFT" --version
command -v script >/dev/null || fail "script (util-linux) is missing"

step "sample SQLite database"
"$NODE" -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('$WORK/demo.db');
db.exec(\"create table customers(id integer primary key, name text not null);\
 create table orders(id integer primary key, customer_id integer references customers(id), amount real);\
 insert into customers(name) values ('a'),('b');\
 insert into orders(customer_id, amount) values (1, 1.5),(1, 2.5),(2, 3);\")
"
cat >"$WORK/demo.ini" <<EOF
[演示库]
type = sqlite
host = $WORK/demo.db
env = test
EOF

step "new --from-conn (SQLite)"
"$DBDRAFT" new demo.dbm --from-conn 演示库 --conn-file demo.ini
P="--project $WORK/demo.dbm"

step "info / tables / ddl"
"$DBDRAFT" info $P --format table
[ "$("$DBDRAFT" info $P | json 'r.tableCount')" = "2" ] || fail "tableCount"
"$DBDRAFT" tables $P --format table
"$DBDRAFT" ddl $P | grep -qi 'create table' || fail "ddl"

step "query is refused before conn allow"
expect_code 3 "$DBDRAFT" query "select count(*) as n from orders" --conn 演示库 $P
grep -q 'conn allow' "$WORK/err.txt" || fail "hint should mention conn allow"

step "conn allow is refused without a terminal"
expect_code 3 sh -c "echo 演示库 | '$DBDRAFT' conn allow 演示库 $P"

step "conn allow with a wrong answer"
tty_answer "wrong" "'$DBDRAFT' conn allow 演示库 $P" || true
expect_code 3 "$DBDRAFT" query "select count(*) as n from orders" --conn 演示库 $P

step "conn allow confirmed in a terminal"
tty_answer "演示库" "'$DBDRAFT' conn allow 演示库 $P"

step "query"
"$DBDRAFT" query "select count(*) as n from orders" --conn 演示库 $P >"$WORK/q.json"
cat "$WORK/q.json"
[ "$(json 'r.rows[0][0]' <"$WORK/q.json")" = "3" ] || fail "query result"
expect_code 3 "$DBDRAFT" query "delete from orders" --conn 演示库 $P

step "password: refused as an argument"
"$DBDRAFT" new pg.dbm --db postgresql
Q="--project $WORK/pg.dbm"
expect_code 2 "$DBDRAFT" conn add --name 测试库 --host 127.0.0.1 --user reader --password x $Q
"$DBDRAFT" conn add --name 测试库 --host 127.0.0.1 --user reader --database demo --env test $Q </dev/null
[ "$("$DBDRAFT" info $Q | json 'r.connections[0].passwordSaved')" = "false" ] || fail "no password yet"

step "conn password in a terminal"
tty_answer "Smoke-Secret-42" "'$DBDRAFT' conn password 测试库 $Q"
[ "$("$DBDRAFT" info $Q | json 'r.connections[0].passwordSaved')" = "true" ] || fail "password saved"

step "file permissions"
CONF="$HOME/.config/dbdraft"
ls -la "$CONF"
[ "$(perm "$CONF")" = "700" ] || fail "config dir should be 700"
[ "$(perm "$CONF/connection-secrets.json")" = "600" ] || fail "secrets file should be 600"
[ "$(perm "$CONF/secret.key")" = "600" ] || fail "key file should be 600"
if grep -q 'Smoke-Secret-42' "$CONF/connection-secrets.json"; then fail "password stored in plain text"; fi

step "password from an environment variable"
"$DBDRAFT" conn add --name 预发库 --host 127.0.0.1 --user reader --env staging $Q </dev/null
VAR=$("$DBDRAFT" info $Q | json "r.connections.find((c) => c.name === '预发库').passwordEnv")
echo "$VAR"
[ "$("$DBDRAFT" info $Q | json "r.connections.find((c) => c.name === '预发库').passwordSaved")" = "false" ] || fail "env not set yet"
[ "$(env "$VAR=from-env" "$DBDRAFT" info $Q | json "r.connections.find((c) => c.name === '预发库').passwordSaved")" = "true" ] || fail "password from env"

step "conn deny"
"$DBDRAFT" conn deny 演示库 $P
expect_code 3 "$DBDRAFT" query "select 1" --conn 演示库 $P

printf '\nAll smoke tests passed.\n'
