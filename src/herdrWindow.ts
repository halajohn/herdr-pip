import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {
    isCodeServerPtyHost,
    isHerdrClient,
    parsePpid,
    pickCodeServerWindow,
    pickHerdrWindow,
    windowOwner,
} from './herdr.ts';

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

interface Terminal {
    client: number;
    shell: number;
}

interface HerdrTarget {
    window: Meta.Window | null;
    terminal: Terminal | null;
}

function socketPath(shell: number): string {
    return GLib.build_filenamev([GLib.get_user_runtime_dir(), `herdr-pip-${shell}.sock`]);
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
    const clients: number[] = [];
    const hosts = new Set<number>();
    await Promise.all(
        pids.map(async pid => {
            const argv = (await readText(`/proc/${pid}/cmdline`, cancellable)).split('\0').filter(Boolean);
            if (isHerdrClient(argv, session)) {
                clients.push(pid);
            } else if (isCodeServerPtyHost(argv)) {
                hosts.add(pid);
            }
        }),
    );

    const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
    const windowPids = new Set<number>(windows.map(w => w.get_pid()));
    const terminals: Terminal[] = [];
    const owners = await Promise.all(
        clients.map(client =>
            windowOwner(
                client,
                p => windowPids.has(p),
                async pid => {
                    const parent = parsePpid(await readText(`/proc/${pid}/stat`, cancellable));
                    if (hosts.has(parent)) {
                        terminals.push({client, shell: pid});
                        return 0;
                    }
                    return parent;
                },
            ),
        ),
    );
    if (cancellable.is_cancelled()) {
        return {window: null, terminal: null};
    }
    const native = pickHerdrWindow(
        windows.filter(w => w.get_pid() > 0 && owners.includes(w.get_pid())),
        w => w.get_title() as string | null,
    );
    const connected = terminals.filter(t => GLib.file_test(socketPath(t.shell), GLib.FileTest.EXISTS));
    const terminal = connected.length === 1 ? connected[0] : terminals.length === 1 ? terminals[0] : null;
    if (terminal && (!native || connected.length === 1)) {
        return {window: codeServerWindow(''), terminal};
    }
    return {window: native, terminal: null};
}

// Shared with the isolated testkit.
export async function findHerdrWindow(session: string, cancellable: Gio.Cancellable): Promise<Meta.Window | null> {
    return (await findHerdrTarget(session, cancellable)).window;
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
        const message = JSON.stringify({client: terminal.client, machine, session}) + '\n';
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
