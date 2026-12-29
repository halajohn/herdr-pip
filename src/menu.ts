import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {agentText, durationText, menuOrder, showProjects, statusName, summaryText} from './herdr.ts';
import type {Agent, Summary} from './herdr.ts';

export type OnFocus = (agent: Agent) => void;

interface AgeLabel {
    label: St.Label;
    since: number;
}

function sideLabel(text: string, styleClass: string, expand = false): St.Label {
    return new St.Label({
        text,
        style_class: styleClass,
        x_expand: expand,
        x_align: expand ? Clutter.ActorAlign.END : Clutter.ActorAlign.START,
        y_align: Clutter.ActorAlign.CENTER,
    });
}

function fillAgents(section: PopupMenu.PopupMenuSection, summary: Summary, onFocus: OnFocus): AgeLabel[] {
    section.removeAll();
    section.addMenuItem(new PopupMenu.PopupMenuItem(summaryText(summary, _), {reactive: false}));
    const projects = showProjects(summary.agents);
    const ages: AgeLabel[] = [];
    for (const agent of menuOrder(summary.agents)) {
        const item = new PopupMenu.PopupMenuItem(agentText(agent, summary.sources ? _('Local') : ''));
        if (projects && agent.project) {
            item.insert_child_below(sideLabel(agent.project, 'herdr-pip-project'), item.label);
        }
        if (agent.since !== null) {
            const label = sideLabel('', 'herdr-pip-age', true);
            item.add_child(label);
            ages.push({label, since: agent.since});
        }
        const pill = sideLabel(
            agent.statusLabel || statusName(agent.status, _),
            `herdr-pip-pill herdr-pip-${agent.status}`,
            agent.since === null,
        );
        item.add_child(pill);
        item.connect('activate', () => {
            onFocus(agent);
        });
        section.addMenuItem(item);
    }
    for (const {machine, kind, count} of summary.sources ?? []) {
        if (count > 0) {
            continue;
        }
        const state =
            kind === 'agents' ? _('No agents running') : kind === 'waiting' ? _('Checking Herdr…') : _('Unavailable');
        section.addMenuItem(
            new PopupMenu.PopupMenuItem(`[${machine?.label ?? _('Local')}] ${state}`, {reactive: false}),
        );
    }
    if (summary.discoveryFailed === true) {
        section.addMenuItem(new PopupMenu.PopupMenuItem(_('Could not list saved machines'), {reactive: false}));
    }
    return ages;
}

export class AgentSection {
    readonly section = new PopupMenu.PopupMenuSection();
    private readonly _onFocus: OnFocus;
    private _open = false;
    private _pending: Summary | null = null;
    private _ages: AgeLabel[] = [];

    constructor(onFocus: OnFocus) {
        this._onFocus = onFocus;
    }

    update(summary: Summary): void {
        if (this._open) {
            this._pending = summary;
            return;
        }
        this._ages = fillAgents(this.section, summary, this._onFocus);
        this._syncAges();
    }

    setOpen(open: boolean): void {
        this._open = open;
        if (open) {
            this._syncAges();
        } else if (this._pending) {
            const summary = this._pending;
            this._pending = null;
            this.update(summary);
        }
    }

    private _syncAges(): void {
        const now = Date.now();
        for (const {label, since} of this._ages) {
            label.text = durationText(Math.max(0, now - since));
        }
    }
}
