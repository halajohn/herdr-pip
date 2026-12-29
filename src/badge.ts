import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import type Meta from 'gi://Meta';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {WAITING, attentionText, menuOrder} from './herdr.ts';
import type {Agent, Status, Summary} from './herdr.ts';
import {RING_GAP, RING_RGB, RING_WIDTH, agentGrid, badgeStyle} from './appearance.ts';
import type {Appearance} from './appearance.ts';
import {AgentSection} from './menu.ts';
import type {OnFocus} from './menu.ts';
import {RingQueue, ringSegment} from './ring.ts';
import type {RingState} from './ring.ts';
import {clampInto, inset, menuSide, monitorAt, positionToXY, toastXY, xyToPosition} from './placement.ts';
import type {Position, Rect} from './placement.ts';

interface Connectable {
    connect(signal: string, callback: () => unknown): number;
    disconnect(id: number): void;
}

export type OnMoved = (position: Position, monitor: string) => void;

const RING_FRAME_MS = 33;
const RING_OUTSET = RING_GAP + RING_WIDTH;

function monitorManager(): Meta.MonitorManager {
    return global.backend.get_monitor_manager();
}

function connectorOf(index: number): string {
    const manager = monitorManager();
    return (
        manager
            .get_monitors()
            ?.map(m => m.get_connector())
            .find(c => manager.get_monitor_for_connector(c) === index) ?? ''
    );
}

// BoxPointer refreshes _workArea on every allocation and uses it to clamp and
// flip the menu. Give only this popup the full bounds of its source monitor.
function useMonitorBounds(menu: PopupMenu.PopupMenu, source: St.Button): void {
    let bounds: Rect;
    Object.defineProperty(menu.actor, '_workArea', {
        configurable: true,
        get: () => bounds,
        set: (workArea: Rect) => {
            bounds = Main.layoutManager.findMonitorForActor(source) ?? workArea;
        },
    });
}

export class OverlayBadge {
    private readonly _onFocus: OnFocus;
    private readonly _onMoved: OnMoved;
    private _appearance: Appearance;
    private _position: Position;
    private _monitor: string;
    private _wanted = false;
    private readonly _ringQueue = new RingQueue();
    private _working = false;
    private _inactive = false;
    private _dragging: {x: number; y: number; monitor: number} | null = null;
    private _pressGrab: Clutter.Grab | null = null;
    private _menuPress: {x: number; y: number} | null = null;
    private _toastId = 0;
    private _toastAgent: Agent | null = null;
    private _signals: [Connectable, number][] = [];

    private readonly _actor: St.Widget;
    private readonly _shadowBox: St.Bin;
    private readonly _button: St.Button;
    private readonly _ring: St.DrawingArea;
    private _ringTickId = 0;
    private readonly _cells: St.Widget[] = [];
    private _statuses: Status[] = [];
    private readonly _pan: Clutter.PanGesture;
    private readonly _toast: St.Button;
    private readonly _toastLabel: St.Label;
    private readonly _menu: PopupMenu.PopupMenu;
    private readonly _agents: AgentSection;
    private readonly _manager: PopupMenu.PopupMenuManager;

    constructor({
        onFocus,
        position,
        monitor,
        onMoved,
        appearance,
    }: {
        onFocus: OnFocus;
        position: Position;
        monitor: string;
        onMoved: OnMoved;
        appearance: Appearance;
    }) {
        this._onFocus = onFocus;
        this._onMoved = onMoved;
        this._position = position;
        this._monitor = monitor;
        this._appearance = appearance;

        this._actor = new St.Widget({visible: false});
        this._button = new St.Button({
            style_class: 'herdr-pip-overlay',
            reactive: true,
            can_focus: true,
            track_hover: true,
            accessible_name: _('Herdr agents'),
        });
        // St can blur the shadow beyond the button's reported paint box. Include
        // the full shadow in the area Clutter clears when the badge moves.
        this._shadowBox = new St.Bin({
            style_class: 'herdr-pip-shadow-box',
            child: this._button,
            clip_to_allocation: true,
            reactive: false,
        });
        this._ring = new St.DrawingArea({reactive: false});
        this._actor.add_child(this._shadowBox);
        this._actor.add_child(this._ring);
        // Stay clickable over panels even when their extensions load after ours.
        Main.layoutManager.addTopChrome(this._actor, {trackFullscreen: false});

        this._pan = new Clutter.PanGesture();
        this._button.add_action(this._pan);

        this._toast = new St.Button({style_class: 'herdr-pip-toast', reactive: true, visible: false});
        this._toastLabel = new St.Label({style_class: 'herdr-pip-toast-label'});
        this._toast.set_child(this._toastLabel);
        Main.layoutManager.addTopChrome(this._toast, {trackFullscreen: false});

        this._menu = new PopupMenu.PopupMenu(this._button, 0.5, St.Side.TOP);
        useMonitorBounds(this._menu, this._button);
        this._menu.actor.hide();
        Main.layoutManager.uiGroup.add_child(this._menu.actor);
        this._agents = new AgentSection(onFocus);
        this._menu.addMenuItem(this._agents.section);
        this._manager = new PopupMenu.PopupMenuManager(this._button);
        this._manager.addMenu(this._menu);

        this._connect(this._pan, 'recognize', () => {
            this._dragBegin();
        });
        this._connect(this._pan, 'pan-update', () => {
            const delta = this._pan.get_accumulated_delta_abs();
            this._dragUpdate(delta.get_x(), delta.get_y());
        });
        this._connect(this._pan, 'end', () => {
            this._dragEnd();
        });
        this._connect(this._pan, 'cancel', () => {
            this._dragEnd();
        });
        this._connect(this._button, 'style-changed', () => {
            this._shadowBox.queue_redraw();
        });
        this._connect(this._button, 'clicked', () => {
            this.toggleMenu(false);
        });
        this._connect(this._button, 'button-press-event', () => {
            this._pressGrab ??= global.stage.grab(this._button);
            return Clutter.EVENT_PROPAGATE;
        });
        this._connectEvent(this._button, 'captured-event', event => {
            if (event.type() === Clutter.EventType.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY) {
                this._pressReleased();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._connectEvent(this._button, 'motion-event', event => this._menuPressMotion(event));
        this._connect(this._toast, 'clicked', () => {
            this._toastClicked();
        });
        this._connect(this._menu, 'open-state-changed', () => {
            // Shell 51's popup gesture consumes the press before captured-event.
            // Keep tracking a press on the badge when it dismisses the menu.
            if (!this._menu.isOpen) {
                this._onMenuClosed(Clutter.get_current_event());
            }
            this._agents.setOpen(this._menu.isOpen);
            this._sync();
        });
        this._connect(Main.layoutManager, 'monitors-changed', () => {
            this._place();
        });
        this._connect(St.ThemeContext.get_for_stage(global.stage), 'notify::scale-factor', () => {
            this._place();
        });
        this._connect(this._ring, 'repaint', () => {
            this._repaintRing();
        });
        this._connect(this._toast, 'notify::width', () => {
            this._placeToast();
        });
        this._connect(this._toast, 'notify::height', () => {
            this._placeToast();
        });
        this.setAppearance(appearance);
        this.update(WAITING, false);
    }

    private _connect(obj: Connectable, signal: string, callback: () => unknown): void {
        this._signals.push([obj, obj.connect(signal, callback)]);
    }

    private _connectEvent(
        actor: Clutter.Actor,
        signal: 'motion-event' | 'captured-event',
        callback: (event: Clutter.Event) => boolean,
    ): void {
        this._signals.push([
            actor,
            actor.connect(signal, (_actor: Clutter.Actor, event: Clutter.Event) => callback(event)),
        ]);
    }

    destroy(): void {
        for (const [obj, id] of this._signals) {
            obj.disconnect(id);
        }
        this._signals = [];
        this._stopRingTick();
        if (this._toastId) {
            GLib.source_remove(this._toastId);
        }
        this._toastId = 0;
        this._dragging = null;
        this._menuPress = null;
        this._releasePressGrab();
        this._manager.removeMenu(this._menu);
        this._menu.destroy();
        this._toast.destroy();
        this._actor.destroy();
    }

    setAppearance(appearance: Appearance): void {
        this._appearance = appearance;
        this._syncStyle();
        if (!appearance.ring) {
            this._ringQueue.clear();
        }
        this._syncRing();
        this._place();
    }

    update(summary: Summary, wanted: boolean): void {
        this._wanted = wanted;
        const inactive = summary.kind !== 'agents' && summary.kind !== 'waiting';
        if (inactive !== this._inactive) {
            this._inactive = inactive;
            this._syncStyle();
        }
        this._working = summary.parts.some(p => p.status === 'working');
        this._statuses = menuOrder(summary.agents).map(agent => agent.status);
        this._agents.update(summary);
        this._sync();
    }

    queueRing(changed: readonly Agent[]): void {
        if (this._ringShown()) {
            this._ringQueue.push(changed);
            this._syncRing();
        }
    }

    clearRing(): void {
        this._ringQueue.clear();
        this._syncRing();
    }

    setPosition(position: Position, monitor: string): void {
        this._position = position;
        this._monitor = monitor;
        this._place();
    }

    toggleMenu(fromKeyboard: boolean): void {
        if (!this._menu.isOpen) {
            this._hideToast();
            this._actor.show();
            this._place();
            this._placeMenu();
        }
        this._menu.toggle();
        if (fromKeyboard && this._menu.isOpen) {
            this._menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
        }
    }

    toast(agents: readonly Agent[], seconds: number): void {
        const [first] = agents;
        if (!first) {
            return;
        }
        this._toastAgent = first;
        const more = agents.length > 1 ? ` ${_('(+%d more)').replace('%d', String(agents.length - 1))}` : '';
        this._toastLabel.text = attentionText(first, _) + more;
        this._toast.style_class = `herdr-pip-toast herdr-pip-toast-${first.status}`;
        this._toast.remove_all_transitions();
        this._toast.opacity = 255;
        this._toast.show();
        this._placeToast();

        if (this._toastId) {
            GLib.source_remove(this._toastId);
        }
        this._toastId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._toastId = 0;
            this._toast.ease({
                opacity: 0,
                duration: 300,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    this._hideToast();
                },
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    private _toastClicked(): void {
        const agent = this._toastAgent;
        this._hideToast();
        if (agent) {
            this._onFocus(agent);
        }
    }

    private _hideToast(): void {
        if (this._toastId) {
            GLib.source_remove(this._toastId);
        }
        this._toastId = 0;
        this._toast.remove_all_transitions();
        this._toast.hide();
        this._toastAgent = null;
    }

    private _ringShown(): boolean {
        return this._appearance.ring && this._actor.visible;
    }

    private _ringState(): RingState | null {
        if (!this._ringShown()) {
            return null;
        }
        return this._ringQueue.current(GLib.get_monotonic_time() / 1000, this._working);
    }

    private _syncRing(): void {
        if (this._ringState() !== null) {
            this._ringTickId ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, RING_FRAME_MS, () => {
                this._ring.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        } else {
            this._stopRingTick();
        }
        this._ring.visible = this._appearance.ring && !this._inactive;
        this._ring.queue_repaint();
    }

    private _repaintRing(): void {
        const cr = this._ring.get_context();
        const [width, height] = this._ring.get_surface_size();
        const w = width - RING_WIDTH;
        const h = height - RING_WIDTH;
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.rectangle(RING_WIDTH / 2, RING_WIDTH / 2, w, h);

        cr.setLineWidth(RING_WIDTH + 2);
        cr.setSourceRGBA(0, 0, 0, 0.25);
        cr.strokePreserve();
        cr.setLineWidth(RING_WIDTH);
        cr.setSourceRGBA(1, 1, 1, 0.3);
        cr.strokePreserve();

        const state = this._ringState();
        if (state) {
            const segment = ringSegment(state, GLib.get_monotonic_time() / 1000);
            if (segment) {
                const [r, g, b] = RING_RGB[state.status];
                cr.setSourceRGBA(r / 255, g / 255, b / 255, segment.alpha);
                if (segment.length < 1) {
                    const perimeter = 2 * (w + h);
                    const length = segment.length * perimeter;
                    cr.setDash([length, perimeter - length], -segment.offset * perimeter);
                }
                cr.stroke();
            }
        } else {
            this._stopRingTick();
        }
        cr.$dispose();
    }

    private _stopRingTick(): void {
        if (this._ringTickId) {
            GLib.source_remove(this._ringTickId);
            this._ringTickId = 0;
        }
    }

    private _syncStyle(): void {
        this._button.style = badgeStyle(this._appearance, this._inactive);
        if (this._inactive) {
            this._button.add_style_class_name('herdr-pip-inactive');
        } else {
            this._button.remove_style_class_name('herdr-pip-inactive');
        }
    }

    private _placeGrid(): void {
        const {size, cells} = this._appearance;
        const grid = agentGrid(size, cells ? this._statuses : []);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const padding = this._shadowBox.get_theme_node().get_padding(St.Side.LEFT);
        this._shadowBox.set_position(-padding, -padding);
        this._button.set_size(grid.width * scale, grid.height * scale);
        for (const cell of this._cells.splice(grid.cells.length)) {
            cell.destroy();
        }
        for (const [i, {status, x, y}] of grid.cells.entries()) {
            let cell = this._cells[i];
            if (!cell) {
                cell = new St.Widget({reactive: false});
                this._actor.add_child(cell);
                this._cells.push(cell);
            }
            cell.style_class = `herdr-pip-cell herdr-pip-${status}`;
            cell.set_size(grid.cellSize * scale, grid.cellSize * scale);
            cell.set_position(x * scale, y * scale);
        }
    }

    private _sync(): void {
        this._actor.visible = this._wanted || this._menu.isOpen;
        if (!this._actor.visible) {
            this._ringQueue.clear();
        }
        this._syncRing();
        this._place();
    }

    private _monitorIndex(): number {
        if (this._dragging) {
            return this._dragging.monitor;
        }
        const saved = this._monitor ? monitorManager().get_monitor_for_connector(this._monitor) : -1;
        return saved >= 0 ? saved : Main.layoutManager.primaryIndex;
    }

    private _badgeArea(index = this._monitorIndex()): Rect | null {
        const monitor = Main.layoutManager.monitors[index];
        return monitor ? inset(monitor, this._appearance.ring ? RING_OUTSET : 0) : null;
    }

    private _place(): void {
        if (this._dragging) {
            return;
        }
        this._placeGrid();
        if (!this._actor.visible) {
            return;
        }
        const index = this._monitorIndex();
        const area = this._badgeArea(index);
        if (!area) {
            return;
        }
        const work = Main.layoutManager.getWorkAreaForMonitor(index);
        this._ring.set_position(-RING_OUTSET, -RING_OUTSET);
        this._ring.set_size(this._button.width + 2 * RING_OUTSET, this._button.height + 2 * RING_OUTSET);
        this._actor.set_position(...positionToXY(this._position, this._button, area, work));
        this._placeToast();
    }

    private _placeMenu(): void {
        const monitor = Main.layoutManager.monitors[this._monitorIndex()];
        if (!monitor) {
            return;
        }
        const {actor} = this._menu;
        const [, , width, height] = actor.get_preferred_size();
        const gap = actor.get_theme_node().get_length('-boxpointer-gap');
        const side = menuSide(this._actor.get_position(), this._button, {width, height}, gap, monitor);
        // The arrow is on the edge of the menu facing the badge.
        const arrow = {below: St.Side.TOP, above: St.Side.BOTTOM, left: St.Side.RIGHT, right: St.Side.LEFT};
        actor.updateArrowSide(arrow[side]);
    }

    private _placeToast(): void {
        if (!this._toast.visible) {
            return;
        }
        const index = this._monitorIndex();
        const monitor = Main.layoutManager.monitors[index];
        const area = this._badgeArea(index);
        if (!monitor || !area) {
            return;
        }
        const badge = this._actor.visible
            ? this._actor.get_position()
            : positionToXY(this._position, this._button, area, Main.layoutManager.getWorkAreaForMonitor(index));
        this._toast.set_position(...toastXY(badge, this._button, this._toast.width, this._toast.height, monitor));
    }

    private _dragBegin(): void {
        if (this._menu.isOpen) {
            this._menu.close();
        }
        const [x, y] = this._actor.get_position();
        this._dragging = {x, y, monitor: this._monitorIndex()};
    }

    private _dragUpdate(dx: number, dy: number): void {
        if (!this._dragging) {
            return;
        }
        const {width, height} = this._button;
        const x = this._dragging.x + dx;
        const y = this._dragging.y + dy;
        const under = monitorAt(x + width / 2, y + height / 2, Main.layoutManager.monitors);
        if (under >= 0) {
            this._dragging.monitor = under;
        }
        const area = this._badgeArea();
        if (!area) {
            return;
        }
        this._actor.set_position(...clampInto(x, y, width, height, area));
        this._placeToast();
    }

    private _onMenuClosed(event: Clutter.Event | null): void {
        if (event?.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_PRIMARY) {
            return;
        }
        const target = global.stage.get_event_actor(event);
        if (!target || !this._button.contains(target)) {
            return;
        }
        const [x, y] = event.get_coords();
        this._menuPress = {x, y};
        this._pressGrab ??= global.stage.grab(this._button);
    }

    private _menuPressMotion(event: Clutter.Event): boolean {
        const press = this._menuPress;
        if (!press) {
            return Clutter.EVENT_PROPAGATE;
        }
        const [x, y] = event.get_coords();
        const dx = x - press.x;
        const dy = y - press.y;
        if (!this._dragging && Math.hypot(dx, dy) >= St.Settings.get().drag_threshold) {
            this._dragBegin();
        }
        this._dragUpdate(dx, dy);
        return Clutter.EVENT_STOP;
    }

    private _pressReleased(): void {
        this._releasePressGrab();
        if (this._menuPress) {
            this._menuPress = null;
            this._dragEnd();
        }
    }

    private _releasePressGrab(): void {
        this._pressGrab?.dismiss();
        this._pressGrab = null;
    }

    private _dragEnd(): void {
        this._releasePressGrab();
        const dragging = this._dragging;
        if (!dragging) {
            return;
        }
        this._dragging = null;
        const area = this._badgeArea(dragging.monitor);
        if (!area) {
            return;
        }
        this._monitor = connectorOf(dragging.monitor);
        this._position = xyToPosition(this._actor.get_position(), this._button, area);
        this._place();
        this._onMoved(this._position, this._monitor);
    }
}
