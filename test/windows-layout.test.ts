import assert from 'node:assert/strict';
import test from 'node:test';
import {panelPosition} from '../windows/layout.ts';

test('popup stays on a negative-origin monitor and opens beside a bottom-edge badge', () => {
    const screen = {x: -1920, y: 0, width: 1920, height: 1080};
    const badge = {x: -50, y: 1035, width: 42, height: 42};
    const popup = {width: 320, height: 200};
    assert.deepEqual(panelPosition(badge, popup, screen, false), [-378, 880]);
    assert.deepEqual(panelPosition({...badge, y: 10}, popup, screen, false), [-320, 60]);
    assert.deepEqual(panelPosition({...badge, y: 10}, popup, screen, true), [-378, 0]);
});
