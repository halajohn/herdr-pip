import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
    agentArgs,
    agentText,
    combineSummaries,
    parseMachines,
    isHerdrClient,
    isCodeServerPtyHost,
    pickCodeServerWindow,
    parsePpid,
    agentToast,
    parseAgentList,
    parseError,
    countByStatus,
    summarize,
    summaryText,
    urgentStatus,
    WAITING,
    badgeWanted,
    parseSocketPath,
    subscribeRequest,
    parseStreamLine,
    alertSound,
    pickHerdrWindow,
    isPaneId,
    findClientOwners,
    trackSummary,
    menuOrder,
    showProjects,
    durationText,
} from '../src/herdr.ts';
import type {Agent, Status, Summary} from '../src/herdr.ts';

const fixture = (name: string): string => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');

const worker = {id: 'id1', label: 'Build Box'};

test('parseMachines keeps enabled machine IDs, ignoring labels as selectors, selection and SSH targets', () => {
    assert.deepEqual(
        parseMachines(
            JSON.stringify([
                {...worker, enabled: true, selected: false, target: 'example.test'},
                {...worker, enabled: true},
                {id: 'id2', label: 'Build Box', enabled: true},
                {id: 'id3', enabled: false, selected: true},
                {id: 'id4'},
                {id: '--help', enabled: true},
                {enabled: true},
                null,
            ]),
        ),
        [worker, {id: 'id2', label: 'Build Box'}],
    );
    assert.deepEqual(parseMachines('[]'), []);
    assert.equal(parseMachines('not JSON'), null);
    assert.equal(parseMachines('{}'), null);
});

test('agentArgs uses only the saved machine ID for remote commands, even with a local session', () => {
    assert.deepEqual(agentArgs(''), ['agent']);
    assert.deepEqual(agentArgs('dev'), ['--session=dev', 'agent']);
    assert.deepEqual(agentArgs('dev', worker), ['--machine', 'id1', 'agent']);
});

test('combineSummaries counts matching pane IDs independently and labels remote rows and toasts', () => {
    const result = {
        exitOk: true,
        stdout: '{"result":{"agents":[{"pane_id":"w1:p1","agent":"codex","agent_status":"blocked"}]}}',
    };
    const local = summarize(result);
    const remote = summarize(result, worker);
    const combined = combineSummaries(local, [{machine: worker, summary: remote}]);
    assert.deepEqual(combined.parts, [{status: 'blocked', count: 2}]);
    assert.equal(combined.attention, true);
    const [a, b] = combined.agents;
    assert.ok(a && b);
    assert.equal(agentText(a, 'Local'), '[Local] codex');
    assert.equal(agentText(b, 'Local'), '[Build Box] codex');
    assert.equal(agentToast([b], {blocked: true, done: true})?.text, '[Build Box] codex needs you');
    assert.equal(b.machine?.id, 'id1');
});

test('machines degrade independently when local, remote or discovery fails', () => {
    const online = summarize({exitOk: true, stdout: fixture('agent-list.json')});
    const offline = summarize({stderr: fixture('error-server-not-running.json')});
    assert.equal(combineSummaries(online, []).sources, undefined);
    assert.equal(combineSummaries(online, null).discoveryFailed, true);
    assert.deepEqual(combineSummaries(online, null).agents, online.agents);
    const remoteOnly = combineSummaries(offline, [{machine: worker, summary: online}]);
    assert.equal(remoteOnly.kind, 'agents');
    assert.deepEqual(remoteOnly.parts, online.parts);
    assert.equal(remoteOnly.sources?.[0]?.kind, 'offline');
    const localOnly = combineSummaries(online, [{machine: worker, summary: offline}]);
    assert.deepEqual(localOnly.agents, online.agents);
    assert.equal(localOnly.sources?.[1]?.kind, 'offline');
    assert.equal(combineSummaries(offline, [{machine: worker, summary: offline}]).kind, 'offline');
});

test('parseAgentList reads the captured list', () => {
    const agents = parseAgentList(fixture('agent-list.json'));
    assert.ok(agents);
    assert.equal(agents.length, 3);
    assert.deepEqual(agents[1], {
        agent: 'codex',
        status: 'working',
        statusLabel: '',
        title: 'Example task 2',
        paneId: 'wA:p1',
        focused: true,
        project: 'example',
        since: null,
    });
    assert.deepEqual(countByStatus(agents), {blocked: 0, done: 1, working: 2, idle: 0, unknown: 0});
});

test('parseAgentList rejects other output and maps odd statuses to unknown', () => {
    assert.equal(parseAgentList('not json'), null);
    assert.equal(parseAgentList(fixture('agent-get.json')), null);
    assert.equal(parseAgentList(fixture('error-server-not-running.json')), null);
    const [a] = parseAgentList('{"result":{"agents":[{"agent_status":"dancing"}]}}') ?? [];
    assert.ok(a);
    assert.equal(a.status, 'unknown');
    assert.equal(a.agent, '?');
});

test("parseAgentList prefers Herdr's display overrides (metadata, rename alias)", () => {
    const agents = parseAgentList(fixture('agent-list.synthetic-metadata.json'));
    assert.ok(agents);
    assert.deepEqual(
        agents.map(a => [a.agent, a.title, a.status, a.statusLabel]),
        [
            ['Claude: auth', 'Refactor auth middleware', 'done', 'review ready'],
            ['fixer', '', 'blocked', ''],
            ['?', 'zsh', 'unknown', ''],
        ],
    );
});

test('parseError', () => {
    assert.equal(parseError(fixture('error-agent-not-found.json'))?.code, 'agent_not_found');
    assert.equal(parseError('boom'), null);
    assert.equal(parseError(fixture('agent-list.json')), null);
});

test('summarize: agents, attention and order', () => {
    const s = summarize({exitOk: true, stdout: fixture('agent-list.synthetic-blocked.json')});
    assert.equal(s.kind, 'agents');
    assert.ok(s.attention);
    assert.deepEqual(s.parts, [
        {status: 'blocked', count: 1},
        {status: 'done', count: 1},
        {status: 'working', count: 1},
    ]);
    assert.equal(summaryText(s), '1 blocked · 1 done · 1 working');
});

test('urgentStatus: blocked before done, nothing without attention', () => {
    assert.equal(
        urgentStatus(summarize({exitOk: true, stdout: fixture('agent-list.synthetic-blocked.json')})),
        'blocked',
    );
    assert.equal(
        urgentStatus(summarize({exitOk: true, stdout: '{"result":{"agents":[{"agent_status":"done"}]}}'})),
        'done',
    );
    assert.equal(
        urgentStatus(summarize({exitOk: true, stdout: '{"result":{"agents":[{"agent_status":"working"}]}}'})),
        null,
    );
});

test('summarize: only working is not attention', () => {
    const s = summarize({exitOk: true, stdout: '{"result":{"agents":[{"agent_status":"working"}]}}'});
    assert.ok(!s.attention);
    assert.equal(summaryText(s), '1 working');
});

test('summarize: empty list', () => {
    const s = summarize({exitOk: true, stdout: '{"result":{"agents":[]}}'});
    assert.equal(s.kind, 'agents');
    assert.equal(summaryText(s), 'No agents running');
});

test('summarize: errors', () => {
    assert.equal(summarize({exitOk: false, stderr: fixture('error-server-not-running.json')}).kind, 'offline');
    assert.equal(
        summaryText(summarize({exitOk: false, stderr: fixture('error-server-not-running.json')})),
        'Herdr is not running',
    );
    assert.equal(summarize({missing: true}).kind, 'missing');
    const e = summarize({exitOk: false, stderr: fixture('error-agent-not-found.json')});
    assert.equal(e.kind, 'error');
    assert.match(e.message, /^agent_not_found: /);
    assert.equal(summarize({exitOk: false, stderr: 'segfault\n'}).message, 'segfault');
    assert.ok(!e.attention);
});

test('isHerdrClient: default session', () => {
    assert.ok(isHerdrClient(['herdr']));
    assert.ok(isHerdrClient(['/home/u/.local/bin/herdr']));
    assert.ok(isHerdrClient(['herdr', 'session', 'attach', 'default']));
    assert.ok(isHerdrClient(['/bin/bash', '/tmp/home/.local/bin/herdr']), 'script run via an interpreter');
    assert.ok(!isHerdrClient(['herdr', 'server']));
    assert.ok(!isHerdrClient(['herdr', 'agent', 'list']));
    assert.ok(!isHerdrClient(['herdr', '--session', 'work', 'agent', 'list']));
    assert.ok(!isHerdrClient(['herdr', 'session', 'list']));
    assert.ok(!isHerdrClient(['herdr', '--session', 'work']));
    assert.ok(!isHerdrClient(['herdr', '--remote', 'box']));
    assert.ok(!isHerdrClient(['zsh']));
    assert.ok(!isHerdrClient(['herdr-hud']));
    assert.ok(!isHerdrClient(['herdr', 'terminal', 'title', 'set', 'x']));
    assert.ok(!isHerdrClient(['herdr', 'plugin', 'list']));
    assert.ok(!isHerdrClient(['herdr', '--version']));
    assert.ok(!isHerdrClient(['herdr', '--default-config']));
});

test('isHerdrClient: named session', () => {
    assert.ok(isHerdrClient(['herdr', '--session', 'work'], 'work'));
    assert.ok(isHerdrClient(['herdr', 'session', 'attach', 'work'], 'work'));
    assert.ok(!isHerdrClient(['herdr'], 'work'));
    assert.ok(isHerdrClient(['herdr'], 'default'));
    assert.ok(isHerdrClient(['herdr', '--session=work'], 'work'));
    assert.ok(!isHerdrClient(['herdr', '--session=work', 'agent', 'list'], 'work'));
});

test('isHerdrClient: herdr must be the program, not an argument', () => {
    assert.ok(isHerdrClient(['/usr/bin/env', 'herdr']));
    assert.ok(!isHerdrClient(['vim', 'herdr']));
    assert.ok(!isHerdrClient(['less', '/home/u/.local/bin/herdr']));
    assert.ok(!isHerdrClient(['bash', '-c', 'herdr']));
});

test('isPaneId rejects empty values and anything that reads as a flag', () => {
    assert.ok(isPaneId('wA:p1'));
    assert.ok(!isPaneId(''));
    assert.ok(!isPaneId('--help'));
    assert.ok(!isPaneId('w1 p1'));
});

test('Herdr ancestry stops at the nearest native window or the shell directly below a code-server PTY host', async () => {
    const processes = new Map<number, [number, string]>([
        [30, [20, 'herdr']],
        [20, [10, 'bash']],
        [10, [5, 'terminal']],
        [40, [41, 'herdr']],
        [41, [42, 'env']],
        [42, [43, 'bash']],
        [43, [5, '/usr/lib/code-server/lib/node\0--type=ptyHost']],
        [44, [42, 'herdr\0--session=other']],
        [7, [8, 'herdr']],
        [8, [7, 'loop']],
    ]);
    const read = (pid: number, file: string) => {
        const [parent, cmd] = processes.get(pid) ?? [0, ''];
        return Promise.resolve(file === 'cmdline' ? cmd : `${pid} (proc) S ${parent} 0`);
    };
    const pids = [...processes.keys()];
    const terminals = [{client: 40, shell: 42}];
    const owners = await findClientOwners(pids, '', read, new Set([10, 5]));
    assert.deepEqual(owners, {windows: new Set([10]), terminals});
    assert.deepEqual(await findClientOwners(pids, '', read), {windows: new Set(), terminals});
});

test('parsePpid', () => {
    assert.equal(parsePpid('6039 (herdr) S 5223 6039 5223 34816'), 5223);
    assert.equal(parsePpid('42 (weird) name)) R 7 42 7'), 7);
    assert.equal(parsePpid('garbage'), 0);
});

const agent = (paneId: string, status: Status): Agent => ({
    agent: 'claude',
    title: 'T',
    paneId,
    status,
    statusLabel: status,
    focused: false,
    project: '',
    since: null,
});

test('agentToast translates the first task and the number of additional alerts', () => {
    const blocked = {...agent('p1', 'blocked'), title: 'Fix bug'};
    const done = {...agent('p2', 'done'), agent: 'codex', title: ''};
    const enabled = {blocked: true, done: true};
    assert.equal(agentToast([blocked], enabled)?.text, 'claude · Fix bug needs you');
    assert.equal(agentToast([done], enabled)?.text, 'codex is done');
    const german: Record<string, string> = {
        '%s is done': '%s ist fertig',
        'done': 'fertig',
        '(+%d more)': '(+%d weitere)',
    };
    const _ = (text: string): string => german[text] ?? text;
    assert.equal(agentToast([done, blocked], enabled, _)?.text, 'codex ist fertig (+1 weitere)');
    assert.equal(
        summaryText(summarize({exitOk: true, stdout: '{"result":{"agents":[{"agent_status":"done"}]}}'}), _),
        '1 fertig',
    );
});

test('isHerdrClient: remote, machine and one-shot flags are not clients', () => {
    assert.ok(!isHerdrClient(['herdr', 'remote-client-bridge', '--idle-timeout-v1']));
    assert.ok(!isHerdrClient(['herdr', 'remote-api-bridge']));
    assert.ok(!isHerdrClient(['herdr', '--remote=host']));
    assert.ok(!isHerdrClient(['herdr', '--machine=box', 'agent', 'focus', 'w1:p1']));
    assert.ok(!isHerdrClient(['herdr', '--machine', 'box', 'agent', 'list']));
    for (const flag of ['-V', '-h', '--help', '--skill']) {
        assert.ok(!isHerdrClient(['herdr', flag]), flag);
    }
    assert.ok(isHerdrClient(['herdr', '--session']), 'a missing session name means the default one');
});

test('summarize: error fallbacks', () => {
    const fromStdout = summarize({exitOk: false, stdout: fixture('error-server-not-running.json')});
    assert.equal(fromStdout.kind, 'offline', 'an error printed on stdout is read too');
    assert.equal(summarize({exitOk: false}).message, 'unexpected output');
    assert.equal(summarize({exitOk: false, stderr: 'x'.repeat(300)}).message.length, 200);
    assert.equal(summarize({exitOk: true, stdout: 'not json'}).kind, 'error');
});

test('summaryText for every kind and the quiet statuses', () => {
    assert.equal(summaryText(summarize({missing: true})), 'herdr command not found');
    assert.equal(summaryText(WAITING), 'Checking Herdr…');
    const quiet = '{"result":{"agents":[{"agent_status":"idle"},{"agent_status":"bogus"}]}}';
    assert.equal(summaryText(summarize({exitOk: true, stdout: quiet})), '1 idle · 1 unknown');
});

test('badgeWanted follows the overlay-badge mode', () => {
    const attention = summarize({exitOk: true, stdout: fixture('agent-list.synthetic-blocked.json')});
    const calm = summarize({exitOk: true, stdout: '{"result":{"agents":[{"agent_status":"working"}]}}'});
    assert.ok(badgeWanted('always', calm));
    assert.ok(badgeWanted('attention', attention));
    assert.ok(!badgeWanted('attention', calm));
    assert.ok(!badgeWanted('never', attention));
});

test('agentToast only counts enabled attention statuses and targets the first one', () => {
    const done = agent('p1', 'done');
    const blocked = agent('p2', 'blocked');
    const changed = [done, agent('p3', 'working'), blocked, agent('p4', 'idle'), agent('p5', 'unknown')];
    assert.deepEqual(agentToast(changed, {done: true, blocked: true}), {
        agent: done,
        text: 'claude · T is done (+1 more)',
    });
    assert.deepEqual(agentToast(changed, {done: false, blocked: true}), {agent: blocked, text: 'claude · T needs you'});
    assert.equal(agentToast(changed, {done: true, blocked: false})?.agent, done);
    assert.equal(agentToast(changed, {done: false, blocked: false}), null);
});

const windowTitle = (w: {title: string | null}) => w.title;

test('code-server terminal detection requires a code-server pty host', () => {
    const node = '/usr/lib/code-server/lib/node';
    assert.ok(isCodeServerPtyHost([node, '/usr/lib/code-server/lib/vscode/out/bootstrap-fork', '--type=ptyHost']));
    assert.ok(!isCodeServerPtyHost([node, '--type=extensionHost']));
    assert.ok(!isCodeServerPtyHost(['node', '--type=ptyHost']));
});

test('the standalone code-server installation also identifies its pty host', () => {
    assert.ok(isCodeServerPtyHost(['/home/me/.local/lib/code-server-4.151.0/lib/node', '--type=ptyHost']));
    assert.ok(!isCodeServerPtyHost(['/home/me/code-server-tools/lib/node', '--type=ptyHost']));
});

test('code-server browser windows are disambiguated by workspace, never by recency alone', () => {
    const chrome = {title: 'file.ts - app - code-server - Google Chrome'};
    const firefox = {title: 'app2 - code-server — Mozilla Firefox'};
    const page = {title: 'code-server documentation - Google Chrome'};
    assert.equal(pickCodeServerWindow([page, chrome], windowTitle, ''), chrome);
    assert.equal(pickCodeServerWindow([chrome, firefox], windowTitle, ''), null);
    assert.equal(pickCodeServerWindow([firefox, chrome], windowTitle, 'app'), chrome);
    assert.equal(pickCodeServerWindow([firefox], windowTitle, 'app'), null, 'the only visible workspace is app2');
    assert.equal(pickCodeServerWindow([chrome], windowTitle, 'file.ts'), null, 'a filename is not a workspace');
    const spaced = {title: 'index.ts - Project - Work - code-server - Google Chrome'};
    assert.equal(pickCodeServerWindow([chrome, spaced], windowTitle, 'Project - Work'), spaced);
    assert.equal(pickCodeServerWindow([chrome, chrome], windowTitle, 'app'), null);
    assert.equal(pickCodeServerWindow([page, {title: null}], windowTitle, ''), null);
});

test('pickHerdrWindow prefers a window titled herdr, else the first, untitled ones included', () => {
    const zsh = {title: 'zsh'};
    const herdr = {title: 'Herdr — work'};
    const untitled = {title: null};
    assert.equal(pickHerdrWindow([zsh, herdr], windowTitle), herdr);
    assert.equal(pickHerdrWindow([untitled, zsh], windowTitle), untitled);
    assert.equal(pickHerdrWindow([], windowTitle), null);
});

test('alertSound: blocked wins, done only in attention mode', () => {
    const blocked = agent('p1', 'blocked');
    const done = agent('p2', 'done');
    assert.equal(alertSound([done, blocked], 'blocked'), 'blocked');
    assert.equal(alertSound([done], 'blocked'), null);
    assert.equal(alertSound([done], 'attention'), 'done');
    assert.equal(alertSound([done, blocked], 'attention'), 'blocked');
    assert.equal(alertSound([blocked], 'never'), null);
    assert.equal(alertSound([], 'attention'), null);
    assert.equal(alertSound([agent('p1', 'working'), agent('p2', 'idle'), agent('p3', 'unknown')], 'attention'), null);
});

const list = (fields: string): string => `{"result":{"agents":[{${fields}}]}}`;
const stamped = (a: Agent, since: number | null): Agent => ({...a, since});
const at = (paneId: string, status: Status, since: number | null): Agent => stamped(agent(paneId, status), since);
const in_ = (project: string): Agent => ({...agent('p', 'idle'), project});

test('parseAgentList: project is the last directory of cwd', () => {
    assert.equal(parseAgentList(list('"cwd":"/home/u/code/api/"'))?.[0]?.project, 'api');
    assert.equal(parseAgentList(list('"foreground_cwd":"/srv/web"'))?.[0]?.project, 'web');
    assert.equal(parseAgentList(list('"agent":"claude"'))?.[0]?.project, '');
});

const snapshot = (agents: Agent[]): Summary => ({...WAITING, kind: 'agents', agents});

test('initial and restored connections establish a silent baseline, an empty healthy list does not', () => {
    const first = snapshot([agent('p1', 'done'), agent('p2', 'blocked')]);
    const offline = summarize({stderr: fixture('error-server-not-running.json')});
    for (const last of [WAITING, offline, summarize({missing: true}), summarize({exitOk: false})]) {
        assert.deepEqual(trackSummary(last, first, 50), {summary: first, changed: []});
    }
    const added = [at('p1', 'done', 50), at('p2', 'blocked', 50)];
    assert.deepEqual(trackSummary(snapshot([]), first, 50), {summary: snapshot(added), changed: added});
});

test('trackSummary updates metadata, preserving times and reporting only new or changed statuses', () => {
    const prev = [at('p1', 'done', 10), at('p2', 'working', null), at('gone', 'blocked', 20)];
    const renamed = {...agent('p1', 'done'), title: 'Renamed'};
    const polled = snapshot([agent('p2', 'done'), renamed, agent('p3', 'idle')]);
    const {summary, changed} = trackSummary(snapshot(prev), polled, 50);
    assert.deepEqual(summary.agents, [at('p2', 'done', 50), stamped(renamed, 10), at('p3', 'idle', 50)]);
    assert.deepEqual(changed, [at('p2', 'done', 50), at('p3', 'idle', 50)]);
    assert.deepEqual(trackSummary(summary, polled, 50).changed, [], 'no repeat in the same millisecond');
});

test('menuOrder: by status, then longest waiting, then herdr order', () => {
    const order = menuOrder([
        at('w', 'working', 1),
        at('d', 'done', 5),
        at('b2', 'blocked', 30),
        at('i', 'idle', null),
        at('b1', 'blocked', 20),
        at('b0', 'blocked', null),
        at('b3', 'blocked', 30),
    ]);
    assert.deepEqual(
        order.map(a => a.paneId),
        ['b0', 'b1', 'b2', 'b3', 'd', 'w', 'i'],
    );
});

test('showProjects: only when agents span several projects', () => {
    assert.equal(showProjects([in_('api'), in_('api')]), false);
    assert.equal(showProjects([in_('api'), in_('')]), false);
    assert.equal(showProjects([in_('api'), in_('web')]), true);
});

test('durationText', () => {
    assert.equal(durationText(30_000), '<1m');
    assert.equal(durationText(4 * 60_000 + 59_000), '4m');
    assert.equal(durationText(59 * 60_000), '59m');
    assert.equal(durationText(2 * 3_600_000 + 1), '2h');
    assert.equal(durationText(3 * 86_400_000), '3d');
});

test('parseSocketPath: reads the socket line of herdr status server', () => {
    const out = 'status: running\nversion: 0.9.5\nsocket: /home/u/.config/herdr/herdr.sock\n';
    assert.equal(parseSocketPath(out), '/home/u/.config/herdr/herdr.sock');
    assert.equal(parseSocketPath('status: not running\nsocket: /a b/herdr.sock'), '/a b/herdr.sock');
    assert.equal(parseSocketPath('status: running\n'), null);
    assert.equal(parseSocketPath('socket:   \n'), null);
});

test('subscribeRequest: pane events plus a status subscription per pane, one JSON line', () => {
    const line = subscribeRequest(['w2:p1', 'w1:p3']);
    assert.ok(line.endsWith('\n'));
    const req = JSON.parse(line) as {method: string; params: {subscriptions: {type: string; pane_id?: string}[]}};
    assert.equal(req.method, 'events.subscribe');
    assert.deepEqual(
        req.params.subscriptions.filter(s => s.type === 'pane.agent_status_changed').map(s => s.pane_id),
        ['w1:p3', 'w2:p1'],
    );
    assert.ok(req.params.subscriptions.some(s => s.type === 'pane.agent_detected'));
    const empty = JSON.parse(subscribeRequest([])) as {params: {subscriptions: unknown[]}};
    assert.equal(empty.params.subscriptions.length, 4);
});

test('parseStreamLine: ack, events, errors', () => {
    assert.deepEqual(parseStreamLine('{"id":"herdr-pip","result":{"type":"subscription_started"}}'), {kind: 'started'});
    assert.deepEqual(
        parseStreamLine('{"event":"pane.agent_status_changed","data":{"pane_id":"w1:p1","agent_status":"done"}}'),
        {kind: 'event'},
    );
    assert.deepEqual(parseStreamLine('{"id":"x","error":{"code":"invalid_request","message":"bad"}}'), {
        kind: 'error',
        message: 'invalid_request: bad',
    });
    assert.deepEqual(parseStreamLine('not json'), {kind: 'other'});
    assert.deepEqual(parseStreamLine('{"id":"x","result":{"type":"pong"}}'), {kind: 'other'});
});
