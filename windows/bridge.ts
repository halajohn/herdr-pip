import {execFile} from 'node:child_process';
import {createConnection} from 'node:net';
import type {Socket} from 'node:net';
import {homedir, userInfo} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {
    WAITING,
    agentArgs,
    combineSummaries,
    isPaneId,
    parseMachines,
    parseSocketPath,
    parseStreamLine,
    subscribeRequest,
    summarize,
    trackSummary,
} from '../src/herdr.ts';
import type {Agent, Machine, PollResult, Remote, Summary} from '../src/herdr.ts';
import type {Options, Update} from './protocol.ts';
import {findTerminal, reveal} from './terminal.ts';

interface Source {
    machine?: Machine;
    summary: Summary;
    busy?: boolean;
    pending?: boolean;
}

export class Monitor {
    private readonly local: Source = {summary: WAITING};
    private remotes: Map<string, Source & Remote> | null = new Map();
    private readonly options: Options;
    private readonly publish: (update: Update) => void;
    private readonly env: NodeJS.ProcessEnv;
    private readonly executable: string;
    private readonly abort = new AbortController();
    private timer?: NodeJS.Timeout;
    private socket: Socket | null = null;
    private subscription = '';
    private live = false;
    private lastPoll = 0;
    private discovering = false;

    constructor(options: Options, publish: (update: Update) => void, env = process.env) {
        this.options = options;
        this.publish = publish;
        // wsl.exe --exec does not load the interactive shell's Cargo environment.
        const home = env['HOME'] ?? homedir();
        const path = [join(home, '.local/bin'), env['PATH'] ?? '/usr/bin:/bin', join(home, '.cargo/bin')];
        this.env = {...env, HOME: home, PATH: path.join(':')};
        this.executable = options.herdrPath || 'herdr';
    }

    start(): void {
        const tick = () => {
            if (!this.live || Date.now() - this.lastPoll >= 60_000) {
                void this.poll(this.local);
            }
            if (this.options.includeMachines) {
                void this.discover();
            }
        };
        this.timer = setInterval(tick, this.options.interval * 1000);
        tick();
    }

    stop(): void {
        clearInterval(this.timer);
        this.abort.abort();
        this.socket?.destroy();
    }

    private run(args: string[]): Promise<PollResult> {
        return new Promise(resolve => {
            execFile(
                this.executable,
                args,
                {env: this.env, timeout: 10_000, signal: this.abort.signal},
                (error, stdout, stderr) => {
                    resolve({exitOk: !error, stdout, stderr, missing: error?.code === 'ENOENT'});
                },
            );
        });
    }

    private send(changed: Agent[] = []): void {
        if (this.abort.signal.aborted) {
            return;
        }
        const summary = combineSummaries(this.local.summary, this.remotes && [...this.remotes.values()]);
        this.publish({summary, changed, live: this.live});
    }

    private async discover(): Promise<void> {
        if (this.discovering) {
            return;
        }
        this.discovering = true;
        const result = await this.run(['machine', 'list', '--json']);
        this.discovering = false;
        if (this.abort.signal.aborted) {
            return;
        }
        const machines = result.exitOk === true ? parseMachines(result.stdout ?? '') : null;
        const previous = this.remotes;
        this.remotes =
            machines &&
            new Map(
                machines.map(machine => {
                    const old = previous?.get(machine.id);
                    return [machine.id, old?.machine.label === machine.label ? old : {machine, summary: WAITING}];
                }),
            );
        for (const source of this.remotes?.values() ?? []) {
            void this.poll(source);
        }
        this.send();
    }

    // Skip overlapping timer ticks. Events and focus requests need one catch-up read.
    private async poll(source: Source, reason: 'timer' | 'refresh' = 'timer'): Promise<void> {
        if (source.busy === true) {
            if (reason === 'refresh') {
                source.pending = true;
            }
            return;
        }
        source.busy = true;
        const result = await this.run([...agentArgs(this.options.session, source.machine), 'list']);
        if (this.abort.signal.aborted || (source.machine && this.remotes?.get(source.machine.id) !== source)) {
            return;
        }
        const {summary, changed} = trackSummary(source.summary, summarize(result, source.machine), Date.now());
        if (summary.kind === 'missing') {
            const distro = this.env['WSL_DISTRO_NAME'] ?? 'WSL';
            const target = this.executable === 'herdr' ? this.env['HOME'] : this.executable;
            summary.message = [distro, userInfo().username, target].join(' · ');
        }
        source.summary = summary;
        const request = source === this.local ? this.updateSubscription(summary) : null;
        this.send(changed);
        if (request !== null) {
            await this.subscribe(request);
        }
        source.busy = false;
        if (source.pending === true) {
            source.pending = false;
            void this.poll(source);
        }
    }

    // Retire the old stream before publishing. A new connection can wait until after the update.
    private updateSubscription(summary: Summary): string | null {
        this.lastPoll = Date.now();
        const request =
            summary.kind === 'agents' ? subscribeRequest(summary.agents.map(a => a.paneId).filter(isPaneId)) : null;
        if (this.socket && this.subscription === request) {
            return null;
        }
        this.socket?.destroy();
        this.socket = null;
        this.live = false;
        return request;
    }

    private async subscribe(request: string): Promise<void> {
        const session = this.options.session;
        const status = await this.run([...(session ? ['--session=' + session] : []), 'status', 'server']);
        const path = parseSocketPath(status.stdout ?? '');
        if (path === null || this.abort.signal.aborted) {
            return;
        }
        const socket = createConnection(path);
        this.socket = socket;
        this.subscription = request;
        socket.on('error', () => socket.destroy());
        socket.once('close', () => {
            if (this.socket === socket) {
                this.socket = null;
                if (!this.live) {
                    return;
                }
                this.live = false;
                this.send();
            }
        });
        socket.setTimeout(5000, () => socket.destroy());
        const lines = createInterface({input: socket});
        lines.on('error', () => socket.destroy());
        lines.on('line', line => {
            if (socket !== this.socket || this.abort.signal.aborted) {
                return;
            }
            const event = parseStreamLine(line);
            if (event.kind === 'started') {
                socket.setTimeout(0);
                this.live = true;
            }
            if (event.kind === 'started' || event.kind === 'event') {
                // Catch changes between the initial poll and subscription acknowledgement.
                void this.poll(this.local, 'refresh');
            } else if (event.kind === 'error') {
                socket.destroy();
            }
        });
        socket.write(request);
    }

    async focus(pane: string, machine: string): Promise<string | null> {
        const source = machine ? this.remotes?.get(machine) : this.local;
        if (!source || !isPaneId(pane) || !source.summary.agents.some(a => a.paneId === pane)) {
            throw new Error('Agent is no longer available.');
        }
        const {session} = this.options;
        const result = await this.run([...agentArgs(session, source.machine), 'focus', pane]);
        if (result.exitOk !== true) {
            throw new Error('Herdr could not focus the selected agent.');
        }
        void this.poll(source, 'refresh');
        const runtime = this.env['XDG_RUNTIME_DIR'] ?? '/run/user/' + String(process.getuid?.());
        const terminal = await findTerminal(session, runtime);
        return terminal ? reveal(terminal, machine, session) : null;
    }
}
