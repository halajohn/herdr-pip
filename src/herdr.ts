const STATUSES = ['blocked', 'done', 'working', 'idle', 'unknown'] as const;
export type Status = (typeof STATUSES)[number];

function needsAttention(status: Status) {
    return status === 'blocked' || status === 'done';
}

export interface Machine {
    id: string;
    label: string;
}

export interface Agent {
    machine?: Machine;
    agent: string;
    status: Status;
    statusLabel: string;
    title: string;
    paneId: string;
    focused: boolean;
    project: string;
    since: number | null;
}

interface StatusCount {
    status: Status;
    count: number;
}

export interface Summary {
    kind: 'agents' | 'offline' | 'missing' | 'error' | 'waiting';
    agents: Agent[];
    parts: StatusCount[];
    attention: boolean;
    message: string;
    sources?: {machine: Machine | null; kind: Summary['kind']; count: number}[];
    discoveryFailed?: boolean;
}

export interface PollResult {
    exitOk?: boolean;
    stdout?: string;
    stderr?: string;
    missing?: boolean;
}

interface HerdrError {
    code: string;
    message: string;
}

function isStatus(value: unknown): value is Status {
    return STATUSES.some(s => s === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function str(value: unknown, fallback: string): string {
    return typeof value === 'string' ? value : fallback;
}

function firstText(values: readonly unknown[], fallback: string): string {
    for (const value of values) {
        if (typeof value === 'string' && value.trim() !== '') {
            return value;
        }
    }

    return fallback;
}

const CLI_ID = /^[^-\s]\S*$/;

export function isPaneId(paneId: string): boolean {
    return CLI_ID.test(paneId);
}

export function parseMachines(text: string): Machine[] | null {
    const rows = parseJson(text);
    if (!Array.isArray(rows)) {
        return null;
    }
    const machines = new Map<string, Machine>();
    for (const row of rows as unknown[]) {
        if (!isRecord(row) || row['enabled'] !== true) {
            continue;
        }
        const id = str(row['id'], '');
        if (CLI_ID.test(id) && !machines.has(id)) {
            machines.set(id, {id, label: firstText([row['label']], id)});
        }
    }
    return [...machines.values()];
}

export function agentArgs(session: string, machine?: Machine): string[] {
    if (machine) {
        return ['--machine', machine.id, 'agent'];
    }
    return [...(session ? [`--session=${session}`] : []), 'agent'];
}

const NOT_CLIENT = new Set([
    'server',
    'remote-client-bridge',
    'remote-api-bridge',
    'agent',
    'pane',
    'workspace',
    'worktree',
    'tab',
    'api',
    'status',
    'notification',
    'integration',
    'config',
    'channel',
    'machine',
    'update',
    'completion',
    'completions',
    'terminal',
    'plugin',
    '--version',
    '-V',
    '--help',
    '-h',
    '--default-config',
    '--skill',
]);

const INTERPRETER = /^(?:env|sh|bash|dash|zsh|ksh|fish)$/;

function sessionName(session: string): string {
    return session === 'default' ? '' : session;
}

function basename(path: string | undefined): string {
    return path?.split('/').pop() ?? '';
}

export function isHerdrClient(argv: readonly string[], session = ''): boolean {
    const start = basename(argv[0]) === 'herdr' ? 0 : INTERPRETER.test(basename(argv[0])) ? 1 : -1;
    if (start < 0 || basename(argv[start]) !== 'herdr') {
        return false;
    }
    const args = argv.slice(start + 1);
    if (args.some(arg => /^--(?:remote|machine)(?:=|$)/.test(arg))) {
        return false;
    }

    let attached = '';
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--session') {
            attached = args[++i] ?? '';
        } else if (arg?.startsWith('--session=') === true) {
            attached = arg.slice('--session='.length);
        } else if (arg === 'session') {
            if (args[i + 1] !== 'attach') {
                return false;
            }
            attached = args[i + 2] ?? '';
            break;
        } else if (arg !== undefined && NOT_CLIENT.has(arg)) {
            return false;
        }
    }
    return sessionName(attached) === sessionName(session);
}

export function parsePpid(stat: string): number {
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ppid = Number(fields[1]);
    return Number.isInteger(ppid) && ppid > 0 ? ppid : 0;
}

export interface Terminal {
    client: number;
    shell: number;
}

// Only inspect processes owned by this user. Disappearing /proc entries read as empty strings.
export async function findClientOwners(
    pids: readonly number[],
    session: string,
    read: (pid: number, file: 'cmdline' | 'stat') => Promise<string>,
    windowPids?: ReadonlySet<number>,
): Promise<{windows: Set<number>; terminals: Terminal[]}> {
    const clients: number[] = [];
    const hosts = new Set<number>();
    await Promise.all(
        pids.map(async pid => {
            const argv = (await read(pid, 'cmdline')).split('\0').filter(Boolean);
            if (isHerdrClient(argv, session)) {
                clients.push(pid);
            } else if (isCodeServerPtyHost(argv)) {
                hosts.add(pid);
            }
        }),
    );

    const windows = new Set<number>();
    const terminals: Terminal[] = [];
    await Promise.all(
        clients.map(async client => {
            const seen = new Set<number>();
            let pid = client;
            while (pid > 1 && !seen.has(pid)) {
                if (windowPids?.has(pid) === true) {
                    windows.add(pid);
                    return;
                }
                seen.add(pid);
                const parent = parsePpid(await read(pid, 'stat'));
                if (hosts.has(parent)) {
                    terminals.push({client, shell: pid});
                    return;
                }
                pid = parent;
            }
        }),
    );
    return {windows, terminals};
}

export function terminalSocket(shell: number): string {
    return `herdr-pip-${shell}.sock`;
}

export function terminalRequest(client: number, machine: string, session: string): string {
    return JSON.stringify({client, machine, session}) + '\n';
}

export function parseError(text: string): HerdrError | null {
    const root = parseJson(text);
    const error = isRecord(root) ? root['error'] : null;
    return isRecord(error) && typeof error['code'] === 'string'
        ? {code: error['code'], message: str(error['message'], '')}
        : null;
}

export function parseAgentList(text: string): Agent[] | null {
    const root = parseJson(text);
    const result = isRecord(root) ? root['result'] : null;
    const agents = isRecord(result) ? result['agents'] : null;
    if (!Array.isArray(agents)) {
        return null;
    }
    return agents.map((a: unknown): Agent => {
        const r = isRecord(a) ? a : {};
        const status = isStatus(r['agent_status']) ? r['agent_status'] : 'unknown';
        const labels = isRecord(r['state_labels']) ? r['state_labels'] : {};
        return {
            agent: firstText([r['display_agent'], r['name'], r['agent']], '?'),
            status,
            statusLabel: firstText([labels[status]], ''),
            title: firstText([r['title'], r['terminal_title_stripped'], r['terminal_title']], ''),
            paneId: str(r['pane_id'], ''),
            focused: r['focused'] === true,
            project: basename(firstText([r['cwd'], r['foreground_cwd']], '').replace(/\/+$/, '')),
            since: null,
        };
    });
}

export function countByStatus(agents: readonly Agent[]): Record<Status, number> {
    const counts: Record<Status, number> = {blocked: 0, done: 0, working: 0, idle: 0, unknown: 0};
    for (const a of agents) {
        counts[a.status]++;
    }
    return counts;
}

function agentSummary(agents: Agent[]): Summary {
    const counts = countByStatus(agents);
    const parts = STATUSES.filter(s => counts[s] > 0).map(s => ({status: s, count: counts[s]}));
    return {
        kind: 'agents',
        agents,
        parts,
        attention: parts.some(p => needsAttention(p.status)),
        message: '',
    };
}

export function summarize(
    {exitOk = false, stdout = '', stderr = '', missing = false}: PollResult,
    machine?: Machine,
): Summary {
    if (missing) {
        return {kind: 'missing', agents: [], parts: [], attention: false, message: ''};
    }

    const agents = exitOk ? parseAgentList(stdout) : null;
    if (agents) {
        return agentSummary(machine ? agents.map(a => ({...a, machine})) : agents);
    }

    const error = parseError(stderr) ?? parseError(stdout);
    if (error?.code === 'server_not_running') {
        return {kind: 'offline', agents: [], parts: [], attention: false, message: ''};
    }
    return {
        kind: 'error',
        agents: [],
        parts: [],
        attention: false,
        message: error ? `${error.code}: ${error.message}` : (stderr.trim() || 'unexpected output').slice(0, 200),
    };
}

export const WAITING: Summary = {kind: 'waiting', agents: [], parts: [], attention: false, message: ''};

export interface Remote {
    machine: Machine;
    summary: Summary;
}

export function combineSummaries(local: Summary, remotes: readonly Remote[] | null): Summary {
    if (!remotes) {
        return {...local, discoveryFailed: true};
    }
    if (!remotes.length) {
        return local;
    }
    const all = [{machine: null, summary: local}, ...remotes];
    const agents = all.flatMap(({summary}) => summary.agents);
    const result = all.some(({summary}) => summary.kind === 'agents') ? agentSummary(agents) : local;
    return {
        ...result,
        sources: all.map(({machine, summary}) => ({machine, kind: summary.kind, count: summary.agents.length})),
    };
}

export type Gettext = (text: string) => string;

const untranslated: Gettext = text => text;

export function statusName(status: Status, _: Gettext = untranslated): string {
    switch (status) {
        case 'blocked':
            return _('blocked');
        case 'done':
            return _('done');
        case 'working':
            return _('working');
        case 'idle':
            return _('idle');
        case 'unknown':
            return _('unknown');
    }
}

export function summaryText(summary: Summary, _: Gettext = untranslated): string {
    switch (summary.kind) {
        case 'agents':
            return summary.parts.length
                ? summary.parts.map(p => `${p.count} ${statusName(p.status, _)}`).join(' · ')
                : _('No agents running');
        case 'offline':
            return _('Herdr is not running');
        case 'missing':
            return _('herdr command not found');
        case 'waiting':
            return _('Checking Herdr…');
        case 'error':
            return summary.message;
    }
}

export function urgentStatus(summary: Summary): Status | null {
    return summary.parts.find(p => needsAttention(p.status))?.status ?? null;
}

export function agentText(agent: Pick<Agent, 'agent' | 'title' | 'machine'>, local = ''): string {
    const name = agent.title ? `${agent.agent} · ${agent.title}` : agent.agent;
    const label = agent.machine?.label ?? local;
    return label ? `[${label}] ${name}` : name;
}

export interface AgentToast {
    agent: Agent;
    text: string;
}

export function agentToast(
    changed: readonly Agent[],
    enabled: {done: boolean; blocked: boolean},
    _: Gettext = untranslated,
): AgentToast | null {
    const [agent, ...others] = changed.filter(({status}) => needsAttention(status) && enabled[status]);
    if (!agent) {
        return null;
    }
    const message = agent.status === 'blocked' ? _('%s needs you') : _('%s is done');
    const more = others.length ? ' ' + _('(+%d more)').replace('%d', String(others.length)) : '';
    return {agent, text: message.replace('%s', agentText(agent)) + more};
}

export function badgeWanted(mode: string, summary: Summary): boolean {
    return mode === 'always' || (mode === 'attention' && summary.attention);
}

export function pickHerdrWindow<T>(windows: readonly T[], title: (window: T) => string | null): T | null {
    return windows.find(w => /herdr/i.test(title(w) ?? '')) ?? windows[0] ?? null;
}

export function isCodeServerPtyHost(argv: readonly string[]): boolean {
    return argv.includes('--type=ptyHost') && argv.some(arg => /\/code-server(?:-\d+\.\d+\.\d+)?\//.test(arg));
}

export function pickCodeServerWindow<T>(
    windows: readonly T[],
    title: (window: T) => string | null,
    workspace: string,
): T | null {
    const separator = /\s[-–—·]\s/;
    const name = workspace ? workspace.split(separator) : [];
    const matches = windows.filter(w => {
        const parts = (title(w) ?? '').split(separator);
        const marker = parts.findLastIndex(part => part.toLowerCase() === 'code-server');
        // The workspace precedes code-server. A filename alone can match another workspace.
        return marker >= 0 && name.every((part, i) => parts[marker - name.length + i] === part);
    });
    return matches.length === 1 ? (matches[0] ?? null) : null;
}

export function alertSound(changed: readonly Agent[], mode: string): 'blocked' | 'done' | null {
    if (mode === 'never') {
        return null;
    }
    if (changed.some(a => a.status === 'blocked')) {
        return 'blocked';
    }
    return mode === 'attention' && changed.some(a => a.status === 'done') ? 'done' : null;
}

// Compare snapshots from one server. The first snapshot establishes a silent baseline.
export function trackSummary(previous: Summary, current: Summary, now: number): {summary: Summary; changed: Agent[]} {
    if (previous.kind !== 'agents' || current.kind !== 'agents') {
        return {summary: current, changed: []};
    }
    const before = new Map(previous.agents.map(a => [a.paneId, a]));
    const agents: Agent[] = [];
    const changed: Agent[] = [];
    for (const a of current.agents) {
        const old = before.get(a.paneId);
        const isChange = old?.status !== a.status;
        const agent = {...a, since: isChange ? now : old.since};
        agents.push(agent);
        if (isChange) {
            changed.push(agent);
        }
    }
    return {summary: {...current, agents}, changed};
}

export function menuOrder(agents: readonly Agent[]): Agent[] {
    const rank = (a: Agent): number => STATUSES.indexOf(a.status);
    const since = (a: Agent): number => a.since ?? 0;
    return agents.toSorted((a, b) => rank(a) - rank(b) || since(a) - since(b));
}

export function showProjects(agents: readonly Agent[]): boolean {
    return new Set(agents.map(a => a.project).filter(p => p !== '')).size > 1;
}

export function durationText(ms: number): string {
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 1) {
        return '<1m';
    }
    if (minutes < 60) {
        return `${minutes}m`;
    }
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function parseSocketPath(statusOutput: string): string | null {
    const path = /^socket:[ \t]*(\S.*)$/m.exec(statusOutput)?.[1]?.trim();
    return path !== undefined && path !== '' ? path : null;
}

const PANE_EVENTS = ['pane.created', 'pane.closed', 'pane.exited', 'pane.agent_detected'];

export function subscribeRequest(paneIds: readonly string[]): string {
    const subscriptions = [
        ...PANE_EVENTS.map(type => ({type})),
        ...paneIds.toSorted().map(paneId => ({type: 'pane.agent_status_changed', pane_id: paneId})),
    ];
    return `${JSON.stringify({id: 'herdr-pip', method: 'events.subscribe', params: {subscriptions}})}\n`;
}

export type StreamLine = {kind: 'started'} | {kind: 'event'} | {kind: 'error'; message: string} | {kind: 'other'};

export function parseStreamLine(line: string): StreamLine {
    const value = parseJson(line);
    if (!isRecord(value)) {
        return {kind: 'other'};
    }
    if (typeof value['event'] === 'string') {
        return {kind: 'event'};
    }
    const result = value['result'];
    if (isRecord(result) && result['type'] === 'subscription_started') {
        return {kind: 'started'};
    }
    const error = parseError(line);
    return error ? {kind: 'error', message: `${error.code}: ${error.message}`} : {kind: 'other'};
}
