import test from 'node:test';
import assert from 'node:assert/strict';
import {RING_RGB, badgeStyle, agentGrid, grayscale} from '../src/appearance.ts';

function linear(byte: number): number {
    const c = byte / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: [number, number, number]): number {
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

test('done stays brighter than working with at least 3:1 contrast on small squares', () => {
    const contrast = (luminance(RING_RGB.done) + 0.05) / (luminance(RING_RGB.working) + 0.05);
    assert.ok(contrast >= 3, `Done / Working contrast is ${contrast.toFixed(2)}:1`);
});

test('badgeStyle uses a flat background and preserves custom colors and opacity', () => {
    assert.equal(badgeStyle({color: [36, 31, 49], opacity: 85}), 'background-color: rgba(36, 31, 49, 0.85);');
});

test('agentGrid places one square per agent in menu order, with no filler cells', () => {
    assert.deepEqual(agentGrid(42, ['blocked', 'done', 'working', 'working', 'idle']), {
        width: 40,
        height: 28,
        cellSize: 10,
        cells: [
            {status: 'blocked', x: 3, y: 3},
            {status: 'done', x: 15, y: 3},
            {status: 'working', x: 27, y: 3},
            {status: 'working', x: 3, y: 15},
            {status: 'idle', x: 15, y: 15},
        ],
    });
    const empty = agentGrid(42, []);
    assert.deepEqual(empty.cells, []);
    assert.ok(empty.width > 0 && empty.height > 0);
});

test('agentGrid minimizes columns plus rows, preferring the most balanced shape', () => {
    for (let count = 1; count <= 100; count++) {
        const {cells, width, height, cellSize} = agentGrid(
            24,
            Array.from({length: count}, () => 'unknown'),
        );
        const columns = new Set(cells.map(c => c.x)).size;
        const rows = new Set(cells.map(c => c.y)).size;
        assert.equal(columns + rows, Math.ceil(2 * Math.sqrt(count)));
        assert.ok(columns === rows || columns === rows + 1);
        assert.equal(cells.length, count);
        assert.ok(cellSize > 0);
        for (const {x, y} of cells) {
            assert.ok(x >= 0 && y >= 0 && x + cellSize <= width && y + cellSize <= height);
        }
    }
});

test('grayscale keeps the lightness and drops the hue', () => {
    assert.deepEqual(grayscale([53, 132, 228]), [119, 119, 119]);
    assert.deepEqual(grayscale([255, 255, 255]), [255, 255, 255]);
});

test('badgeStyle: an inactive badge is grey and more transparent', () => {
    assert.equal(
        badgeStyle({color: [53, 132, 228], opacity: 95}, true),
        'background-color: rgba(119, 119, 119, 0.57);',
    );
});
