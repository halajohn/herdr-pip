# herdr-pip

A floating badge for [Herdr](https://herdr.dev) on **GNOME Shell 50 and 51 (Wayland)**. It shows agent status over any
window, fullscreen ones included. Click it, pick an agent, and you land in your own Herdr terminal window on that
agent.

The [Windows 11 preview](windows/README.md) runs the badge on Windows and connects to Herdr in a WSL2
code-server terminal. Keep code-server in a dedicated Chrome window. This build is separate from the
GNOME Shell extension.

Tested on GNOME Shell 50.6 (Fedora 44) with herdr 0.9.5. The headless smoke tests also pass on GNOME Shell 51.0
(Ubuntu 26.10) with a simulated herdr.

## Features

- The **badge** stays above fullscreen windows. Each agent has one square in a compact grid, in menu order
  from left to right and top to bottom. On the default charcoal background, coral red means blocked,
  lime green means done and royal blue means working. Idle and unknown agents have hollow grey squares.
  The menu uses the same colors. The border shows a moving blue segment for working, fills green for done
  and pulses red for blocked.
  Drag the badge onto another monitor or over a panel, including a bottom taskbar. Clicks inside the badge
  go to the badge. Its menu and toasts can also overlap panels. If there is too little space below the
  badge, the menu opens beside it when possible. Reset the badge position in preferences to return to
  the top-right corner of the work area.
  It turns grey when herdr is not running, not found or fails.
- **Agent menu**: click the badge or press `Super+Shift+H`. Picking an agent runs `herdr agent focus <pane>` and
  raises the terminal window where your herdr client runs. No terminal is launched. Agents are listed blocked first,
  then done, working and idle, the longest waiting first, with how long each has been in its status (counted from
  when the extension saw the change) and, when they span several projects, the project (last directory of the
  agent's working directory).
- **Toasts** next to the badge when an agent is done or blocked. Click one to jump to that agent.
- **Saved machines** can share one badge with local agents. Enable **Herdr → Include saved machines** in
  `gnome-extensions prefs herdr-pip@hungify` to poll the SSH profiles added with `herdr machine add`.
- **Live updates** from the local herdr event stream on its API socket. Polling `herdr agent list` takes over (every
  `poll-interval` seconds) whenever the stream is not connected.
- **Sound** from the system sound theme when an agent is blocked (optionally also when one is done). Toasts and
  sounds stay quiet while GNOME's Do Not Disturb is on; the badge keeps updating.
- Optional top bar icon. Settings: `gnome-extensions prefs herdr-pip@hungify`.
- D-Bus `OpenMenu` / `Focus` for when a fullscreen app blocks the shortcut: `scripts/call.sh OpenMenu`.

## Saved machines

This option is off by default. When enabled, the extension reads `herdr machine list --json` every poll interval
(5 seconds by default) and runs `herdr --machine ID agent list` for each enabled machine, including those not
selected in the terminal. The local session setting applies only to Local. Each machine uses its own saved session.

The badge totals all reachable agents. The menu shows the source beside each agent and lists empty or unavailable
machines separately. Remote notifications include the machine name. Clicking a remote agent runs
`herdr --machine ID agent focus PANE`. This focuses the pane on that server. To switch the machine displayed
in your terminal, select it in Herdr or use the code-server companion below. D-Bus `Focus` targets Local.

If a machine is unavailable, check `herdr machine status ID --json` in a terminal. The extension retries on later
polls and leaves SSH authentication and remote server setup to Herdr.

## Herdr in code-server

If you run Herdr in a local code-server integrated terminal, follow the
[Herdr PiP Terminal installation instructions](https://github.com/halajohn/code-server-herdr-pip#install)
to install the companion under the same Linux account as GNOME. It shows the existing terminal and
switches between Local and saved machines when you click an agent. Keep code-server as the active tab
in a separate browser window so GNOME can identify and raise that window by its title.

Reload the code-server tab after installation. Run `herdr` directly in a trusted workspace's integrated
terminal and leave it in the foreground. Use one Herdr client per session. Switching machines uses the
default Herdr picker shortcut (`Ctrl+B`, then lowercase `w`). If you remapped the shortcut, or if the
companion cannot confirm the picker, select the machine manually. Tested with Herdr 0.9.5 and code-server 4.151.0.

## Install

```sh
pnpm install
pnpm run pack
gnome-extensions install --force dist/herdr-pip@hungify.shell-extension.zip
# log out and back in, then:
gnome-extensions enable herdr-pip@hungify
gnome-extensions info herdr-pip@hungify | grep State   # ACTIVE
```

To update, run `pnpm run pack` and `gnome-extensions install --force …` again, then log out and back in. The Shell
keeps the old code until the next login, so `disable`/`enable` is not enough.

Install the zip, not a symlink to `build/` (`scripts/dev-install.sh`). Every build rewrites `build/`, so a running Shell
ends up with old code and a new schema, and shows State: ERROR until you log out.

Uninstall: `gnome-extensions uninstall herdr-pip@hungify`.

If the state is `OUT OF DATE`, compare the major version from `gnome-shell --version` with `shell-version` in
`src/metadata.json`. If your version is listed, rebuild and install the zip, then log out and back in.
For `ERROR`, check `journalctl --user -b -o cat | grep -A4 herdr-pip@hungify`.

## Development

TypeScript compiled by `tsc` into GJS modules in `build/`. The code layout is described in [src/README.md](src/README.md).
Node.js 24 or newer is required: the unit tests run `.ts` files directly.

```sh
pnpm install
sudo dnf install mutter-devkit   # only for `pnpm dev`
```

A running Shell cannot reload extension code, so develop against a throwaway test Shell:

| Command | What it does |
|---|---|
| `pnpm check` | Format, lint, typecheck, unit tests, build. Same as CI |
| `pnpm smoke` | End-to-end checks in a headless Shell with a fake herdr (~10 s) |
| `pnpm dev` | Test Shell in a window, with your real `herdr` and a throwaway HOME |
| `pnpm dev:fake` | Same, with `test/fake-herdr.sh` (blocked / done / working agents) and `test/fake-herdr-events.py` (event socket: `touch ~/fake-event`) |
| `pnpm dev:headless` | No window. Drive it with `scripts/call.sh` and `scripts/testkit.sh` |
| `pnpm format` | Format with oxfmt |
| `pnpm run pack` | Build the extension zip into `dist/` |
| `pnpm pot` | Extract translatable strings into `po/herdr-pip.pot` |
| `scripts/check-herdr.sh` | After a herdr update: check its schema and output against what `src/herdr.ts` reads |

Typical loop:

1. Edit `src/`.
2. Run `pnpm check`, then `pnpm smoke`.
3. Run `pnpm dev:fake`. At its prompt, start `ptyxis -s -x herdr &` and `ptyxis -s --fullscreen -T FULLSCREEN &`,
   then click the badge.
4. `exit`, and run it again after the next change.

Test Shell options: `HERDR_PIP_SETTINGS="poll-interval=1"` and `HERDR_PIP_MONITORS="1920x1080 2560x1440"`.

`scripts/fullscreen-probe.sh` logs the badge state in your real session once a second. It needs the test-only testkit
(`scripts/dev-install.sh --with-testkit`). While the testkit is enabled, any process in your session can take
screenshots and inject clicks through it, so remove it when done (`scripts/dev-install.sh` without the flag).

## Known gaps

- The herdr window is found through `/proc` process ancestry. It is not found when herdr runs inside tmux, screen or
  ssh, in a Flatpak terminal, or under gnome-terminal-server.
- The badge appears on one monitor at a time, even when another monitor has a fullscreen window.

## Roadmap

M0 hypothesis test, M1 usable on GNOME, then M2 packaging (RPM/COPR, extensions.gnome.org), M3 Windows, M4 macOS,
M5 other Linux compositors. The M3 preview targets Windows 11 with WSL2 and Chrome.

## License

MIT, see [LICENSE](LICENSE).
