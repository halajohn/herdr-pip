import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WAITING, alertSound, badgeWanted, combineSummaries, isPaneId, toastAgents, trackAgents} from './herdr.ts';
import type {Agent, Machine, Remote, Summary} from './herdr.ts';
import {APPEARANCE_KEYS} from './appearance.ts';
import type {Appearance} from './appearance.ts';
import {OverlayBadge} from './badge.ts';
import {HerdrCli} from './herdrCli.ts';
import {HerdrEvents, promisifyEvents} from './herdrEvents.ts';
import {codeServerWindow, findHerdrTarget, promisifyGio, revealTerminal} from './herdrWindow.ts';
import {StatusIndicator} from './indicator.ts';
import type {OnFocus} from './menu.ts';
import type {Position} from './placement.ts';

const KEY_HOTKEY = 'menu-hotkey';
const LIVE_POLL_S = 60;
const SOUNDS = {blocked: 'dialog-warning', done: 'complete'} as const;
const DBUS_PATH = '/io/github/hungify/HerdrPip';
const DBUS_XML = `
<node>
  <interface name="io.github.hungify.HerdrPip">
    <method name="OpenMenu"/>
    <method name="Focus"><arg type="s" direction="in" name="pane_id"/></method>
  </interface>
</node>`;

class HerdrPip {
    private readonly _ext: Extension;
    private _settingsRef: Gio.Settings | null;
    private readonly _settingsIds: number[];
    private _dbus: Gio.DBusExportedObject | null;
    private readonly _herdr: HerdrCli;
    private readonly _events: HerdrEvents;
    private _notifications: Gio.Settings | null = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    private readonly _badge: OverlayBadge;
    private readonly _cancellable = new Gio.Cancellable();
    private _indicator: StatusIndicator | null = null;
    private _focusRequest = 0;
    private _local: Summary = WAITING;
    private _summary: Summary | null = null;

    private get _settings(): Gio.Settings {
        if (!this._settingsRef) {
            throw new Error('herdr-pip: settings used after destroy');
        }
        return this._settingsRef;
    }

    constructor(ext: Extension) {
        this._ext = ext;
        this._settingsRef = ext.getSettings();

        this._badge = new OverlayBadge({
            onFocus: this._onFocus,
            position: this._badgePosition(),
            monitor: this._settings.get_string('badge-monitor'),
            onMoved: ([x, y], monitor) => {
                this._settings.set_value('badge-position', new GLib.Variant('(dd)', [x, y]));
                this._settings.set_string('badge-monitor', monitor);
            },
            appearance: this._appearance(),
        });

        Main.wm.addKeybinding(
            KEY_HOTKEY,
            this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => {
                this._badge.toggleMenu(true);
            },
        );

        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_XML, this);
        this._dbus.export(Gio.DBus.session, DBUS_PATH);

        this._herdr = new HerdrCli(
            () => this._settings.get_string('session'),
            (summary, remote) => {
                this._onSummary(summary, remote);
            },
            () => {
                this._combine();
            },
        );
        this._events = new HerdrEvents(
            () => this._herdr.binary(),
            () => this._herdr.session(),
            () => {
                this._herdr.local.refresh();
            },
            () => {
                this._herdr.local.start(this._pollInterval(), false);
            },
        );
        this._syncIndicator();

        this._settingsIds = [
            this._settings.connect('changed::poll-interval', () => {
                this._herdr.local.start(this._pollInterval());
                this._syncMachines();
            }),
            this._settings.connect('changed::include-machines', () => {
                this._syncMachines();
            }),
            this._settings.connect('changed::session', () => {
                this._local = WAITING;
                this._badge.clearRing();
                this._events.stop();
                this._herdr.local.restart();
            }),
            this._settings.connect('changed::show-indicator', () => {
                this._syncIndicator();
            }),
            this._settings.connect('changed::overlay-badge', () => {
                this._syncStatus();
            }),
            ...['badge-position', 'badge-monitor'].map(key =>
                this._settings.connect(`changed::${key}`, () => {
                    this._badge.setPosition(this._badgePosition(), this._settings.get_string('badge-monitor'));
                }),
            ),
            ...APPEARANCE_KEYS.map(key =>
                this._settings.connect(`changed::${key}`, () => {
                    this._badge.setAppearance(this._appearance());
                }),
            ),
        ];
        this._herdr.local.start(this._pollInterval());
        this._syncMachines();
    }

    destroy(): void {
        Main.wm.removeKeybinding(KEY_HOTKEY);
        for (const id of this._settingsIds) {
            this._settings.disconnect(id);
        }
        this._events.destroy();
        this._herdr.destroy();
        this._notifications = null;
        this._badge.destroy();
        this._indicator?.destroy();
        this._indicator = null;
        this._cancellable.cancel();
        this._dbus?.unexport();
        this._dbus = null;
        this._settingsRef = null;
    }

    OpenMenu(): void {
        this._badge.toggleMenu(true);
    }

    Focus(paneId: string): void {
        if (!isPaneId(paneId)) {
            throw new Error(`not a pane id: ${paneId}`);
        }
        this._focusAgent(paneId);
    }

    private _syncMachines(): void {
        const enabled = this._settings.get_boolean('include-machines');
        this._herdr.setMachineInterval(enabled ? this._settings.get_uint('poll-interval') : 0);
    }

    private _combine(): void {
        const summary = combineSummaries(this._local, this._herdr.remotes);
        if (JSON.stringify(summary) !== JSON.stringify(this._summary)) {
            this._summary = summary;
            this._syncStatus();
        }
    }

    private _onSummary(polled: Summary, remote?: Remote): void {
        // Pane IDs and the first (silent) snapshot are scoped to a single server.
        const last = remote?.summary ?? this._local;
        const prev = last.kind === 'agents' ? last.agents : null;
        const {agents, changed} = trackAgents(prev, polled.agents, Date.now());
        const summary = {...polled, agents};
        if (remote) {
            remote.summary = summary;
        } else {
            this._local = summary;
            if (summary.kind === 'agents') {
                this._events.setPanes(summary.agents.map(a => a.paneId));
            } else {
                this._events.stop();
            }
        }
        if (changed.length && !this._quiet()) {
            this._alert(changed);
        }
        this._combine();
        if (changed.length) {
            this._badge.queueRing(changed);
        }
    }

    private _alert(changed: readonly Agent[]): void {
        if (this._settings.get_boolean('toast')) {
            const enabled = {
                done: this._settings.get_boolean('toast-done'),
                blocked: this._settings.get_boolean('toast-blocked'),
            };
            this._badge.toast(toastAgents(changed, enabled), this._settings.get_uint('toast-seconds'));
        }
        const sound = alertSound(changed, this._settings.get_string('sound'));
        if (sound) {
            global.display.get_sound_player().play_from_theme(SOUNDS[sound], 'Herdr PiP', null);
        }
    }

    private _quiet(): boolean {
        return this._settings.get_boolean('quiet-in-dnd') && this._notifications?.get_boolean('show-banners') === false;
    }

    private readonly _onFocus: OnFocus = agent => {
        this._focusAgent(agent.paneId, agent.machine);
    };

    private _focusAgent(paneId: string, machine?: Machine): void {
        if (!isPaneId(paneId)) {
            return;
        }
        const request = ++this._focusRequest;
        const session = this._settings.get_string('session');
        // The destination server must finish focusing before the picker reads
        // its workspace list. Ignore completions from superseded clicks.
        const current = () => !this._cancellable.is_cancelled() && request === this._focusRequest;
        const started = this._herdr.focus(paneId, machine, ok => {
            if (!current()) {
                return;
            }
            if (!ok) {
                Main.notify('Herdr PiP', _('Herdr could not focus the selected agent.'));
                return;
            }
            this._revealClient(session, machine, current).catch((e: unknown) => {
                if (current()) {
                    console.error(`herdr-pip: finding the herdr window failed: ${String(e)}`);
                }
            });
        });
        if (started === 'not-found') {
            Main.notify('Herdr PiP', _('herdr was not found in PATH or ~/.local/bin'));
            return;
        }
        if (started === 'launch-failed') {
            Main.notify('Herdr PiP', _('Could not start herdr. See the Shell log for details.'));
            return;
        }
    }

    private async _revealClient(session: string, machine: Machine | undefined, current: () => boolean): Promise<void> {
        const target = await findHerdrTarget(session, this._cancellable);
        if (!current()) {
            return;
        }
        if (target.window) {
            Main.activateWindow(target.window, global.display.get_current_time_roundtrip());
        }
        if (!target.terminal) {
            if (!target.window) {
                Main.notify('Herdr PiP', _('Could not identify a unique window for the Herdr client.'));
            }
            return;
        }
        const workspace = await revealTerminal(target.terminal, machine?.id ?? '', session, this._cancellable).catch(
            () => null,
        );
        if (!current()) {
            return;
        }
        if (workspace === null) {
            Main.notify('Herdr PiP', _('Check Herdr PiP Terminal in code-server and select the machine manually.'));
        } else if (!target.window) {
            const browser = codeServerWindow(workspace);
            if (browser) {
                Main.activateWindow(browser, global.display.get_current_time_roundtrip());
            } else {
                Main.notify('Herdr PiP', _('Keep code-server in the active tab of a separate browser window.'));
            }
        }
    }

    private _appearance(): Appearance {
        const [valid, color] = Cogl.Color.from_string(this._settings.get_string('badge-color').trim());
        const {red, green, blue} = valid
            ? color
            : Cogl.Color.from_string(
                  this._settings.settings_schema.get_key('badge-color').get_default_value().deepUnpack<string>(),
              )[1];
        return {
            size: this._settings.get_uint('badge-size'),
            color: [red, green, blue],
            opacity: this._settings.get_uint('badge-opacity'),
            cells: this._settings.get_boolean('badge-dot'),
            ring: this._settings.get_boolean('badge-ring'),
        };
    }

    private _badgePosition(): Position {
        const [x, y] = this._settings.get_value('badge-position').deepUnpack<[number, number]>();
        return [x, y];
    }

    private _pollInterval(): number {
        const seconds = this._settings.get_uint('poll-interval');
        return this._events.live ? Math.max(seconds, LIVE_POLL_S) : seconds;
    }

    private _syncIndicator(): void {
        const wanted = this._settings.get_boolean('show-indicator');
        if (wanted && !this._indicator) {
            this._indicator = new StatusIndicator({
                icon: new Gio.FileIcon({
                    file: this._ext.dir.resolve_relative_path('icons/herdr-pip-symbolic.svg'),
                }),
                onFocus: this._onFocus,
                onPreferences: () => {
                    this._ext.openPreferences();
                },
            });
            Main.panel.addToStatusArea(this._ext.uuid, this._indicator.button);
        } else if (!wanted && this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        this._syncStatus();
    }

    private _syncStatus(): void {
        const summary = this._summary;
        if (!summary) {
            return;
        }
        this._indicator?.update(summary);
        this._badge.update(summary, badgeWanted(this._settings.get_string('overlay-badge'), summary));
    }
}

export default class HerdrPipExtension extends Extension {
    private _pip: HerdrPip | null = null;

    override enable(): void {
        promisifyGio();
        promisifyEvents();
        this._pip = new HerdrPip(this);
    }

    override disable(): void {
        this._pip?.destroy();
        this._pip = null;
    }
}
