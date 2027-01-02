import {createInterface} from 'node:readline';
import {Monitor} from './bridge.ts';
import type {Options, Reply} from './protocol.ts';

function send(reply: Reply) {
    process.stdout.write(JSON.stringify(reply) + '\n');
}

// Only the native app writes to stdin. The initial options are followed by focus requests.
async function main() {
    const input = createInterface({input: process.stdin});
    let monitor: Monitor | undefined;
    input.once('close', () => monitor?.stop());
    for await (const line of input) {
        if (!monitor) {
            monitor = new Monitor(JSON.parse(line) as Options, update => {
                send({type: 'update', ...update});
            });
            monitor.start();
            continue;
        }
        try {
            const {pane, machine} = JSON.parse(line) as {pane: string; machine: string};
            send({type: 'focused', workspace: await monitor.focus(pane, machine)});
        } catch (error) {
            send({type: 'error', message: error instanceof Error ? error.message : 'Could not switch agent.'});
        }
    }
    monitor?.stop();
}

void main();
