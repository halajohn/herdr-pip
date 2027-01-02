import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {summarize} from '../src/herdr.ts';
import type {Reply} from './protocol.ts';

// Run the actual bundled UI in Chrome. Only the Windows and WSL boundaries are simulated.
const browser = await chromium.launch({channel: 'chrome'});
try {
    const page = await browser.newPage({viewport: {width: 900, height: 650}});
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
        const browserWindow = window;
        const invoke = (name: string, args: Record<string, unknown>) => {
            switch (name) {
                case 'monitor':
                    return {
                        name: 'primary',
                        position: {x: 0, y: 0},
                        size: {width: 900, height: 650},
                        scaleFactor: 1,
                        workArea: {position: {x: 0, y: 0}, size: {width: 900, height: 620}},
                    };
                case 'hotkey':
                    return 'Win+Shift+H';
                case 'connect':
                    document.body.dataset['gen'] = String(args['generation']);
                    document.body.dataset['executable'] = (args['options'] as {herdrPath: string}).herdrPath;
                    break;
                case 'focus_agent':
                    browserWindow.dispatchEvent(
                        new CustomEvent('bridge', {
                            detail: {generation: args['generation'], data: {type: 'focused', workspace: 'example'}},
                        }),
                    );
                    document.body.dataset['pane'] = String(args['pane']);
                    break;
                case 'chrome_titles':
                    if (document.body.hasAttribute('data-wait-for-titles')) {
                        return new Promise(resolve => {
                            window.addEventListener(
                                'titles',
                                () => {
                                    resolve(['example - code-server - Google Chrome']);
                                },
                                {once: true},
                            );
                        });
                    }
                    return ['file - example - code-server - Google Chrome'];
                case 'raise_chrome':
                    document.body.dataset['raised'] = String(args['title']);
                    return true;
                case 'notify':
                    return true;
                case 'present':
                    document.body.dataset['activate'] = String(args['activate']);
                    break;
                default:
                    throw new Error('Unknown command ' + name);
            }
            return null;
        };
        Object.assign(window, {
            __TAURI__: {
                core: {invoke: (name: string, args: Record<string, unknown>) => Promise.resolve(invoke(name, args))},
                event: {
                    listen: (name: string, callback: (e: {payload: unknown}) => void) => {
                        window.addEventListener(name, event => {
                            callback({payload: (event as CustomEvent<unknown>).detail});
                        });
                        return Promise.resolve();
                    },
                },
            },
        });
    });
    await page.goto(new URL('../build/windows/index.html', import.meta.url).href);
    const send = async (reply: Reply) => {
        await page.evaluate(
            data =>
                window.dispatchEvent(
                    new CustomEvent('bridge', {
                        detail: {generation: Number(document.body.dataset['gen']), data},
                    }),
                ),
            reply,
        );
    };
    const stdout = readFileSync(new URL('../test/fixtures/agent-list.synthetic-blocked.json', import.meta.url), 'utf8');
    const summary = summarize({exitOk: true, stdout});
    await page.waitForSelector('body[data-gen]', {state: 'attached'});
    const badge = page.locator('#badge');
    await badge.click();
    assert.equal(await page.getAttribute('body', 'data-activate'), 'true');
    await send({type: 'update', summary, changed: [], live: true});
    assert.equal(await page.getAttribute('body', 'data-activate'), 'false', 'background updates must not take focus');
    assert.equal(await badge.locator('.herdr-pip-cell').count(), 3);
    assert.equal(
        await badge
            .locator('.herdr-pip-cell')
            .first()
            .evaluate(e => getComputedStyle(e).backgroundColor),
        'rgb(255, 96, 94)',
    );
    const rows = page.locator('.agent');
    assert.equal(await rows.count(), 3);
    assert.match(await rows.first().innerText(), /Example task 1/);
    await send({type: 'update', summary, changed: [], live: false});
    assert.doesNotMatch(await page.locator('header').innerText(), /即時/);
    await send({type: 'update', summary, changed: [], live: true});
    assert.match(await page.locator('header').innerText(), /即時/);
    if (process.env['SCREENSHOT'] !== undefined) {
        const panel = await page.locator('#popup').boundingBox();
        assert.ok(panel);
        const clip = {x: 0, y: 0, width: panel.width, height: panel.y + panel.height};
        await page.screenshot({path: process.env['SCREENSHOT'], clip, omitBackground: true});
    }
    await rows.first().click();
    await page.waitForSelector('body[data-raised]', {state: 'attached'});
    assert.equal(await page.getAttribute('body', 'data-pane'), 'w7:pB');
    assert.equal(await page.getAttribute('body', 'data-raised'), 'file - example - code-server - Google Chrome');
    const toast = page.locator('.toast');
    await send({type: 'update', summary, changed: summary.agents, live: true});
    assert.match(await toast.innerText(), /Example task 1.+另有 1/);
    await badge.click();
    await page.keyboard.press('Escape');
    await send({type: 'update', summary, changed: summary.agents.slice(0, 1), live: true});
    assert.match(await toast.innerText(), /Example task 1/, 'opening the menu dismisses the whole previous batch');
    await page.evaluate(() => {
        document.body.removeAttribute('data-raised');
        document.body.removeAttribute('data-pane');
        document.body.setAttribute('data-wait-for-titles', '');
    });
    await toast.click();
    assert.equal(await page.getAttribute('body', 'data-pane'), 'w7:pB');
    await send({type: 'update', summary, changed: summary.agents.slice(1), live: true});
    assert.match(await toast.innerText(), /Example task 2/);
    const remote = summarize({exitOk: true, stdout}, {id: 'lab', label: 'Lab'});
    await send({type: 'update', summary: remote, changed: [], live: true});
    assert.equal(await toast.count(), 0, 'the same pane on another machine cannot keep a stale notice alive');
    await send({type: 'update', summary: remote, changed: remote.agents.slice(1), live: true});
    assert.match(await toast.innerText(), /Lab.+Example task 2/);
    const offline = summarize({stderr: '{"error":{"code":"server_not_running"}}'});
    await send({type: 'update', summary: offline, changed: [], live: false});
    assert.equal(await toast.count(), 0, 'a toast must not target an agent that disappeared');
    await badge.click({button: 'right'});
    await page.locator('[name=distro]').fill('Ubuntu Work');
    await page.locator('[name=herdrPath]').fill('/home/wei/.cargo/bin/herdr');
    await page.locator('button[type=submit]').click();
    await page.evaluate(() => window.dispatchEvent(new Event('titles')));
    assert.equal(await page.getAttribute('body', 'data-raised'), null, 'a previous connection must not raise Chrome');
    await page.reload();
    await page.waitForSelector('body[data-gen]', {state: 'attached'});
    assert.equal(await page.getAttribute('body', 'data-executable'), '/home/wei/.cargo/bin/herdr');
    await badge.click({button: 'right'});
    assert.equal(await page.locator('[name=distro]').inputValue(), 'Ubuntu Work');
    assert.deepEqual(errors, []);
    console.log('Chrome UI smoke passed');
} finally {
    await browser.close();
}
