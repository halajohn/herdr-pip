import {pickCodeServerWindow} from '../src/herdr.ts';
import {clampInto, menuSide, toastXY} from '../src/placement.ts';
import type {Rect} from '../src/placement.ts';

export function chromeTitle(titles: string[], workspace: string): string | null {
    return pickCodeServerWindow(titles, title => title, workspace);
}

export function panelPosition(
    badge: Rect,
    panel: Pick<Rect, 'width' | 'height'>,
    screen: Rect,
    toast: boolean,
): [number, number] {
    const {width, height} = panel;
    const {x, y} = badge;
    if (toast) {
        return toastXY([x, y], badge, width, height, screen);
    }
    const gap = 8;
    const side = menuSide([x, y], badge, panel, gap, screen);
    const center = x + (badge.width - width) / 2;
    switch (side) {
        case 'above':
            return clampInto(center, y - height - gap, width, height, screen);
        case 'below':
            return clampInto(center, y + badge.height + gap, width, height, screen);
        case 'left':
            return clampInto(x - width - gap, y, width, height, screen);
        case 'right':
            return clampInto(x + badge.width + gap, y, width, height, screen);
    }
}
