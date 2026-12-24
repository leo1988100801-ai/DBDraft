#!/bin/sh
# DBDraft command line (server edition): runs lib/dbdraft.cjs with the bundled Node.
# Config and saved passwords live in ~/.config/dbdraft (override with DBDRAFT_HOME).
self=$(readlink -f "$0")
root=$(dirname "$(dirname "$self")")
DBDRAFT_LAUNCHER="$self"
export DBDRAFT_LAUNCHER
exec "$root/lib/node/bin/node" --disable-warning=ExperimentalWarning "$root/lib/dbdraft.cjs" "$@"
