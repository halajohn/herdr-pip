const DEFAULT_MARGIN = 12;
const TOAST_GAP = 8;

interface Size {
    width: number;
    height: number;
}

export interface Rect extends Size {
    x: number;
    y: number;
}

export type Position = [number, number];

export function clampInto(x: number, y: number, width: number, height: number, area: Rect): [number, number] {
    return [
        Math.round(Math.max(area.x, Math.min(x, area.x + area.width - width))),
        Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height))),
    ];
}

export function inset({x, y, width, height}: Rect, margin: number): Rect {
    return {x: x + margin, y: y + margin, width: width - 2 * margin, height: height - 2 * margin};
}

export function positionToXY(
    [fx, fy]: Position,
    {width, height}: Size,
    area: Rect,
    workArea: Rect = area,
): [number, number] {
    // Only the default corner avoids panels. Dragged positions span the monitor.
    const x = fx < 0 ? workArea.x + workArea.width - width - DEFAULT_MARGIN : area.x + fx * (area.width - width);
    const y = fy < 0 ? workArea.y + DEFAULT_MARGIN : area.y + fy * (area.height - height);
    return clampInto(x, y, width, height, area);
}

function fraction(offset: number, room: number): number {
    return room > 0 ? Math.max(0, Math.min(1, offset / room)) : 0;
}

export function xyToPosition([x, y]: [number, number], size: Size, area: Rect): Position {
    return [fraction(x - area.x, area.width - size.width), fraction(y - area.y, area.height - size.height)];
}

export function menuSide(
    [x, y]: [number, number],
    badge: Size,
    menu: Size,
    gap: number,
    monitor: Rect,
): 'below' | 'above' | 'left' | 'right' {
    const below = monitor.y + monitor.height - y - badge.height;
    if (below >= menu.height + gap) {
        return 'below';
    }
    // At the bottom edge, open alongside the badge so it stays accessible.
    const left = x - monitor.x;
    const right = monitor.x + monitor.width - x - badge.width;
    if (Math.max(left, right) >= menu.width + gap) {
        return right >= left ? 'right' : 'left';
    }
    return y - monitor.y >= below ? 'above' : 'below';
}

export function toastXY(
    [bx, by]: [number, number],
    badge: Size,
    width: number,
    height: number,
    monitor: Rect,
): [number, number] {
    const onRight = bx + badge.width / 2 < monitor.x + monitor.width / 2;
    const x = onRight ? bx + badge.width + TOAST_GAP : bx - width - TOAST_GAP;
    return clampInto(x, by + (badge.height - height) / 2, width, height, monitor);
}

export function monitorAt(x: number, y: number, monitors: readonly Rect[]): number {
    return monitors.findIndex(m => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
}
