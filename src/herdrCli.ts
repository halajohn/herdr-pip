import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {WAITING, agentArgs, parseMachines, summarize} from './herdr.ts';
import type {Machine, PollResult, Remote, Summary} from './herdr.ts';

const POLL_TIMEOUT_S = 10;

function errorMessage(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

function findHerdr(): string | null {
    const local = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'herdr']);
    return GLib.find_program_in_path('herdr') ?? (GLib.file_test(local, GLib.FileTest.IS_EXECUTABLE) ? local : null);
}

export type FocusResult = 'started' | 'not-found' | 'launch-failed';

// One in-flight command and timeout per source. A slow SSH request must never
// hold up the local event stream or another machine.
class HerdrPoll {
    private readonly _args: () => string[];
    private readonly _onResult: (result: PollResult) => void;
    private readonly _cancellable = new Gio.Cancellable();
    private _sourceId = 0;
    private _poll: Gio.Subprocess | null = null;
    private _killId = 0;
    private _again = false;

    constructor(args: () => string[], onResult: (result: PollResult) => void) {
        this._args = args;
        this._onResult = onResult;
    }

    stop(): void {
        this._stopTimer();
        this._again = false;
        this._dropPoll();
    }

    destroy(): void {
        this.stop();
        this._cancellable.cancel();
    }

    start(seconds: number, pollNow = true): void {
        this._stopTimer();
        this._sourceId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this.poll();
            return GLib.SOURCE_CONTINUE;
        });
        if (pollNow) {
            this.poll();
        }
    }

    refresh(): void {
        if (this._poll) {
            this._again = true;
            return;
        }
        this.poll();
    }

    restart(): void {
        this._again = false;
        this._dropPoll();
        this.poll();
    }

    poll(): void {
        if (this._poll) {
            return;
        }
        const herdr = findHerdr();
        if (herdr === null) {
            this._onResult({missing: true});
            return;
        }

        let proc: Gio.Subprocess;
        try {
            proc = Gio.Subprocess.new(
                [herdr, ...this._args()],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
            );
        } catch (e) {
            this._onResult({exitOk: false, stderr: errorMessage(e)});
            return;
        }
        this._poll = proc;
        this._killId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_TIMEOUT_S, () => {
            this._killId = 0;
            proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });

        proc.communicate_utf8_async(null, this._cancellable, (_source, res) => {
            let result: PollResult;
            try {
                const [, stdout, stderr] = proc.communicate_utf8_finish(res) as [boolean, string | null, string | null];
                result = {exitOk: proc.get_successful(), stdout: stdout ?? '', stderr: stderr ?? ''};
            } catch (e) {
                if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    return;
                }
                result = {exitOk: false, stderr: errorMessage(e)};
            }
            if (this._cancellable.is_cancelled() || this._poll !== proc) {
                return;
            }
            this._clearKill();
            this._poll = null;
            this._onResult(result);
            if (this._again) {
                this._again = false;
                this.poll();
            }
        });
    }

    private _dropPoll(): void {
        this._clearKill();
        this._poll?.force_exit();
        this._poll = null;
    }

    private _clearKill(): void {
        if (this._killId) {
            GLib.source_remove(this._killId);
            this._killId = 0;
        }
    }

    private _stopTimer(): void {
        if (this._sourceId) {
            GLib.source_remove(this._sourceId);
            this._sourceId = 0;
        }
    }
}

interface PolledRemote extends Remote {
    poll: HerdrPoll;
}

export class HerdrCli {
    readonly local: HerdrPoll;
    private readonly _session: () => string;
    private readonly _onSummary: (summary: Summary, remote?: Remote) => void;
    private readonly _onMachinesChanged: () => void;
    private readonly _discovery: HerdrPoll;
    private _remotes: PolledRemote[] | null = [];
    private readonly _cancellable = new Gio.Cancellable();
    private readonly _procs = new Set<Gio.Subprocess>();

    constructor(
        session: () => string,
        onSummary: (summary: Summary, remote?: Remote) => void,
        onMachinesChanged: () => void,
    ) {
        this._session = session;
        this._onSummary = onSummary;
        this._onMachinesChanged = onMachinesChanged;
        this.local = new HerdrPoll(
            () => [...agentArgs(session()), 'list'],
            result => {
                onSummary(summarize(result));
            },
        );
        this._discovery = new HerdrPoll(
            () => ['machine', 'list', '--json'],
            result => {
                this._setMachines(result.exitOk === true ? parseMachines(result.stdout ?? '') : null);
            },
        );
    }

    get remotes(): readonly Remote[] | null {
        return this._remotes;
    }

    setMachineInterval(seconds: number): void {
        if (seconds > 0) {
            this._discovery.start(seconds);
        } else {
            this._discovery.stop();
            this._setMachines([]);
        }
    }

    private _setMachines(machines: Machine[] | null): void {
        const old = new Map(this._remotes?.map(remote => [remote.machine.id, remote]));
        this._remotes =
            machines?.map(machine => {
                const existing = old.get(machine.id);
                if (existing?.machine.label === machine.label) {
                    old.delete(machine.id);
                    return existing;
                }
                const remote: PolledRemote = {
                    machine,
                    summary: WAITING,
                    poll: new HerdrPoll(
                        () => [...agentArgs('', machine), 'list'],
                        result => {
                            this._onSummary(summarize(result, machine), remote);
                        },
                    ),
                };
                return remote;
            }) ?? null;
        for (const remote of old.values()) {
            remote.poll.destroy();
        }
        this._onMachinesChanged();
        for (const remote of this._remotes ?? []) {
            remote.poll.poll();
        }
    }

    destroy(): void {
        this.local.destroy();
        this._discovery.destroy();
        for (const remote of this._remotes ?? []) {
            remote.poll.destroy();
        }
        this._cancellable.cancel();
        for (const proc of this._procs) {
            proc.force_exit();
        }
        this._procs.clear();
    }

    focus(paneId: string, machine: Machine | undefined, onComplete: (ok: boolean) => void): FocusResult {
        const herdr = this.binary();
        if (herdr === null) {
            return 'not-found';
        }
        if (machine && !this._remotes?.find(remote => remote.machine.id === machine.id)) {
            return 'launch-failed';
        }
        let proc: Gio.Subprocess;
        try {
            proc = Gio.Subprocess.new(
                [herdr, ...agentArgs(this._session(), machine), 'focus', paneId],
                Gio.SubprocessFlags.STDOUT_SILENCE,
            );
        } catch (e) {
            console.error(`herdr-pip: failed to run ${herdr} agent focus: ${errorMessage(e)}`);
            return 'launch-failed';
        }
        this._procs.add(proc);
        proc.wait_check_async(this._cancellable, (_source, res) => {
            this._procs.delete(proc);
            try {
                proc.wait_check_finish(res);
            } catch (e) {
                if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    return;
                }
                console.error(`herdr-pip: agent focus ${paneId} failed: ${errorMessage(e)}`);
                onComplete(false);
                return;
            }
            onComplete(true);
        });
        return 'started';
    }

    binary(): string | null {
        return findHerdr();
    }

    session(): string {
        return this._session();
    }
}
