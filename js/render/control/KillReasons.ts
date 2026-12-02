import {useEffect, useRef, useSyncExternalStore} from "react";
import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {SignalStatePayload} from "../../common/SignalTypes";
import {processIPC} from "../ipc/IPCProvider";
import {AlarmLevel} from "./ScreenModel";
import {activeFaults} from "./SignalPanel";

/*
 * Why a coil's kill bit is set: while it is, the UD3's hardware signals are watched (newer firmware, the same stream
 * as the Signals tab) and the fault bits that are set are kept here, for the coil's hover texts, the "Reset kill" hover
 * and the alarm list. Older firmware has no signal monitor: then there is simply no reason to show.
 */

const reasons = new Map<CoilID, string[]>();
let version = 0;
const listeners = new Set<() => any>();

function setReasons(coil: CoilID, faults: string[]) {
    const old = reasons.get(coil) ?? [];
    if (old.join('\n') === faults.join('\n')) {
        return;
    }
    if (faults.length > 0) {
        reasons.set(coil, faults);
    } else {
        reasons.delete(coil);
    }
    ++version;
    listeners.forEach((l) => l());
}

let listening = false;

function subscribe(listener: () => any) {
    // Not at module load: the IPC is set up later
    if (!listening) {
        listening = true;
        processIPC.on(IPC_CONSTANTS_TO_RENDERER.signals.state, (state: SignalStatePayload) => {
            if (state.metadata.length > 0) {
                setReasons(state.coil, activeFaults(state));
            }
        });
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** The fault bits set on a coil (names), while its kill bit is set; empty if unknown */
export function killReasons(coil: CoilID): string[] {
    return reasons.get(coil) ?? [];
}

/**
 * Watches the signals of every coil whose kill bit is set (re-renders when the reasons change) and logs new reasons to
 * the alarm list.
 */
export function useKillReasonWatch(killedCoils: CoilID[], log: (level: AlarmLevel, message: string, coil?: CoilID) => any) {
    useSyncExternalStore(subscribe, () => version);
    const key = [...killedCoils].sort((a, b) => a - b).join(',');
    useEffect(() => {
        const coils = key === '' ? [] : key.split(',').map(Number);
        coils.forEach((coil) => processIPC.send(IPC_CONSTANTS_TO_MAIN.signals.start, coil));
        return () => coils.forEach((coil) => {
            processIPC.send(IPC_CONSTANTS_TO_MAIN.signals.stop, coil);
            setReasons(coil, []);
        });
    }, [key]);
    // New reasons go to the alarm list once
    const logged = useRef(new Map<CoilID, string>());
    for (const coil of killedCoils) {
        const text = killReasons(coil).join(', ');
        if (text !== '' && logged.current.get(coil) !== text) {
            logged.current.set(coil, text);
            // Logging changes state: not during this render
            window.setTimeout(() => log('err', 'Kill bit set because of: ' + text, coil));
        }
    }
    for (const coil of [...logged.current.keys()]) {
        if (!killedCoils.includes(coil)) {
            logged.current.delete(coil);
        }
    }
}
