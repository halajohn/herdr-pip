import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import type {Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import type {TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Monitor} from '../windows/bridge.ts';
import {findTerminal, reveal} from '../windows/terminal.ts';
import type {Update} from '../windows/protocol.ts';

function directory(t: TestContext) {
    const home = mkdtempSync(join(tmpdir(), 'herdr-pip-'));
    t.after(() => {
        rmSync(home, {recursive: true, force: true});
    });
    return home;
}

test('WSL finds the right session and sends the existing code-server companion its exact request', async t => {
    const root = directory(t);
    const proc = (pid: number, parent: number, ...argv: string[]) => {
        const path = join(root, String(pid));
        mkdirSync(path);
        writeFileSync(join(path, 'cmdline'), argv.join('\0') + '\0');
        writeFileSync(join(path, 'stat'), String(pid) + ' (test shell) S ' + String(parent) + ' 0');
    };
    proc(10, 1, '/usr/lib/code-server/lib/node', '--type=ptyHost');
    proc(20, 10, 'bash');
    proc(21, 20, 'herdr', '--session=work');
    proc(22, 20, 'herdr', 'agent', 'list');
    proc(23, 1, 'herdr', '--session=work');
    const server = createServer(socket => {
        socket.once('data', (data: Buffer) => {
            assert.equal(data.toString(), '{"client":21,"machine":"build","session":"work"}\n');
            socket.end('ok my folder\n');
        });
    });
    t.after(() => {
        server.close();
    });
    server.listen(join(root, 'herdr-pip-20.sock'));
    await once(server, 'listening');
    assert.equal(await findTerminal('', root, root), null);
    const target = await findTerminal('work', root, root);
    assert.ok(target);
    assert.equal(await reveal(target, 'build', 'work'), 'my folder');
    proc(24, 20, 'herdr', '--session=work');
    assert.equal(await findTerminal('work', root, root), null);
});

async function until(condition: () => boolean) {
    for (let i = 0; i < 150 && !condition(); i++) {
        await delay(20);
    }
    assert.ok(condition(), 'expected the bridge to publish a new agent status');
}

function monitor(t: TestContext, home: string, includeMachines: boolean, herdrPath = '') {
    const bin = join(home, '.local/bin');
    mkdirSync(bin, {recursive: true});
    symlinkSync(new URL('fake-herdr.sh', import.meta.url), join(bin, 'herdr'));
    const updates: Update[] = [];
    const bridge = new Monitor(
        {session: '', includeMachines, interval: 60, herdrPath},
        update => updates.push(update),
        {
            HOME: home,
            PATH: '/usr/bin:/bin',
            WSL_DISTRO_NAME: 'Ubuntu-26.04',
            XDG_RUNTIME_DIR: home,
        },
    );
    t.after(() => {
        bridge.stop();
    });
    bridge.start();
    return {bridge, updates};
}

test('an explicit WSL executable wins over ~/.local/bin for both list and focus', async t => {
    const home = directory(t);
    const custom = join(home, 'custom bin', 'herdr');
    mkdirSync(join(home, 'custom bin'));
    writeFileSync(
        custom,
        `#!/bin/sh
case "$*" in
    'agent list') echo '{"result":{"agents":[{"pane_id":"work:p3","agent_status":"idle"}]}}' ;;
    'agent focus work:p3') echo focused > "$HOME/result" ;;
    *) exit 1 ;;
esac
`,
        {mode: 0o755},
    );
    const {bridge, updates} = monitor(t, home, false, custom);
    await until(() => updates.length > 0);
    assert.equal(updates[0]?.summary.agents[0]?.paneId, 'work:p3');
    await bridge.focus('work:p3', '');
    assert.equal(readFileSync(join(home, 'result'), 'utf8'), 'focused\n');
});

test('a missing explicit executable reports the WSL environment without silently using another Herdr', async t => {
    const home = directory(t);
    const custom = join(home, 'absent', 'herdr');
    const {updates} = monitor(t, home, false, custom);
    await until(() => updates.length > 0);
    const summary = updates[0]?.summary;
    assert.equal(summary?.kind, 'missing');
    assert.ok(summary.message.includes('Ubuntu-26.04'));
    assert.ok(summary.message.includes(custom));
});

test('timer ticks during an outstanding WSL query do not schedule more work', async t => {
    t.mock.timers.enable({apis: ['setInterval']});
    const home = directory(t);
    const {updates} = monitor(t, home, false, join(home, 'absent'));
    // Advance before the first asynchronous ENOENT response is delivered.
    t.mock.timers.tick(60_000);
    await until(() => updates.length > 0);
    assert.equal(updates.length, 1);
    t.mock.timers.tick(60_000);
    await until(() => updates.length === 2);
});

test('renaming a machine cannot mix old agents into the new label or trigger a false alert', async t => {
    t.mock.timers.enable({apis: ['setInterval']});
    const home = directory(t);
    const save = (label: string, status: string) => {
        writeFileSync(join(home, 'fake-machines.json'), JSON.stringify([{id: 'lab', label, enabled: true}]));
        writeFileSync(
            join(home, 'fake-lab.json'),
            JSON.stringify({result: {agents: [{pane_id: 'p1', agent_status: status}]}}),
        );
    };
    save('Lab', 'working');
    const {updates} = monitor(t, home, true);
    await until(() => updates.at(-1)?.summary.agents.at(-1)?.machine?.label === 'Lab');
    save('Build', 'done');
    t.mock.timers.tick(60_000);
    await until(() => updates.at(-1)?.summary.agents.at(-1)?.machine?.label === 'Build');
    for (const {summary, changed} of updates) {
        const label = summary.sources?.at(-1)?.machine?.label;
        for (const agent of summary.agents) {
            if (agent.machine) {
                assert.equal(agent.machine.label, label);
            }
        }
        assert.deepEqual(changed, []);
    }
});

test('WSL isolates matching local and remote pane IDs and only focuses a listed agent', async t => {
    const home = directory(t);
    writeFileSync(join(home, 'fake-machines.json'), '[{"id":"lab","label":"Lab","enabled":true}]');
    writeFileSync(join(home, 'fake-lab.json'), '{"result":{"agents":[{"pane_id":"w7:pB","agent_status":"done"}]}}');
    const {bridge, updates} = monitor(t, home, true);
    await until(() => updates.at(-1)?.summary.agents.length === 4);
    const latest = updates.at(-1);
    assert.ok(latest);
    assert.deepEqual(latest.changed, []);
    assert.equal(latest.summary.agents.at(-1)?.machine?.label, 'Lab');
    await assert.rejects(bridge.focus('w7:pB', 'other'));
    await assert.rejects(bridge.focus('--help', 'lab'));
    await assert.rejects(bridge.focus('w1:p9', 'lab'));
    assert.equal(await bridge.focus('w7:pB', 'lab'), null);
    assert.match(readFileSync(join(home, 'fake-machine.log'), 'utf8'), /^lab agent focus w7:pB$/m);
    assert.equal(await bridge.focus('w7:pB', ''), null);
    assert.equal(readFileSync(join(home, 'fake-focus.log'), 'utf8'), 'w7:pB\n');
});

test(
    'WSL refreshes from the Herdr event socket before the next poll without repeating alerts',
    {timeout: 5000},
    async t => {
        const home = directory(t);
        const path = join(home, 'fake-herdr.sock');
        const server = createServer();
        t.after(() => {
            server.close();
        });
        server.listen(path);
        await once(server, 'listening');
        const connection = once(server, 'connection');
        const {updates} = monitor(t, home, false);
        const [socket] = (await connection) as [Socket];
        const [subscription] = (await once(socket, 'data')) as [Buffer];
        assert.match(subscription.toString(), /"pane_id":"wB:p1"/);
        socket.write('{"result":{"type":"subscription_started"}}\n');
        await until(() => updates.at(-1)?.live === true);
        const initial = readFileSync(new URL('fixtures/agent-list.synthetic-blocked.json', import.meta.url), 'utf8');
        writeFileSync(join(home, 'fake-agent-list.json'), initial.replace('"working"', '"done"'));
        socket.write('{"event":"pane.agent_status_changed"}\n');
        await until(() => updates.some(u => u.changed.some(a => a.paneId === 'wB:p1' && a.status === 'done')));
        const count = updates.length;
        socket.write('{"event":"pane.agent_status_changed"}\n'.repeat(3));
        await until(() => updates.length >= count + 2);
        assert.equal(updates.length, count + 2, 'one read and one catch-up for a burst of events');
        assert.deepEqual(
            updates.flatMap(u => u.changed.map(a => a.paneId)),
            ['wB:p1'],
        );
        writeFileSync(join(home, 'fake-agent-list.json'), '{"error":{"code":"server_not_running"}}');
        socket.write('{"event":"pane.exited"}\n');
        await until(() => updates.at(-1)?.summary.kind === 'offline');
        assert.equal(updates.at(-1)?.live, false, 'the previous subscription cannot outlive the server');
    },
);
