import {WAITING, agentToast, alertSound, badgeWanted, pickCodeServerWindow} from '../src/herdr.ts';
import type {Agent, Summary} from '../src/herdr.ts';
import {positionToXY, xyToPosition} from '../src/placement.ts';
import type {Position, Rect} from '../src/placement.ts';
import {panelPosition} from './layout.ts';
import type {Options, Reply} from './protocol.ts';
import {badge, menu, paint, popup, preferences, read, settings, translate} from './view.ts';

interface Responses {
    monitor: Display;
    hotkey: string;
    drag: [Display, Point];
    connect: null;
    present: null;
    notify: boolean;
    focus_agent: null;
    chrome_titles: string[];
    raise_chrome: boolean;
}

interface Messages {
    bridge: {generation: number; data: Reply};
    disconnect: {generation: number; status: number | null};
    action: string;
}

declare global {
    interface Window {
        __TAURI__: {
            core: {
                invoke: <K extends keyof Responses>(
                    command: K,
                    args?: Record<string, unknown>,
                ) => Promise<Responses[K]>;
            };
            event: {
                listen: <K extends keyof Messages>(
                    name: K,
                    fn: (event: {payload: Messages[K]}) => void,
                ) => Promise<unknown>;
            };
        };
    }
}

interface Point {
    x: number;
    y: number;
}
interface Area {
    position: Point;
    size: {width: number; height: number};
}
interface Display extends Area {
    name: string | null;
    workArea: Area;
    scaleFactor: number;
}
interface Placement {
    name: string;
    position: Position;
}
const {
    core: {invoke},
    event: {listen},
} = window.__TAURI__;
const placement = read<Placement>('placement', {name: '', position: [-1, -1]});
let display: Display;
let generation = 0;
let summary = WAITING;
let shortcut = '';
let mode: 'closed' | 'menu' | 'settings' | 'notice' = 'closed';
let hideTimer = 0;
let reconnectTimer = 0;
let dragging = false;
let focusing = false;
let noticeAgent: Agent | undefined;
let noticeId = 0;

function showBadge() {
    return mode === 'menu' || mode === 'settings' || badgeWanted(settings.mode, summary);
}

function area({position, size}: Area): Rect {
    return {...position, ...size};
}

function dimensions(node: HTMLElement) {
    const scale = display.scaleFactor;
    return {width: Math.ceil(node.offsetWidth * scale), height: Math.ceil(node.offsetHeight * scale)};
}

// Native coordinates are physical pixels, including negative virtual desktop coordinates.
// CSS boxes are relative to the smallest window containing the two interactive regions.
function place(activate = false) {
    if (dragging) {
        return;
    }
    const scale = display.scaleFactor;
    const screen = area(display);
    const visible = showBadge();
    badge.hidden = false;
    const size = dimensions(badge);
    const [x, y] = positionToXY(placement.position, size, screen, area(display.workArea));
    const anchor = {x, y, ...size};
    badge.hidden = !visible;
    const boxes = visible ? [anchor] : [];
    popup.hidden = mode === 'closed';
    badge.setAttribute('aria-expanded', String(mode === 'menu'));
    if (!popup.hidden) {
        popup.style.maxHeight = String(Math.floor(screen.height / scale) - 16) + 'px';
        popup.style.maxWidth = String(Math.floor(screen.width / scale) - 16) + 'px';
        const panel = dimensions(popup);
        const [px, py] = panelPosition(anchor, panel, screen, mode === 'notice');
        boxes.push({x: px, y: py, ...panel});
        const left = visible ? Math.min(x, px) : px;
        const top = visible ? Math.min(y, py) : py;
        popup.style.left = String((px - left) / scale) + 'px';
        popup.style.top = String((py - top) / scale) + 'px';
        badge.style.left = String((x - left) / scale) + 'px';
        badge.style.top = String((y - top) / scale) + 'px';
    } else {
        badge.style.left = badge.style.top = '0';
    }
    void invoke('present', {boxes, activate});
}

function setMode(next: typeof mode, agent?: Agent) {
    clearTimeout(hideTimer);
    noticeId++;
    noticeAgent = agent;
    mode = next;
    popup.className = next === 'notice' ? 'notice' : '';
}

function close() {
    setMode('closed');
    popup.replaceChildren();
    place();
}

function reset() {
    placement.name = '';
    placement.position = [-1, -1];
    localStorage.removeItem('placement');
    void invoke('monitor', {name: ''}).then(primary => {
        display = primary;
        place();
    });
}

function openSettings() {
    setMode('settings');
    preferences(
        () => {
            close();
            connect();
        },
        close,
        reset,
    );
    popup.scrollTop = 0;
    place(true);
}

function openMenu() {
    setMode('menu');
    menu(summary, shortcut, focus, openSettings);
    popup.scrollTop = 0;
    place(true);
}

function notice(text: string, agent?: Agent) {
    if (mode === 'settings' || mode === 'menu') {
        return;
    }
    setMode('notice', agent);
    const button = document.createElement('button');
    button.className = 'toast herdr-pip-toast' + (agent ? ' herdr-pip-toast-' + agent.status : '');
    button.textContent = text;
    button.addEventListener('click', () => {
        if (agent) {
            focus(agent);
        } else {
            close();
        }
    });
    popup.replaceChildren(button);
    place();
    hideTimer = window.setTimeout(close, settings.seconds * 1000);
}

function currentAgent(agent: Agent) {
    return summary.agents.some(
        a =>
            a.machine?.id === agent.machine?.id &&
            a.paneId === agent.paneId &&
            a.status === agent.status &&
            a.since === agent.since,
    );
}

async function alertChanges(changed: Agent[]) {
    const sound = alertSound(changed, settings.sound);
    const toast = agentToast(changed, settings, translate);
    if (!sound && !toast) {
        return;
    }
    const id = ++noticeId;
    const allowed = await invoke('notify', {quiet: settings.quiet, sound});
    if (allowed && toast && id === noticeId && currentAgent(toast.agent)) {
        notice(toast.text, toast.agent);
    }
}

function focus(agent: Agent) {
    if (focusing) {
        return;
    }
    focusing = true;
    close();
    const current = generation;
    void invoke('focus_agent', {generation, pane: agent.paneId, machine: agent.machine?.id ?? ''}).catch(() => {
        if (current === generation) {
            focusing = false;
            notice('WSL 連線已中斷，請稍後再試。');
        }
    });
}

async function reveal(workspace: string | null) {
    const current = generation;
    const titles = await invoke('chrome_titles').catch(() => []);
    if (current !== generation) {
        return;
    }
    const title = pickCodeServerWindow(titles, t => t, workspace ?? '');
    const raised = title !== null && (await invoke('raise_chrome', {title}).catch(() => false));
    if (current !== generation) {
        return;
    }
    focusing = false;
    if (title === null) {
        notice('無法辨識唯一的 code-server 視窗，請手動切換到正確的工作區。');
    } else if (!raised) {
        notice('Windows 未切換視窗，請手動切回 Chrome。');
    } else if (workspace === null) {
        notice('已切換 Herdr pane。請確認 Herdr PiP Terminal 已啟用，並手動檢查終端機與機器。');
    }
}

function refresh(next: Summary, changed: Agent[] = [], live = false) {
    const empty = !summary.agents.length;
    summary = next;
    paint(next, changed, showBadge(), live);
    // Keep rows stable under the pointer until the menu is reopened.
    if (mode === 'menu' && (empty || !next.agents.length)) {
        menu(summary, shortcut, focus, openSettings);
    }
    if (noticeAgent && !currentAgent(noticeAgent)) {
        close();
    } else {
        place();
    }
    if (changed.length) {
        void alertChanges(changed);
    }
}

function receive(data: Reply) {
    switch (data.type) {
        case 'update':
            refresh(data.summary, data.changed, data.live);
            break;
        case 'focused':
            void reveal(data.workspace);
            break;
        case 'error':
            focusing = false;
            if (summary.kind === 'waiting') {
                refresh({...WAITING, kind: 'error', message: data.message});
            } else {
                notice(data.message);
            }
            break;
    }
}

function disconnected(message: string) {
    generation++;
    focusing = false;
    refresh({...WAITING, kind: 'error', message});
    clearTimeout(reconnectTimer);
    reconnectTimer = window.setTimeout(connect, 30_000);
}

function connect() {
    const {distro, user, herdrPath, session, includeMachines, interval} = settings;
    const options: Options = {session, herdrPath, includeMachines, interval};
    clearTimeout(reconnectTimer);
    const current = ++generation;
    focusing = false;
    refresh(WAITING);
    void invoke('connect', {generation, distro, user, options}).catch((error: unknown) => {
        if (current === generation) {
            disconnected(String(error));
        }
    });
}

let origin: Point | undefined;
badge.addEventListener('pointerdown', event => {
    if (event.button === 0) {
        origin = {x: event.screenX, y: event.screenY};
        badge.setPointerCapture(event.pointerId);
    }
});
badge.addEventListener('pointercancel', () => {
    origin = undefined;
});
badge.addEventListener('pointermove', event => {
    if (!origin || !(event.buttons & 1) || Math.hypot(origin.x - event.screenX, origin.y - event.screenY) < 4) {
        return;
    }
    origin = undefined;
    badge.releasePointerCapture(event.pointerId);
    close();
    dragging = true;
    void invoke('drag')
        .then(([screen, point]) => {
            display = screen;
            placement.name = screen.name ?? '';
            placement.position = xyToPosition([point.x, point.y], dimensions(badge), area(display));
            localStorage.setItem('placement', JSON.stringify(placement));
        })
        .finally(() => {
            dragging = false;
            place();
        });
});
badge.addEventListener('click', event => {
    if (dragging || (event.detail > 0 && !origin)) {
        return;
    }
    origin = undefined;
    if (mode === 'menu' || mode === 'settings') {
        close();
    } else {
        openMenu();
    }
});
badge.addEventListener('contextmenu', event => {
    event.preventDefault();
    openSettings();
});
window.addEventListener('blur', () => {
    if (mode === 'menu' || mode === 'settings') {
        close();
    }
});
window.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        close();
    }
    if (mode === 'menu' && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        const buttons = [...popup.querySelectorAll<HTMLButtonElement>('button:enabled')];
        const index = buttons.findIndex(b => b === document.activeElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        buttons[(index + step + buttons.length) % buttons.length]?.focus();
    }
});

async function start() {
    display = await invoke('monitor', {name: placement.name});
    shortcut = await invoke('hotkey');
    await listen('bridge', ({payload}) => {
        if (payload.generation === generation) {
            receive(payload.data);
        }
    });
    await listen('disconnect', ({payload}) => {
        if (payload.generation === generation && payload.status !== 20) {
            disconnected('無法連線至 WSL。請確認發行版與使用者設定。');
        }
    });
    await listen('action', ({payload}) => {
        if (payload === 'reset') {
            reset();
        } else if (payload === 'settings') {
            openSettings();
        } else {
            openMenu();
        }
    });
    connect();
}

void start();
