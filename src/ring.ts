import type {Agent} from './herdr.ts';

export type RingStatus = 'working' | 'done' | 'blocked';

export interface RingState {
    status: RingStatus;
    since: number;
}

export interface RingSegment {
    offset: number;
    length: number;
    alpha: number;
}

export const SHOW_MS = 3000;
const SPIN_MS = 1200;
const SPIN_LENGTH = 0.28;
const FILL_MS = 600;
const PULSE_MS = 1000;

interface RingEvent {
    paneId: string;
    machineId: string | undefined;
    status: RingStatus;
    since: number | null;
}

export class RingQueue {
    private _items: RingEvent[] = [];

    push(changed: readonly Pick<Agent, 'paneId' | 'status' | 'machine'>[]): void {
        for (const {paneId, status, machine} of changed) {
            if (status === 'idle' || status === 'unknown') {
                continue;
            }
            const machineId = machine?.id;
            this._items = this._items.filter(i => i.since !== null || i.paneId !== paneId || i.machineId !== machineId);
            this._items.push({paneId, machineId, status, since: null});
        }
    }

    clear(): void {
        this._items = [];
    }

    current(now: number, working: boolean): RingState | null {
        let head = this._items[0];
        while (head && head.since !== null && now - head.since >= SHOW_MS) {
            this._items.shift();
            head = this._items[0];
        }
        if (head) {
            head.since ??= now;
            return {status: head.status, since: head.since};
        }
        return working ? {status: 'working', since: 0} : null;
    }
}

// Offset and length are fractions of the badge perimeter, starting at the top left.
export function ringSegment(state: RingState, now: number): RingSegment | null {
    switch (state.status) {
        case 'working':
            return {offset: (now % SPIN_MS) / SPIN_MS, length: SPIN_LENGTH, alpha: 1};
        case 'done': {
            const t = Math.min(1, Math.max(0, (now - state.since) / FILL_MS));
            const eased = 1 - (1 - t) ** 3;
            return eased > 0 ? {offset: 0, length: eased, alpha: 1} : null;
        }
        case 'blocked': {
            const phase = (2 * Math.PI * ((now - state.since) % PULSE_MS)) / PULSE_MS;
            return {offset: 0, length: 1, alpha: 0.6 + 0.4 * Math.cos(phase)};
        }
    }
}
