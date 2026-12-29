#!/usr/bin/env bash
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [ -z "${HERDR_PIP_INNER:-}" ]; then
    exec env HERDR_PIP_FAKE_HERDR=1 HERDR_PIP_SETTINGS="poll-interval=1" \
        "$REPO_ROOT/scripts/run-headless.sh" "$REPO_ROOT/scripts/smoke.sh"
fi

schemas="$REPO_ROOT/build/$UUID/schemas"
fixture="$REPO_ROOT/test/fixtures/agent-list.synthetic-blocked.json"
passed=0

ok() {
    echo "ok    $1"
    passed=$((passed + 1))
}

fail() {
    echo "FAIL  $1"
    [ -n "${2:-}" ] && echo "      last state: $2"
    grep -E 'JS ERROR|JS WARNING|Gjs-CRITICAL' "$HOME/shell.log" | head -20 || true
    exit 1
}

setting() {
    gsettings --schemadir "$schemas" set "$SCHEMA" "$1" "$2"
}

call() {
    gdbus call --session --dest "$DBUS_DEST" --object-path "$DBUS_PATH" --method "$DBUS_IFACE.$1" "${@:2}" >/dev/null
}

testkit() {
    gdbus call --session --dest "$DBUS_DEST" --object-path "$TESTKIT_PATH" --method "$TESTKIT_IFACE.$1" "${@:2}"
}

extension() {
    gdbus call --session --dest "$DBUS_DEST" --object-path /org/gnome/Shell \
        --method "org.gnome.Shell.Extensions.$1Extension" "$UUID" >/dev/null
}

state() {
    local raw
    raw="$(testkit DebugState 2>/dev/null)" || return 1
    raw="${raw#\(\'}"
    printf '%s' "${raw%\',\)}"
}

wait_for() {
    local deadline=$((SECONDS + ${3:-10})) json=''
    while [ "$SECONDS" -lt "$deadline" ]; do
        json="$(state || true)"
        if [ -n "$json" ] && jq -e "$2" >/dev/null 2>&1 <<<"$json"; then
            ok "$1"
            return
        fi
        sleep 0.2
    done
    fail "$1" "$json"
}

wait_file() {
    local deadline=$((SECONDS + 10))
    while [ "$SECONDS" -lt "$deadline" ]; do
        if grep -qx "$3" "$2" 2>/dev/null; then
            ok "$1"
            return
        fi
        sleep 0.2
    done
    fail "$1" "$(cat "$2" 2>/dev/null)"
}

badge_center() {
    state | jq -r '.badgeRect | "\(.[0] + (.[2] / 2 | floor)) \(.[1] + (.[3] / 2 | floor))"'
}

wait_for "badge shows the fixture counts" \
    '.status.kind == "agents" and .badgeVisible and
     ([.status.parts[] | "\(.count) \(.status)"] | join(", ")) == "1 blocked, 1 done, 1 working"'
wait_for "top bar icon is shown" '.indicator'

setting badge-dot false
wait_for "agent squares can be hidden without hiding the ring" '.badgeCells == [] and .badgeRing'
setting badge-dot true
setting badge-ring false
wait_for "full squares match the progress colors even with the ring hidden" \
    '(.badgeRing | not) and [.badgeCells[].fill] == [.ringColors.blocked, .ringColors.done, .ringColors.working] and
     (.badgeCells | all(.border == 0))'
setting badge-ring true

call OpenMenu
wait_for "OpenMenu opens the menu" '.menuOpen'
call OpenMenu
wait_for "OpenMenu again closes it" '.menuOpen | not'

read -r x y <<<"$(badge_center)"
testkit Click "$x" "$y" >/dev/null
wait_for "a real click on the badge opens the menu" '.menuReady'
testkit Click "$x" "$y" >/dev/null
sleep 0.5
wait_for "a second click closes it and leaves the badge in place" \
    '(.menuOpen | not) and (.stageGrab | not) and .badgePosition == [-1, -1]'

call Focus wA:p1
wait_file "Focus runs herdr agent focus" "$HOME/fake-focus.log" 'wA:p1'

read -r x y <<<"$(badge_center)"
testkit Click "$x" "$y" >/dev/null
wait_for "clicking the badge opens the menu again" '.menuReady'
read -r ix iy <<<"$(state | jq -r '.menuItems[1] | "\(.[0]) \(.[1])"')"
testkit Click "$ix" "$iy" >/dev/null
wait_file "picking an agent in the menu focuses it" "$HOME/fake-focus.log" 'w7:pB'
wait_for "and closes the menu without leaving a grab behind" '(.menuOpen | not) and (.stageGrab | not)'
testkit Click 600 600 >/dev/null
sleep 0.5
wait_for "a click elsewhere afterwards does not reopen the menu" '.menuOpen | not'

read -r x y <<<"$(badge_center)"
testkit Drag "$x" "$y" 900 500 >/dev/null
wait_for "dragging moves the badge and saves the position" \
    '.badgePosition[0] >= 0 and .badgePosition[0] < 0.6 and .menuOpen == false'
hover_box="$(state | jq -c '.badgePaintBox')"
read -r sx sy <<<"$(state | jq -r '.badgeRect | "\(.[0] - 8) \(.[1] + (.[3] / 2 | floor))"')"
testkit Click "$sx" "$sy" >/dev/null
wait_for "the shadow ignores clicks and stays in the redraw area when hover ends" \
    "(.menuOpen | not) and (.stageGrab | not) and .badgePaintBox != null and .badgePaintBox == $hover_box"
read -r x y <<<"$(badge_center)"
testkit Drag "$x" "$y" 900 2 >/dev/null
wait_for "dropping on the top bar keeps the badge there with its ring visible" \
    '.badgePosition[1] == 0 and .badgeRect[1] == 4 and .badgeRing'
testkit Click 900 12 >/dev/null
wait_for "the part of the badge over the panel takes clicks" '.menuReady'
call OpenMenu
wait_for "the menu closes over the panel" '.menuRect == null and (.stageGrab | not)'
setting badge-position '(0.25, 1.0)'
wait_for "badge moves to the bottom edge" '.badgePosition == [0.25, 1]'
read -r x y <<<"$(badge_center)"
testkit Click "$x" "$y" >/dev/null
wait_for "at the bottom edge the popup opens beside the badge and stays on screen" \
    '.menuReady and .menuRect[0] >= .badgeRect[0] + .badgeRect[2] and
     .menuRect[1] + .menuRect[3] > .badgeRect[1] and
     .menuRect[1] + .menuRect[3] <= .badgeRect[1] + .badgeRect[3] + 4'
call OpenMenu
wait_for "the bottom-edge popup closes" '.menuRect == null and (.stageGrab | not)'
setting badge-position '(-1.0, -1.0)'
setting badge-monitor "''"
wait_for "resetting the position puts it back in the corner" '.badgePosition == [-1, -1]'

call OpenMenu
wait_for "menu open before dragging" '.menuReady'
read -r x y <<<"$(badge_center)"
testkit Drag "$x" "$y" 900 500 >/dev/null
wait_for "dragging with the menu open closes it and moves the badge" \
    '.badgePosition[0] >= 0 and .badgePosition[0] < 0.6 and (.menuOpen | not) and (.stageGrab | not)'
setting badge-position '(-1.0, -1.0)'
setting badge-monitor "''"
wait_for "position reset again" '.badgePosition == [-1, -1]'

wait_for "the event stream is live" '.live'
if grep -qF '"pane_id":"wB:p1"' "$HOME/fake-subscribe.log"; then
    ok "it subscribes to each agent's status"
else
    fail "it subscribes to each agent's status" "$(cat "$HOME/fake-subscribe.log")"
fi

setting badge-position '(0.25, 0.0)'
jq '(.result.agents[] | select(.agent_status == "working")).agent_status = "done"' "$fixture" \
    >"$HOME/fake-agent-list.json"
touch "$HOME/fake-event"
wait_for "an agent that becomes done shows a toast" '(.toast // "") | test("is done")' 5
wait_for "the toast can overlap the top bar" \
    '.toastRect != null and .toastRect[3] > 0 and .toastRect[1] >= 0 and .toastRect[1] < 16'
setting badge-position '(-1.0, -1.0)'
jq '(.result.agents[] | select(.pane_id == "wB:p1")).agent_status = "blocked"' "$fixture" \
    >"$HOME/fake-agent-list.json"
touch "$HOME/fake-event"
wait_for "an event refreshes at once, without waiting for the slowed-down poll" '(.toast // "") | test("needs you")' 5

wait_for "the toast goes away" '.toast == null' 12
gsettings set org.gnome.desktop.notifications show-banners false
jq '.result.agents[].agent_status = "done"' "$fixture" >"$HOME/fake-agent-list.json"
touch "$HOME/fake-event"
wait_for "during Do Not Disturb the badge still updates" '[.status.parts[] | "\(.count) \(.status)"] == ["3 done"]' 5
wait_for "agents with the same status keep separate squares" \
    '(.badgeCells | length) == 3 and (.badgeCells | all(.classes == "herdr-pip-cell herdr-pip-done"))'
sleep 1
if [ "$(state | jq '.toast')" = null ]; then ok "but shows no toast"; else fail "but shows no toast" "$(state)"; fi
gsettings set org.gnome.desktop.notifications show-banners true

setting show-indicator false
wait_for "the top bar icon can be turned off" '.indicator | not'
setting show-indicator true
wait_for "and on again" '.indicator'

herdr_link="$(readlink "$HOME/.local/bin/herdr")"
rm "$HOME/.local/bin/herdr"
kill "$(cat "$HOME/fake-events.pid")"
wait_for "a closed event stream falls back to polling" '.live | not'
wait_for "without herdr the status is missing and the badge is grey" '.status.kind == "missing" and .badgeInactive'
ln -s "$herdr_link" "$HOME/.local/bin/herdr"
python3 -I "$REPO_ROOT/test/fake-herdr-events.py" "$HOME/fake-herdr.sock" &
wait_for "with herdr back the agents return in color" '.status.kind == "agents" and (.badgeInactive | not)'
wait_for "and the event stream reconnects" '.live'

for _ in 1 2 3 4 5; do
    extension Disable
    extension Enable
done
wait_for "five disable/enable cycles leave a working badge" '.status.kind == "agents" and .badgeVisible'

exported() {
    gdbus introspect --session --dest "$DBUS_DEST" --object-path "$DBUS_PATH" 2>/dev/null | grep -qF "interface $DBUS_IFACE "
}

extension Disable
deadline=$((SECONDS + 10))
while state >/dev/null || exported; do
    [ "$SECONDS" -lt "$deadline" ] || fail "disable removes the badge state and the D-Bus interface" "$(state)"
    sleep 0.2
done
ok "disable removes the badge state and the D-Bus interface"
extension Enable
wait_for "enable brings it back" '.status.kind == "agents" and .badgeVisible'

cat >"$HOME/fake-machines.json" <<'EOF'
[
    {"id":"worker","label":"Build Box","enabled":true},
    {"id":"spare","label":"Spare","enabled":true},
    {"id":"disabled","label":"Disabled","enabled":false}
]
EOF
echo '{"result":{"agents":[{"pane_id":"wA:p1","agent":"codex","agent_status":"blocked"}]}}' >"$HOME/fake-worker.json"
setting include-machines true
wait_for "an offline machine does not hide local and remote agents sharing a pane ID" \
    '.live and (.menuLabels[1] == "[Build Box] codex") and (.menuLabels[-1] == "[Spare] Unavailable") and
     (.menuLabels | map(select(startswith("[Local]"))) | length == 3) and .toast == null'
call OpenMenu
wait_for "combined menu opens" '.menuReady'
read -r ix iy <<<"$(state | jq -r '.menuItems[1] | "\(.[0]) \(.[1])"')"
testkit Click "$ix" "$iy" >/dev/null
wait_file "remote focus uses the saved machine ID" "$HOME/fake-machine.log" 'worker agent focus wA:p1'
wait_for "combined menu closes" '(.menuOpen | not) and (.stageGrab | not)'
echo '{"result":{"agents":[]}}' >"$HOME/fake-spare.json"
echo '{"result":{"agents":[{"pane_id":"wA:p1","agent":"codex","agent_status":"done"}]}}' >"$HOME/fake-worker.json"
wait_for "machine polls continue while the local stream is live and the toast names the machine" \
    '.live and (.menuLabels[-1] == "[Spare] No agents running") and .toast == "[Build Box] codex is done"'
setting include-machines false
wait_for "switching off saved machines restores local counts" \
    '.live and (.menuLabels | length == 4) and (.menuLabels[1] | startswith("[Local]") | not)'
setting include-machines true
wait_for "turning the option back on rediscovers machines" '.menuLabels[-1] == "[Spare] No agents running"'
echo '[]' >"$HOME/fake-machines.json"
wait_for "removing machines restores local counts" '.menuLabels | length == 4'
if grep -q '^disabled ' "$HOME/fake-machine.log"; then fail "disabled machines are skipped"; fi
ok "disabled machines are skipped"
setting include-machines false

jq '.result.agents = [range(5) | {workspace_id:"w1", pane_id:("w1:p" + tostring),
    agent_status:["idle", "unknown", "working", "blocked", "done"][.]}]' "$fixture" >"$HOME/fake-agent-list.json"
touch "$HOME/fake-event"
wait_for "agents sharing one workspace get a square each in menu order" \
    '[.badgeCells[].classes] == (["blocked", "done", "working", "idle", "unknown"] | map("herdr-pip-cell herdr-pip-" + .))'
wait_for "idle and unknown squares are hollow" \
    '.badgeCells[3:] | all(.fill == null and .border == 1 and .spread > 0)'
wait_for "five agents form a three-column, two-row rectangle" \
    '.badgeRect[2] > .badgeRect[3] and
     (.badgeCells | all(.rect[2] == .rect[3] and .rect[2] > 0)) and
     ([.badgeCells[].rect[0]] | unique | length) == 3 and ([.badgeCells[].rect[1]] | unique | length) == 2'
read -r x y <<<"$(state | jq -r '.badgeRect as $b | .badgeCells[0].rect |
    "\($b[0] + .[0] + (.[2] / 2 | floor)) \($b[1] + .[1] + (.[3] / 2 | floor))"')"
testkit Click "$x" "$y" >/dev/null
wait_for "clicking an agent square opens the popup" '.menuReady'
call OpenMenu
wait_for "the rectangular badge closes its menu" '.menuOpen | not'
read -r x y <<<"$(badge_center)"
testkit Drag "$x" "$y" 900 500 >/dev/null
wait_for "dragging the rectangular badge preserves its center" \
    '.badgeRect | ((.[0] + .[2] / 2 - 900) | fabs) < 3 and ((.[1] + .[3] / 2 - 500) | fabs) < 3'
setting badge-size 24
setting badge-opacity 100
setting badge-color "'rgb(60,109,230)'"
wait_for "6px squares keep an outer edge even when the background matches working" \
    '.badgeColor == .badgeCells[2].fill and (.badgeCells | all(.rect[2] == 6 and .spread > 0))'
setting badge-color "'invalid'"
wait_for "an invalid badge color falls back to charcoal" '.badgeColor == [29,32,41]'
echo '{"result":{"agents":[]}}' >"$HOME/fake-agent-list.json"
touch "$HOME/fake-event"
wait_for "an empty agent list clears all squares" '.status.kind == "agents" and .badgeCells == []'

if grep -qE 'JS ERROR|JS WARNING|Gjs-CRITICAL' "$HOME/shell.log"; then
    fail "no errors or warnings in the Shell log"
fi
ok "no errors or warnings in the Shell log"

echo "smoke: $passed checks passed"
