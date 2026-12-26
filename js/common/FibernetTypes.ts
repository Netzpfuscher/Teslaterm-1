import {CoilID} from "./constants";

/*
 * Fibernet (the UD3's network interface): its own terminal and what it knows about the UD3 behind it.
 * Newer Fibernet firmware adds "FiberTerm=1;UD3State=<state>;" to its answer to the UD3 search. Older firmware sends
 * neither; everything here is then switched off.
 * Main process: main/connection/FibernetLink.ts. Window: render/fibernet/.
 */

/**
 * ok: the UD3 answered Fibernet and still sends. waiting: Fibernet just started and still waits for the UD3.
 * noid: the UD3 never answered Fibernet. bootloader: only the UD3's bootloader answers (no firmware runs).
 * lost: the UD3 had answered, then went silent.
 */
export type FibernetUD3State = 'ok' | 'waiting' | 'noid' | 'bootloader' | 'lost';

const UD3_STATES: FibernetUD3State[] = ['ok', 'waiting', 'noid', 'bootloader', 'lost'];

export interface FibernetInfo {
    // Fibernet takes terminal keys from the network and sends its terminal output there
    fiberTerm: boolean;
    // undefined: not reported (older Fibernet firmware) or a state this Teslaterm doesn't know
    ud3State?: FibernetUD3State;
}

/** What the UD3 search answer says about Fibernet. Fields that are missing or unknown leave everything off */
export function fibernetInfoFromFields(fields: Map<string, string>): FibernetInfo {
    const state = fields.get('UD3State') as FibernetUD3State;
    return {
        fiberTerm: fields.get('FiberTerm') === '1',
        ud3State: UD3_STATES.includes(state) ? state : undefined,
    };
}

/** One coil of the session that is connected through a Fibernet which answered the question */
export interface FibernetCoilState extends FibernetInfo {
    coil: CoilID;
    // Fibernet's address, and the name it gives in the UD3 search (the UD3's name once the UD3 told it)
    address: string;
    name?: string;
    // The connection's socket is open: keys can be sent to Fibernet's terminal
    open: boolean;
    // When this connection attempt started (ms since 1970)
    since: number;
}

export interface FibernetTerminalData {
    coil: CoilID;
    text: string;
}

/** Sent along when the firmware update window is opened for a recovery: which Fibernets it is for */
export interface FibernetRecoveryTarget {
    address: string;
    name?: string;
}

/** The UD3 behind this Fibernet can't be connected to; a firmware recovery may help */
export function needsRecovery(state: FibernetInfo | undefined): boolean {
    return state?.ud3State === 'noid' || state?.ud3State === 'bootloader';
}
