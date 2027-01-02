import {RING_GAP, RING_RGB, RING_WIDTH, agentGrid, badgeStyle} from '../src/appearance.ts';
import {agentText, durationText, isPaneId, menuOrder, showProjects, statusName, summaryText} from '../src/herdr.ts';
import type {Agent, Summary} from '../src/herdr.ts';
import {RingQueue, ringSegment} from '../src/ring.ts';

const defaults = {
    distro: '',
    user: '',
    herdrPath: '',
    session: '',
    interval: 5,
    includeMachines: false,
    size: 42,
    cells: true,
    ring: true,
    mode: 'always',
    color: '#1d2029',
    opacity: 95,
    blocked: true,
    done: true,
    seconds: 6,
    sound: 'blocked',
    quiet: true,
};
type Settings = typeof defaults;

export function read<T>(key: string, initial: T): T {
    try {
        return {...initial, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<T>)};
    } catch {
        return initial;
    }
}

function required<T>(node: T | null): T {
    if (node === null) {
        throw new Error('Missing interface element');
    }
    return node;
}

export const settings = read('settings', defaults);
export const badge = required(document.querySelector<HTMLButtonElement>('#badge'));
export const popup = required(document.querySelector<HTMLElement>('#popup'));
const grid = required(document.querySelector<HTMLElement>('#grid'));
const ring = required(document.querySelector<SVGSVGElement>('#ring'));
const progress = required(document.querySelector<SVGRectElement>('#progress'));
const connection = document.createElement('small');
const queue = new RingQueue();
let frame = 0;
let working = false;

const labels: Record<string, string> = {
    'blocked': '需要處理',
    'done': '完成',
    'working': '進行中',
    'idle': '閒置',
    'unknown': '未知',
    'No agents running': '目前沒有執行中的 agent',
    'Herdr is not running': 'Herdr 尚未啟動',
    'herdr command not found': '在 WSL 找不到 herdr 指令',
    'Checking Herdr…': '正在連線到 Herdr…',
    '%s needs you': '%s 需要你處理',
    '%s is done': '%s 已完成',
    '(+%d more)': '（另有 %d 項）',
};
export function translate(text: string): string {
    return labels[text] ?? text;
}

function animate(now: number) {
    const state = queue.current(now, working);
    const segment = state && ringSegment(state, now);
    progress.style.opacity = String(segment?.alpha ?? 0);
    if (state && segment) {
        progress.style.stroke = 'rgb(' + RING_RGB[state.status].join(',') + ')';
        progress.style.strokeDasharray = String(segment.length * 100) + ' ' + String((1 - segment.length) * 100);
        progress.style.strokeDashoffset = String(-segment.offset * 100);
    }
    frame = state ? requestAnimationFrame(animate) : 0;
}

export function paint(summary: Summary, changed: Agent[], visible: boolean, live: boolean): void {
    connection.textContent = live ? 'WSL2 · 即時' : 'WSL2';
    const inactive = summary.kind !== 'agents';
    const agents = menuOrder(summary.agents);
    const {cells, width, height, cellSize} = agentGrid(settings.size, settings.cells ? agents.map(a => a.status) : []);
    const outset = settings.ring ? RING_WIDTH + RING_GAP : 0;
    badge.title = summaryText(summary, translate);
    badge.style.width = String(width + 2 * outset) + 'px';
    badge.style.height = String(height + 2 * outset) + 'px';
    const rgb = Number.parseInt(settings.color.slice(1), 16);
    grid.style.cssText = badgeStyle(
        {color: [rgb >> 16, (rgb >> 8) & 255, rgb & 255], opacity: settings.opacity},
        inactive,
    );
    grid.style.inset = String(outset) + 'px';
    grid.classList.toggle('herdr-pip-inactive', inactive);
    grid.replaceChildren(
        ...cells.map(({x, y, status}) => {
            const cell = document.createElement('i');
            cell.className = 'herdr-pip-cell herdr-pip-' + status;
            cell.style.left = String(x - 1) + 'px';
            cell.style.top = String(y - 1) + 'px';
            cell.style.width = cell.style.height = String(cellSize) + 'px';
            return cell;
        }),
    );
    const active = settings.ring && visible && !inactive;
    ring.style.display = active ? 'block' : 'none';
    for (const rect of ring.querySelectorAll('rect')) {
        rect.setAttribute('x', String(RING_WIDTH / 2));
        rect.setAttribute('y', String(RING_WIDTH / 2));
        rect.setAttribute('width', String(width + 2 * outset - RING_WIDTH));
        rect.setAttribute('height', String(height + 2 * outset - RING_WIDTH));
        rect.setAttribute('stroke-width', String(RING_WIDTH));
    }
    if (active) {
        queue.push(changed);
    } else {
        queue.clear();
    }
    working = active && agents.some(a => a.status === 'working');
    if (!frame) {
        animate(performance.now());
    }
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

export function menu(summary: Summary, key: string, focus: (a: Agent) => void, prefs: () => void): void {
    const header = element('header', 'Herdr');
    header.append(connection);
    popup.replaceChildren(header, element('div', summaryText(summary, translate), 'details'));
    if (summary.kind === 'missing') {
        popup.append(
            element('div', summary.message, 'details'),
            element('div', '請確認發行版與帳號，或在設定填入 command -v herdr 顯示的完整路徑。', 'details'),
        );
    }
    const projects = showProjects(summary.agents);
    for (const agent of menuOrder(summary.agents)) {
        const row = element('button', '', 'agent');
        row.disabled = !isPaneId(agent.paneId);
        if (projects && agent.project) {
            row.append(element('span', agent.project, 'project'));
        }
        row.title = agentText(agent, summary.sources ? '本機' : '');
        row.append(element('span', row.title, 'name'));
        if (agent.since !== null) {
            row.append(element('small', durationText(Date.now() - agent.since), 'herdr-pip-age'));
        }
        row.append(
            element(
                'span',
                agent.statusLabel || statusName(agent.status, translate),
                'herdr-pip-pill herdr-pip-' + agent.status,
            ),
        );
        row.addEventListener('click', () => {
            focus(agent);
        });
        popup.append(row);
    }
    for (const {machine, kind, count} of summary.sources ?? []) {
        if (!count) {
            const detail = kind === 'agents' ? '沒有 agent' : kind === 'waiting' ? '連線中' : '無法連線';
            popup.append(element('div', (machine?.label ?? '本機') + ' · ' + detail, 'source'));
        }
    }
    if (summary.discoveryFailed === true) {
        popup.append(element('div', '無法列出已儲存的機器', 'source'));
    }
    const footer = element('div', '', 'foot');
    const button = element('button', '設定');
    button.addEventListener('click', prefs);
    footer.append(element('small', key || '快捷鍵無法使用'), button);
    popup.append(footer);
}

export function preferences(save: () => void, close: () => void, reset: () => void): void {
    popup.replaceChildren(
        required(document.querySelector<HTMLTemplateElement>('#preferences')).content.cloneNode(true),
    );
    const form = required(popup.querySelector('form'));
    const inputs = form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select');
    for (const input of inputs) {
        const value = settings[input.name as keyof Settings];
        if (typeof value === 'boolean' && input instanceof HTMLInputElement) {
            input.checked = value;
        } else {
            input.value = String(value);
        }
    }
    form.addEventListener('submit', e => {
        e.preventDefault();
        for (const input of inputs) {
            const value =
                input instanceof HTMLInputElement && input.type === 'checkbox'
                    ? input.checked
                    : input instanceof HTMLInputElement && input.type === 'number'
                      ? input.valueAsNumber
                      : input.value.trim();
            Object.assign(settings, {[input.name]: value});
        }
        localStorage.setItem('settings', JSON.stringify(settings));
        save();
    });
    required(form.querySelector<HTMLButtonElement>('#cancel')).addEventListener('click', close);
    required(form.querySelector<HTMLButtonElement>('#reset')).addEventListener('click', reset);
}
