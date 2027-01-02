import {readdir, readFile, stat} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {join} from 'node:path';
import {isCodeServerPtyHost, isHerdrClient, parsePpid, windowOwner} from '../src/herdr.ts';

interface Terminal {
    client: number;
    socket: string;
}

// Keep Linux PIDs and Unix sockets on the WSL side. Never pick a client by recency.
export async function findTerminal(session: string, runtime: string, proc = '/proc'): Promise<Terminal | null> {
    const clients: number[] = [];
    const hosts = new Set<number>();
    const uid = process.getuid?.();
    const pids = (await readdir(proc)).filter(name => /^\d+$/.test(name));
    for (const name of pids) {
        const path = join(proc, name);
        try {
            if ((await stat(path)).uid !== uid) {
                continue;
            }
            const argv = (await readFile(join(path, 'cmdline'), 'utf8')).split('\0').filter(Boolean);
            if (isHerdrClient(argv, session)) {
                clients.push(Number(name));
            } else if (isCodeServerPtyHost(argv)) {
                hosts.add(Number(name));
            }
        } catch {
            // Processes can exit between readdir and readFile.
        }
    }
    const connected: Terminal[] = [];
    for (const client of clients) {
        await windowOwner(
            client,
            () => false,
            async pid => {
                const parent = parsePpid(await readFile(join(proc, String(pid), 'stat'), 'utf8').catch(() => ''));
                if (!hosts.has(parent)) {
                    return parent;
                }
                const socket = join(runtime, 'herdr-pip-' + String(pid) + '.sock');
                const info = await stat(socket).catch(() => null);
                if (info?.isSocket() === true && info.uid === uid) {
                    connected.push({client, socket});
                }
                return 0;
            },
        );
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
            stream.write(JSON.stringify({client, machine, session}) + '\n');
        });
        stream.on('data', (data: string) => {
            reply += data;
            if (reply.includes('\n') || reply.length > 4096) {
                finish();
            }
        });
    });
}
