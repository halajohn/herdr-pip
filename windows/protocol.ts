import type {Agent, Summary} from '../src/herdr.ts';

export interface Options {
    session: string;
    herdrPath?: string;
    includeMachines: boolean;
    interval: number;
}

export interface Update {
    summary: Summary;
    changed: Agent[];
    live: boolean;
}

export type Reply =
    | ({type: 'update'} & Update)
    | {type: 'focused'; workspace: string | null}
    | {type: 'error'; message: string};
