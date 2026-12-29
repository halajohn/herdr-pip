import test from 'node:test';
import assert from 'node:assert/strict';
import {clampInto, inset, menuSide, monitorAt, positionToXY, toastXY, xyToPosition} from '../src/placement.ts';

const area = {x: 0, y: 32, width: 1920, height: 1048};
const badge = {width: 52, height: 32};

test('the default avoids the top bar but dragged positions can reach every edge', () => {
    const monitor = {x: 0, y: 0, width: 1920, height: 1080};
    assert.deepEqual(positionToXY([-1, -1], badge, inset(monitor, 4), area), [1920 - 12 - 52, 32 + 12]);
    assert.deepEqual(positionToXY([0, 0], badge, monitor, area), [0, 0]);
    assert.deepEqual(positionToXY([1, 1], badge, monitor, area), [1868, 1048]);
});

test('a drop over a bottom panel stays there after saving and keeps the ring on screen', () => {
    const monitor = {x: 1920, y: 120, width: 1920, height: 1080};
    const work = {...monitor, height: 1048};
    const bounds = inset(monitor, 4);
    const drop = clampInto(2500, 1199, badge.width, badge.height, bounds);
    const saved = xyToPosition(drop, badge, bounds);
    assert.deepEqual(drop, [2500, 1164]);
    assert.equal(saved[1], 1);
    assert.deepEqual(positionToXY(saved, badge, bounds, work), drop);
    assert.deepEqual(toastXY(drop, badge, 300, 40, monitor), [2560, 1160]);
});

test('the popup may use the panel strip but stays next to the badge at the monitor edge', () => {
    const monitor = {x: -1920, y: 120, width: 1920, height: 1080};
    const menu = {width: 300, height: 160};
    assert.equal(menuSide([-500, 1000], badge, menu, 8, monitor), 'below');
    assert.equal(menuSide([-500, 1001], badge, menu, 8, monitor), 'left');
    assert.equal(menuSide([-1700, 1164], badge, menu, 8, monitor), 'right');
    assert.equal(menuSide([-1000, 1164], badge, {...menu, width: 1000}, 8, monitor), 'above');
    assert.deepEqual(toastXY([-1700, 124], badge, 300, 60, monitor), [-1640, 120]);
});

test('xyToPosition is the inverse of positionToXY, clamped to 0..1', () => {
    for (const pos of [
        [0, 0],
        [0.25, 0.5],
        [1, 1],
    ] as const) {
        const [fx, fy] = xyToPosition(positionToXY([pos[0], pos[1]], badge, area), badge, area);
        assert.ok(Math.abs(fx - pos[0]) < 0.001 && Math.abs(fy - pos[1]) < 0.001, pos.join(','));
    }
    assert.deepEqual(xyToPosition([-50, 5000], badge, area), [0, 1]);
});

test('clampInto keeps the box inside the area', () => {
    assert.deepEqual(clampInto(-10, 0, 100, 50, area), [0, 32]);
    assert.deepEqual(clampInto(1900, 1070, 100, 50, area), [1820, 1030]);
});

test('toastXY puts the toast on the side with more room', () => {
    assert.deepEqual(toastXY([100, 100], badge, 300, 40, area), [160, 96]);
    assert.deepEqual(toastXY([1800, 100], badge, 300, 40, area), [1492, 96]);
});

test('monitorAt finds the monitor under a point, -1 in a gap', () => {
    const monitors = [
        {x: 0, y: 0, width: 1920, height: 1080},
        {x: 1920, y: 0, width: 2560, height: 1440},
    ];
    assert.equal(monitorAt(100, 100, monitors), 0);
    assert.equal(monitorAt(1920, 1200, monitors), 1);
    assert.equal(monitorAt(100, 1200, monitors), -1);
});

test('positions survive odd input: fractions above 1, areas too small for the badge', () => {
    assert.deepEqual(positionToXY([5, 5], badge, area), positionToXY([1, 1], badge, area));
    const tiny = {x: 0, y: 0, width: 40, height: 30};
    assert.deepEqual(xyToPosition([12, 12], badge, tiny), [0, 0], 'no NaN when there is no free room');
});
