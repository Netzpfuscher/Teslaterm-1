import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {SignalStatePayload} from "../../common/SignalTypes";
import {getOptionalUD3Connection} from "../connection/connection";
import {MinConnection} from "../connection/types/MinConnection";
import {MainIPC} from "./IPCProvider";

interface ActiveMonitor {
    count: number;
    unsubscribe: () => void;
}

const activeMonitors = new Map<CoilID, ActiveMonitor>();

function sendError(coil: CoilID, error: string) {
    const payload: SignalStatePayload = {coil, metadata: [], values: [], error};
    processIPC.send(IPC_CONSTANTS_TO_RENDERER.signals.state, payload);
}

let processIPC: MainIPC;

export function registerSignalIPC(ipc: MainIPC) {
    processIPC = ipc;
    ipc.onAsync(IPC_CONSTANTS_TO_MAIN.signals.start, startSignalMonitor);
    ipc.onAsync(IPC_CONSTANTS_TO_MAIN.signals.stop, stopSignalMonitor);
}

async function startSignalMonitor(coil: CoilID) {
    const existing = activeMonitors.get(coil);
    if (existing) {
        existing.count++;
        return;
    }
    const connection = getOptionalUD3Connection(coil);
    if (!(connection instanceof MinConnection)) {
        sendError(coil, 'The coil is not connected with MIN');
        return;
    }
    const unsubscribe = connection.onSignalState((state) => {
        processIPC.send(IPC_CONSTANTS_TO_RENDERER.signals.state, state);
    });
    activeMonitors.set(coil, {count: 1, unsubscribe});
    try {
        await connection.querySignals();
        await connection.setSignalStreaming(true);
        processIPC.send(IPC_CONSTANTS_TO_RENDERER.signals.state, connection.getSignalSnapshot());
    } catch (e) {
        sendError(coil, String(e));
    }
}

async function stopSignalMonitor(coil: CoilID) {
    const existing = activeMonitors.get(coil);
    if (!existing) {
        return;
    }
    existing.count--;
    if (existing.count > 0) {
        return;
    }
    activeMonitors.delete(coil);
    existing.unsubscribe();
    const connection = getOptionalUD3Connection(coil);
    if (connection instanceof MinConnection) {
        await connection.setSignalStreaming(false).catch(() => {});
    }
}
