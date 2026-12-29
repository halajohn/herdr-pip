import test from 'node:test';
import assert from 'node:assert/strict';
import {RingQueue, SHOW_MS, ringSegment} from '../src/ring.ts';

test('RingQueue ignores idle and unknown changes', () => {
    const queue = new RingQueue();
    queue.push([
        {paneId: 'p1', status: 'idle'},
        {paneId: 'p2', status: 'unknown'},
        {paneId: 'p3', status: 'working'},
    ]);
    assert.deepEqual(queue.current(0, false), {status: 'working', since: 0});
    assert.equal(queue.current(SHOW_MS, false), null);
});

test('RingQueue shows one event at a time, then falls back to spinning while working', () => {
    const q = new RingQueue();
    assert.equal(q.current(0, false), null);
    assert.deepEqual(q.current(0, true), {status: 'working', since: 0});

    q.push([
        {paneId: 'p1', status: 'done'},
        {paneId: 'p2', status: 'blocked'},
    ]);
    assert.deepEqual(q.current(1000, true), {status: 'done', since: 1000});
    assert.equal(q.current(1000 + SHOW_MS - 1, true)?.status, 'done');
    assert.deepEqual(q.current(1000 + SHOW_MS, true), {status: 'blocked', since: 1000 + SHOW_MS});
    assert.deepEqual(q.current(1000 + 2 * SHOW_MS, true), {status: 'working', since: 0});
    assert.equal(q.current(1000 + 2 * SHOW_MS, false), null);
});

test('RingQueue keeps only the latest pending event per agent', () => {
    const q = new RingQueue();
    q.push([{paneId: 'p1', status: 'working'}]);
    assert.equal(q.current(0, true)?.status, 'working');
    q.push([
        {paneId: 'p2', status: 'working'},
        {paneId: 'p2', status: 'done'},
    ]);
    assert.equal(q.current(SHOW_MS, true)?.status, 'done');
    assert.equal(q.current(2 * SHOW_MS, false), null);
});

test('RingQueue keeps separate events for the same pane ID on different machines', () => {
    const queue = new RingQueue();
    queue.push([{paneId: 'p1', status: 'done'}]);
    queue.push([{paneId: 'p1', status: 'blocked', machine: {id: 'box', label: 'Box'}}]);
    assert.equal(queue.current(0, false)?.status, 'done');
    assert.equal(queue.current(SHOW_MS, false)?.status, 'blocked');
});

test('ringSegment spins for working, fills for done and pulses for blocked', () => {
    const s0 = ringSegment({status: 'working', since: 0}, 0);
    const s1 = ringSegment({status: 'working', since: 0}, 300);
    assert.ok(s0 && s1 && s1.offset > s0.offset && s1.length === s0.length);

    assert.equal(ringSegment({status: 'done', since: 100}, 100), null);
    const full = ringSegment({status: 'done', since: 0}, 5000);
    assert.deepEqual(full, {offset: 0, length: 1, alpha: 1});

    const p0 = ringSegment({status: 'blocked', since: 0}, 0);
    const p1 = ringSegment({status: 'blocked', since: 0}, 500);
    assert.ok(p0 && p1 && p0.alpha === 1 && p1.alpha < 0.3);
});

test('RingQueue.clear drops queued events', () => {
    const queue = new RingQueue();
    queue.push([{paneId: 'p1', status: 'done'}]);
    queue.clear();
    assert.equal(queue.current(0, false), null);
});
