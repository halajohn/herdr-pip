import {readdir, readFile, stat} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {join} from 'node:path';
import {findClientOwners, terminalRequest, terminalSocket} from '../src/herdr.ts';

interface Terminal {
    client: number;
    socket: string;
}

// Keep Linux PIDs and Unix sockets on the WSL side. Never pick a client by recency.
export async function findTerminal(session: string, runtime: string, proc = '/proc'): Promise<Terminal | null> {
    const uid = process.getuid?.();
    const pids = (await readdir(proc)).filter(name => /^\d+$/.test(name)).map(Number);
    const {terminals} = await findClientOwners(pids, session, async (pid, file) => {
        const path = join(proc, String(pid));
        try {
            if (file === 'cmdline' && (await stat(path)).uid !== uid) {
                return '';
            }
            return await readFile(join(path, file), 'utf8');
        } catch {
            return '';
        }
    });
    const connected: Terminal[] = [];
    for (const {client, shell} of terminals) {
        const socket = join(runtime, terminalSocket(shell));
        const info = await stat(socket).catch(() => null);
        if (info?.isSocket() === true && info.uid === uid) {
            connected.push({client, socket});
        }
    }
    return connected.length === 1 ? (connected[0] ?? null) : null;
}

export function reveal({client, socket}: Terminal, machine: string, session: string): Promise<string | null> {
    return new Promise(resolve => {
        const stream = createConnection(socket);
        let reply = '';
        const finish = () => {
            stream.destroy();
            resolve(/^ok ([^\r\n]*)\r?\n/.exec(reply)?.[1] ?? null);
        };
        stream.setEncoding('utf8');
        stream.setTimeout(10_000, finish);
        stream.once('error', finish);
        stream.once('end', finish);
        stream.once('connect', () => {
            stream.write(terminalRequest(client, machine, session));
        });
        stream.on('data', (data: string) => {
            reply += data;
            if (reply.includes('\n') || reply.length > 4096) {
                finish();
            }
        });
    });
}
