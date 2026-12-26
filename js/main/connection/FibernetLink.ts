import * as dgram from "dgram";
import {CoilID} from "../../common/constants";
import {FibernetCoilState, FibernetInfo, FibernetUD3State} from "../../common/FibernetTypes";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {CoilVersion, fibernetVersionFromFields, reportsFibernetVersion} from "../../common/UpdateTypes";
import {ipcs, MainIPC, processIPC} from "../ipc/IPCProvider";
import {DISCOVERY_REQUEST, discoveryPort, isDiscoveryPortOverridden, parseFindReply} from "./types/Suggestions";
import {createBroadcastSocket} from "./udp_helper";

/*
 * Fibernet (the UD3's network interface) of a coil that is connected over the network, see common/FibernetTypes.ts:
 * - While the connection is open, Fibernet is asked every POLL_MS what it knows about its UD3 (the same question as
 *   the UD3 search, sent only to its address). Older Fibernet firmware answers without the new fields: then nothing
 *   is shown and nothing changes.
 * - Fibernet's own terminal: keys go out and text comes back as plain MIN frames (UD3MinIDs.DEBUG) on the
 *   connection's socket (UDPMinConnection). They are not part of the MIN transport to the UD3, so the terminal works
 *   while the UD3 doesn't answer at all.
 * Development: TT_FIBERNET_FIND_PORT (see Suggestions.ts) sends the question to another port, for a fake Fibernet on
 * this computer.
 */

const POLL_MS = 2000;
// How long connecting waits for Fibernet's first answer; devices that don't answer the question at all (no Fibernet)
// connect this much later
const FIRST_ANSWER_MS = 400;
// After this many unanswered questions the reported UD3 state counts as unknown
const MAX_MISSED = 3;
// Text kept for a Fibernet tab that opens later
const BACKLOG_CHARS = 16_000;
// MIN payloads are at most 255 bytes
const MAX_KEYS_PER_FRAME = 200;
// VT100 "reset to initial state" (ESC c): Fibernet's terminal answers with its start screen
const TERMINAL_RESET = Buffer.from('\x1bc', 'latin1');

interface Link {
    coil: CoilID;
    address: string;
    name?: string;
    since: number;
    // Open connection: sends keys to Fibernet's terminal
    sendKeys?: (keys: Buffer) => void;
    // Open connection: told when Fibernet reports another UD3 state
    onUD3State?: UD3StateListener;
    socket?: dgram.Socket;
    timer?: NodeJS.Timeout;
    // What Fibernet answered last; undefined: no answer yet, or one without the new fields
    info?: FibernetInfo;
    // What Fibernet says about its own firmware (main/updates/UpdateCheck.ts); undefined until it answered
    version?: FibernetOwnVersion;
    missed: number;
    backlog: string;
    firstAnswer: Promise<void>;
    gotAnswer: () => void;
}

export interface FibernetOwnVersion {
    coil: CoilID;
    address: string;
    serial?: string;
    mac?: string;
    version: CoilVersion;
    // It sent at least one of the version fields (older firmware sends none)
    reportsVersion: boolean;
    // When it first answered on this connection
    since: number;
    // Development: a made-up Fibernet on this computer
    fake: boolean;
}

type UD3StateListener = (state: FibernetUD3State | undefined, before: FibernetUD3State | undefined) => void;

const links = new Map<CoilID, Link>();

function coilStates(): FibernetCoilState[] {
    const result: FibernetCoilState[] = [];
    for (const link of links.values()) {
        if (link.info && (link.info.fiberTerm || link.info.ud3State)) {
            result.push({
                ...link.info, address: link.address, coil: link.coil, name: link.name, open: !!link.sendKeys,
                since: link.since,
            });
        }
    }
    return result;
}

function sendStates() {
    processIPC?.send(IPC_CONSTANTS_TO_RENDERER.fibernetState, coilStates());
}

function setInfo(link: Link, info: FibernetInfo | undefined) {
    const old = link.info;
    link.info = info;
    if (old?.fiberTerm === info?.fiberTerm && old?.ud3State === info?.ud3State) {
        return;
    }
    if (old?.ud3State !== info?.ud3State) {
        link.onUD3State?.(info?.ud3State, old?.ud3State);
    }
    // One line in the alarm log each way; the notice on the screen is the window's (render/fibernet)
    if (info?.ud3State === 'lost' && old?.ud3State !== 'lost') {
        ipcs.coilMisc(link.coil)?.openToast(
            'Fibernet',
            'The UD3 behind this Fibernet stopped answering it. Fibernet itself still answers.',
            ToastSeverity.info,
            'fibernet-ud3-lost',
        );
    } else if (info?.ud3State === 'ok' && old?.ud3State && old.ud3State !== 'ok') {
        ipcs.coilMisc(link.coil)?.openToast(
            'Fibernet', 'The UD3 behind this Fibernet answers it again.', ToastSeverity.info, 'fibernet-ud3-back',
        );
    }
    sendStates();
}

function ask(link: Link) {
    if (!link.socket) {
        return;
    }
    if (++link.missed > MAX_MISSED && link.info?.ud3State) {
        // Fibernet itself went silent: what it said about the UD3 is out of date
        setInfo(link, {fiberTerm: link.info.fiberTerm});
    }
    link.socket.send(DISCOVERY_REQUEST, discoveryPort(), link.address, (err) => {
        if (err) {
            console.debug(`Fibernet question to ${link.address}:`, err.message);
        }
    });
}

function closeSocket(link: Link) {
    if (link.timer) {
        clearInterval(link.timer);
        link.timer = undefined;
    }
    if (link.socket) {
        try {
            link.socket.close();
        } catch {
            // Already closed after an error
        }
        link.socket = undefined;
    }
}

/**
 * A network connection to this coil was opened. sendKeys sends bytes to Fibernet's terminal through that connection.
 * localAddress: the network card used for the connection, if known. onUD3State: called when Fibernet reports another
 * UD3 state than before.
 */
export function startFibernetLink(
    coil: CoilID, address: string, localAddress: string | undefined, sendKeys: (keys: Buffer) => void,
    onUD3State?: UD3StateListener,
) {
    const old = links.get(coil);
    if (old) {
        closeSocket(old);
    }
    let gotAnswer: () => void;
    const firstAnswer = new Promise<void>((resolve) => gotAnswer = resolve);
    const sameDevice = old?.address === address;
    const link: Link = {
        address,
        // A reconnect to the same Fibernet keeps what its terminal printed and what it said last
        backlog: sameDevice ? old.backlog : '',
        coil,
        firstAnswer,
        gotAnswer,
        info: sameDevice ? old.info : undefined,
        missed: 0,
        name: sameDevice ? old.name : undefined,
        onUD3State,
        sendKeys,
        since: Date.now(),
        version: sameDevice ? old.version : undefined,
    };
    links.set(coil, link);
    setTimeout(gotAnswer, FIRST_ANSWER_MS);
    createBroadcastSocket(localAddress).then((socket) => {
        if (links.get(coil) !== link || !link.sendKeys) {
            socket.close();
            return;
        }
        link.socket = socket;
        socket.on('message', (msg, rinfo) => {
            const reply = rinfo.address === address ? parseFindReply(msg) : undefined;
            if (reply) {
                link.missed = 0;
                link.name = reply.name;
                const clean = (value: string | undefined) => value?.trim().slice(0, 40) || undefined;
                link.version = {
                    address,
                    coil,
                    fake: isDiscoveryPortOverridden() || address.startsWith('127.'),
                    mac: clean(reply.fields.get('HWADDR'))?.toLowerCase(),
                    reportsVersion: reportsFibernetVersion(reply.fields),
                    serial: clean(reply.fields.get('SN')),
                    since: link.version?.since ?? Date.now(),
                    version: fibernetVersionFromFields(reply.fields),
                };
                setInfo(link, reply.fibernet);
                link.gotAnswer();
            }
        });
        ask(link);
        link.timer = setInterval(() => ask(link), POLL_MS);
    }).catch((err) => console.debug(`Fibernet question to ${address}: no socket:`, err));
    sendStates();
}

/** The connection was closed. What Fibernet said last stays until the coil connects again or is removed */
export function stopFibernetLink(coil: CoilID) {
    const link = links.get(coil);
    if (link) {
        closeSocket(link);
        link.sendKeys = undefined;
        link.onUD3State = undefined;
        link.gotAnswer();
        sendStates();
    }
}

/** A new connection for this coil is being made (of any type): nothing of an earlier one is left */
export function clearFibernetLink(coil: CoilID) {
    const link = links.get(coil);
    if (link) {
        closeSocket(link);
        links.delete(coil);
        sendStates();
    }
}

export function clearFibernetLinks() {
    for (const coil of [...links.keys()]) {
        clearFibernetLink(coil);
    }
}

/** What Fibernet said last; undefined if it didn't answer or has older firmware */
export function getFibernetInfo(coil: CoilID): FibernetInfo | undefined {
    return links.get(coil)?.info;
}

/** What the Fibernets of the session's coils say about their own firmware (those that answered) */
export function getFibernetVersions(): FibernetOwnVersion[] {
    return [...links.values()].map((link) => link.version).filter((version) => version !== undefined);
}

/** Fibernet's first answer on this connection, or undefined if none came within FIRST_ANSWER_MS */
export async function firstFibernetInfo(coil: CoilID): Promise<FibernetInfo | undefined> {
    await links.get(coil)?.firstAnswer;
    return getFibernetInfo(coil);
}

/** Text from Fibernet's terminal (payload of a plain DEBUG frame) */
export function fibernetTerminalOutput(coil: CoilID, data: number[]) {
    const link = links.get(coil);
    if (!link || data.length === 0) {
        return;
    }
    // One byte per character: a character split over two frames would be lost as UTF-8
    const text = Buffer.from(data).toString('latin1');
    link.backlog = (link.backlog + text).slice(-BACKLOG_CHARS);
    processIPC?.send(IPC_CONSTANTS_TO_RENDERER.fibernetTerminal, {coil, text});
}

export function registerFibernetIPC(ipc: MainIPC) {
    ipc.on(IPC_CONSTANTS_TO_MAIN.fibernet.requestState, sendStates);
    ipc.on(IPC_CONSTANTS_TO_MAIN.fibernet.keys, ({coil, text}) => {
        const link = links.get(coil);
        if (!link?.sendKeys || !link.info?.fiberTerm) {
            return;
        }
        // Never an empty frame: Fibernet's firmware is not known to cope with a terminal frame without keys
        const bytes = Buffer.from(text);
        for (let start = 0; start < bytes.length; start += MAX_KEYS_PER_FRAME) {
            link.sendKeys(bytes.subarray(start, start + MAX_KEYS_PER_FRAME));
        }
    });
    ipc.on(IPC_CONSTANTS_TO_MAIN.fibernet.requestBacklog, (coil) => {
        const link = links.get(coil);
        if (link?.backlog) {
            ipc.send(IPC_CONSTANTS_TO_RENDERER.fibernetTerminal, {coil, text: link.backlog});
        } else if (link?.sendKeys && link.info?.fiberTerm) {
            // Nothing printed yet: ask the terminal for its start screen (banner and prompt), which also shows that
            // Fibernet is there and listening. TTerm prints it on the VT100 reset sequence
            link.sendKeys(TERMINAL_RESET);
        }
    });
}
