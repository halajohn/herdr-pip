import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {createInterface} from 'node:readline';
import test from 'node:test';
import {bundleBridge} from '../windows/bundle.ts';
import type {Options, Reply} from '../windows/protocol.ts';

test(
    'the bundled WSL launcher finds Cargo Herdr without a shell profile and reports lost agents',
    {timeout: 5000},
    async t => {
        const script = bundleBridge();
        const home = mkdtempSync(join(tmpdir(), 'herdr-wsl-'));
        t.after(() => {
            rmSync(home, {recursive: true, force: true});
        });
        // wsl.exe --exec starts without the Cargo PATH exported by the interactive shell.
        mkdirSync(join(home, '.cargo/bin'), {recursive: true});
        symlinkSync(new URL('fake-herdr.sh', import.meta.url), join(home, '.cargo/bin/herdr'));
        const child = spawn('/bin/sh', ['-c', readFileSync('windows/launch.sh', 'utf8')], {
            env: {HOME: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin', XDG_RUNTIME_DIR: home},
        });
        t.after(() => {
            child.kill();
        });
        const replies = createInterface({input: child.stdout})[Symbol.asyncIterator]();
        const next = async () => {
            const line = await replies.next();
            assert.ok(line.done !== true, 'bridge disconnected');
            return JSON.parse(line.value) as Reply;
        };
        const options: Options = {session: '', herdrPath: '', includeMachines: false, interval: 60};
        child.stdin.write(script + '\n' + JSON.stringify(options) + '\n');
        const state = await next();
        assert.equal(state.type, 'update');
        assert.equal(state.summary.kind, 'agents');
        assert.equal(state.summary.agents.length, 3);
        child.stdin.write('{"pane":"gone","machine":""}\n');
        assert.equal((await next()).type, 'error');
        child.stdin.end();
        assert.equal((await replies.next()).done, true);
    },
);
