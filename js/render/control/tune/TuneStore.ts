import {useSyncExternalStore} from "react";
import {CoilID} from "../../../common/constants";
import {getToMainIPCPerCoil} from "../../../common/IPCConstantsToMain";
import {getToRenderIPCPerCoil} from "../../../common/IPCConstantsToRenderer";
import {NO_TUNE_STATE, TuneState} from "../../../common/TuneTypes";
import {processIPC} from "../../ipc/IPCProvider";
import {UIStateStore} from "../scope/ScopeStore";

/*
 * The tuning sweep of one coil as the Tune view shows it, kept outside the view like the scope's samples: the curve
 * and the state of the view survive switching tabs and popping the view out. The sweep itself runs in the main
 * process (main/connection/TuneSweep.ts), which sends its state here.
 */
export class TuneStore implements UIStateStore {
    public sweep: TuneState = NO_TUNE_STATE;
    // State of the view (see scope/ScopeStore.ts useStoredState)
    public readonly ui = new Map<string, any>();
    private version = 0;
    private readonly listeners = new Set<() => void>();
    private readonly showListeners = new Set<() => void>();

    constructor(public readonly coil: CoilID) {
        processIPC.on(getToRenderIPCPerCoil(coil).tune, (state: TuneState) => {
            this.sweep = state;
            this.changed();
        });
        this.requestState();
    }

    public subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    public getVersion = () => this.version;

    public changed() {
        this.version++;
        this.listeners.forEach((listener) => listener());
    }

    /** Asks the main process for the sweep's state (and whether the UD3's firmware has the sweep as data) */
    public requestState() {
        processIPC.send(getToMainIPCPerCoil(this.coil).tune.requestState, undefined);
    }

    public start() {
        processIPC.send(getToMainIPCPerCoil(this.coil).tune.start, undefined);
    }

    public stop() {
        processIPC.send(getToMainIPCPerCoil(this.coil).tune.stop, undefined);
    }

    /** Something outside the coil's tab (the setup assistant) wants the Tune view shown */
    public requestShow(fromAssistant: boolean) {
        this.ui.set('fromAssistant', fromAssistant);
        this.showListeners.forEach((listener) => listener());
        this.changed();
    }

    /** The coil's tab listens: it switches to its Tune sub-tab */
    public onShowRequest(listener: () => void) {
        this.showListeners.add(listener);
        return () => {
            this.showListeners.delete(listener);
        };
    }
}

const stores = new Map<CoilID, TuneStore>();

export function getTuneStore(coil: CoilID) {
    let store = stores.get(coil);
    if (!store) {
        store = new TuneStore(coil);
        stores.set(coil, store);
    }
    return store;
}

/** The coil's tune store; the component re-renders on every new point or change */
export function useTuneStore(coil: CoilID) {
    const store = getTuneStore(coil);
    useSyncExternalStore(store.subscribe, store.getVersion);
    return store;
}
