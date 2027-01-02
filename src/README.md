# src

TypeScript extension for GNOME Shell 50 and 51, compiled by `scripts/build.sh` into `build/herdr-pip@hungify/`.

Pure modules (no `gi://` imports, unit-tested under node):

- `herdr.ts` shares Herdr command arguments, output parsing, per-server status changes, notifications and
  event subscriptions with Windows. `findClientOwners` walks the process tree using each platform's
  `/proc` reader. Both clients use the same terminal socket name, request format and workspace matching.
- `appearance.ts` defines the badge style, agent grid layout, border size and colors, and appearance settings keys.
- `ring.ts` queues status changes and computes the animated segment of the rectangular progress border.
- `placement.ts` badge and toast geometry: saved fractions to pixels and back, keeping boxes on screen.

Shell modules:

- `extension.ts` wiring only: settings, hotkey and the D-Bus entry points (`OpenMenu`, `Focus`)
  to the parts below. Picking an agent runs `herdr agent focus <pane>` and raises the herdr window.
- `herdrCli.ts` finds the binary (PATH, then `~/.local/bin`), polls local agents and optionally discovers enabled
  machines via `machine list --json`. Remote polls and focus commands use the saved machine ID. The extension
  tracks status changes separately on each server before combining the counts.
- `herdrEvents.ts` herdr's event stream: the socket path from `herdr status server`, one `events.subscribe` per
  connection (pane events plus each agent's status; a new pane set reconnects). Events carry no state: each one
  triggers a poll, and while the stream is live the poll timer slows to 60 s. Reconnects with backoff.
- `herdrWindow.ts` reads process files and maps client owners to GNOME windows. For code-server it asks the
  companion to show the terminal before selecting the browser window for the returned workspace.
- [Herdr PiP Terminal](https://github.com/halajohn/code-server-herdr-pip) lives in a separate repository.
  It verifies the foreground Herdr client and shows the terminal. When the target machine differs, it uses
  the current and target workspace positions to navigate the Herdr picker after the CLI focuses the pane.
- `badge.ts` draws the floating agent grid with its animated progress border.
  It handles the menu, toasts and dragging. The badge stays on the monitor it is dropped on.
- `indicator.ts` the optional top bar icon (`icons/herdr-pip-symbolic.svg`, recolored by the theme) with the
  attention dot and the same agent menu plus Settings.
- `menu.ts` the agent menu shared by the badge and the indicator. Its order, project labels and times come from
  `menuOrder`, `showProjects` and `trackSummary` in `herdr.ts`. The times refresh each time the menu opens.
- `prefs.ts` the settings window (separate process).

Settings are documented in `schemas/org.gnome.shell.extensions.herdr-pip.gschema.xml`.

User-facing strings go through gettext (`_()` from the Shell's `extension.js` / `prefs.js`; pure modules take
the translate function as a parameter, `N_()` marks strings translated later). `pnpm pot` writes
`po/herdr-pip.pot`; add `po/<lang>.po` files and `pnpm run pack` compiles them into the zip.

There is no debug code in the extension: `DebugState` lives in the test-only `test/headless-testkit`, which
reads the running extension's state.

Agent squares and menu pills share the same status classes. Coral red means blocked, lime green means done
(finished, not yet seen) and royal blue means working. Idle and unknown agents use hollow grey squares
and solid grey menu pills. The top bar icon keeps a single attention dot, red if any agent is blocked
or green if any is done.

External trigger (for when a fullscreen app keeps the shortcut from reaching the Shell):

```sh
scripts/call.sh                  # OpenMenu (default) | Focus <pane_id>
```

See "Install" in the top-level README.
