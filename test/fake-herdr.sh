#!/usr/bin/env bash
fixtures="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/fixtures" && pwd)"
if [[ "$*" == "machine list --json" ]]; then
    cat "$HOME/fake-machines.json" 2>/dev/null || echo '[]'
    exit 0
fi
if [[ "$1" == "--machine" ]]; then
    id="$2"
    shift 2
    echo "$id $*" >> "$HOME/fake-machine.log"
    if [[ "$*" == "agent list" ]]; then
        cat "$HOME/fake-$id.json" 2>/dev/null
        exit $?
    fi
    if [[ "$1 $2" == "agent focus" ]]; then
        exit 0
    fi
    exit 1
fi
args=" $* "
if [[ "$args" == *" agent list "* ]]; then
    cat "$HOME/fake-agent-list.json" 2>/dev/null || cat "$fixtures/agent-list.synthetic-blocked.json"
    exit 0
fi
if [[ "$args" == *" status server "* ]]; then
    echo "status: running"
    echo "socket: $HOME/fake-herdr.sock"
    exit 0
fi
if [[ "$args" == *" agent focus "* ]]; then
    echo "${*: -1}" >> "$HOME/fake-focus.log"
    exit 0
fi
printf 'fake herdr client: %s\n' "$*"
while true; do sleep 3600; done
