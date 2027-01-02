import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {findClientOwners, pickCodeServerWindow, pickHerdrWindow, terminalRequest, terminalSocket} from './herdr.ts';
import type {Terminal} from './herdr.ts';

export function promisifyGio(): void {
    Gio._promisify(Gio.File.prototype, 'load_contents_async');
    Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
    Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
}

async function readText(path: string, cancellable: Gio.Cancellable): Promise<string> {
    try {
        const [contents] = await Gio.File.new_for_path(path).load_contents_async(cancellable);
        return new TextDecoder().decode(contents);
    } catch {
        return '';
    }
}

async function userPids(cancellable: Gio.Cancellable): Promise<number[]> {
    const user = GLib.get_user_name();
    const pids: number[] = [];
    let children: Gio.FileEnumerator;
    try {
        children = await Gio.File.new_for_path('/proc').enumerate_children_async(
            'standard::name,owner::user',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
        );
    } catch {
        return pids;
    }
    try {
        for (;;) {
            const infos = await children.next_files_async(256, GLib.PRIORITY_DEFAULT, cancellable);
            if (!infos.length) {
                break;
            }
            for (const info of infos) {
                const pid = Number(info.get_name());
                if (Number.isInteger(pid) && info.get_attribute_string('owner::user') === user) {
                    pids.push(pid);
                }
            }
        }
    } finally {
        children.close(null);
    }
    return pids;
}

interface HerdrTarget {
    window: Meta.Window | null;
    terminal: Terminal | null;
}

function socketPath(shell: number): string {
    return GLib.build_filenamev([GLib.get_user_runtime_dir(), terminalSocket(shell)]);
}

export function codeServerWindow(workspace: string): Meta.Window | null {
    const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
    return pickCodeServerWindow(
        windows.filter(w =>
            /chrome|chromium|firefox|brave|edge|vivaldi|opera|zen-browser|epiphany/i.test(w.get_wm_class() ?? ''),
        ),
        w => w.get_title() as string | null,
        workspace,
    );
}

export async function findHerdrTarget(session: string, cancellable: Gio.Cancellable): Promise<HerdrTarget> {
    const pids = await userPids(cancellable);
    const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
    const {windows: owners, terminals} = await findClientOwners(
        pids,
        session,
        (pid, file) => readText(`/proc/${pid}/${file}`, cancellable),
        new Set(windows.map(w => w.get_pid())),
    );
    if (cancellable.is_cancelled()) {
        return {window: null, terminal: null};
    }
    const native = pickHerdrWindow(
        windows.filter(w => owners.has(w.get_pid())),
        w => w.get_title() as string | null,
    );
    const connected = terminals.filter(t => GLib.file_test(socketPath(t.shell), GLib.FileTest.EXISTS));
    const terminal = connected.length === 1 ? connected[0] : terminals.length === 1 ? terminals[0] : null;
    if (terminal && (!native || connected.length === 1)) {
        return {window: null, terminal};
    }
    return {window: native, terminal: null};
}

// Shared with the isolated testkit.
export async function findHerdrWindow(session: string, cancellable: Gio.Cancellable): Promise<Meta.Window | null> {
    const {window, terminal} = await findHerdrTarget(session, cancellable);
    return terminal ? codeServerWindow('') : window;
}

export async function revealTerminal(
    terminal: Terminal,
    machine: string,
    session: string,
    cancellable: Gio.Cancellable,
): Promise<string | null> {
    const client = new Gio.SocketClient({timeout: 10});
    const conn = await client.connect_async(Gio.UnixSocketAddress.new(socketPath(terminal.shell)), cancellable);
    try {
        const message = terminalRequest(terminal.client, machine, session);
        await conn
            .get_output_stream()
            .write_all_async(new TextEncoder().encode(message), GLib.PRIORITY_DEFAULT, cancellable);
        const input = new Gio.DataInputStream({base_stream: conn.get_input_stream()});
        const [line] = await input.read_line_async(GLib.PRIORITY_DEFAULT, cancellable);
        const reply = line && new TextDecoder().decode(line);
        return reply?.startsWith('ok ') === true ? reply.slice(3) : null;
    } finally {
        conn.close(null);
    }
}
