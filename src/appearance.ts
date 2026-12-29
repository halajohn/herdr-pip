import type {Status} from './herdr.ts';
import type {RingStatus} from './ring.ts';

export const SIZE = {min: 24, max: 96} as const;
export const OPACITY = {min: 10, max: 100} as const;

export const APPEARANCE_KEYS = ['badge-size', 'badge-color', 'badge-opacity', 'badge-dot', 'badge-ring'] as const;

type Rgb = [number, number, number];

export interface Appearance {
    size: number;
    color: Rgb;
    opacity: number;
    cells: boolean;
    ring: boolean;
}

export function grayscale([r, g, b]: Rgb): Rgb {
    const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    return [y, y, y];
}

const INACTIVE_ALPHA = 0.6;

export function badgeStyle({color, opacity}: Pick<Appearance, 'color' | 'opacity'>, inactive = false): string {
    const [r, g, b] = inactive ? grayscale(color) : color;
    const alpha = Math.round(opacity * (inactive ? INACTIVE_ALPHA : 1)) / 100;
    return `background-color: rgba(${r}, ${g}, ${b}, ${alpha});`;
}

interface AgentGrid {
    width: number;
    height: number;
    cellSize: number;
    cells: {status: Status; x: number; y: number}[];
}

const PADDING = 3;
const GAP = 2;
const MIN_CELL = 6;

export function agentGrid(size: number, statuses: readonly Status[]): AgentGrid {
    // Keep an empty badge clickable. The most balanced grid minimizes columns + rows.
    const count = Math.max(1, statuses.length);
    const columns = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / columns);
    // A single agent gets the same square as a pair. Dense grids grow once cells reach their minimum.
    const available = size - 2 * PADDING + GAP;
    const cellSize = Math.max(MIN_CELL, Math.floor(available / Math.max(2, columns)) - GAP);
    const step = cellSize + GAP;
    return {
        width: 2 * PADDING + columns * step - GAP,
        height: 2 * PADDING + rows * step - GAP,
        cellSize,
        cells: statuses.map((status, index) => ({
            status,
            x: PADDING + (index % columns) * step,
            y: PADDING + Math.floor(index / columns) * step,
        })),
    };
}

export const RING_WIDTH = 2;
export const RING_GAP = 2;

// Keep the Cairo progress border in sync with the status colors in stylesheet.css.
export const RING_RGB: Record<RingStatus, Rgb> = {
    blocked: [255, 96, 94],
    done: [181, 245, 101],
    working: [60, 109, 230],
};
