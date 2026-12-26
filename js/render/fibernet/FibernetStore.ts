import {useEffect, useState} from "react";
import {CoilID} from "../../common/constants";
import {FibernetCoilState} from "../../common/FibernetTypes";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";

/*
 * What the Fibernets of the session's network coils report (main/connection/FibernetLink.ts): whether they have their
 * own terminal, and what they know about the UD3 behind them. Coils without such a Fibernet are not in the list.
 */

// The last list received, so a view that opens later starts with it
let lastStates: FibernetCoilState[] = [];

export function useFibernetStates(): FibernetCoilState[] {
    const [states, setStates] = useState(lastStates);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.fibernetState, (next) => {
        lastStates = next;
        setStates(next);
    });
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.fibernet.requestState, undefined), []);
    return states;
}

export function useFibernetState(coil: CoilID): FibernetCoilState | undefined {
    return useFibernetStates().find((state) => state.coil === coil);
}

// "Open Fibernet terminal" of the popup and the notice: the coil's tab switches to its Fibernet sub-tab
const tabListeners = new Map<CoilID, Set<() => void>>();

export function showFibernetTab(coil: CoilID) {
    tabListeners.get(coil)?.forEach((listener) => listener());
}

export function onFibernetTabRequest(coil: CoilID, listener: () => void) {
    if (!tabListeners.has(coil)) {
        tabListeners.set(coil, new Set());
    }
    tabListeners.get(coil).add(listener);
    return () => {
        tabListeners.get(coil)?.delete(listener);
    };
}
