#!/bin/sh
# The first line is the bundled bridge. Subsequent lines are JSON on the same pipe.
set -eu
IFS= read -r bridge
export PATH="$HOME/.local/bin:$PATH"
for node in /usr/lib/code-server/lib/node "$HOME"/.local/lib/code-server-*/lib/node node; do
    if "$node" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 20 ? 1 : 0)' </dev/null 2>/dev/null; then
        exec "$node" -e "$bridge"
    fi
done
echo '{"type":"error","message":"Install Node.js 20+ in WSL or check the code-server installation."}'
exit 20
