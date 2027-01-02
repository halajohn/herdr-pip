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
                    return ['file - example - code-server - Google Chrome'];
                case 'raise_chrome':
                    document.body.dataset['raised'] = String(args['title']);
                    return true;
                case 'notify':
                    return true;
                case 'present':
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
    await send({type: 'update', summary, changed: [], live: true});
    const badge = page.locator('#badge');
    assert.equal(await badge.locator('.herdr-pip-cell').count(), 3);
    assert.equal(
        await badge
            .locator('.herdr-pip-cell')
            .first()
            .evaluate(e => getComputedStyle(e).backgroundColor),
        'rgb(255, 96, 94)',
    );
    await badge.click();
    const rows = page.locator('.agent');
    assert.equal(await rows.count(), 3);
    assert.match(await rows.first().innerText(), /Example task 1/);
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
    await send({type: 'update', summary, changed: summary.agents.slice(0, 1), live: true});
    await page.locator('.toast').click();
    await badge.click({button: 'right'});
    await page.locator('[name=distro]').fill('Ubuntu Work');
    await page.locator('[name=herdrPath]').fill('/home/wei/.cargo/bin/herdr');
    await page.locator('button[type=submit]').click();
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
