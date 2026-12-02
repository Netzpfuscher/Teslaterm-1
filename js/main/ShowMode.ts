import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";
import {ToastSeverity} from "../common/IPCConstantsToRenderer";
import {ipcs, MainIPC} from "./ipc/IPCProvider";

/*
 * Show mode (switched on in the top bar): changes that could go wrong during a show are refused (firmware and VMS files,
 * edits of MIDI files, save questions popping up, closing the window). Volume, duty, the mix, the player and TR keep
 * working. The window disables the matching controls itself; this is the main process's part.
 */

let showMode = false;

export function isShowMode() {
    return showMode;
}

/** For refused actions: true (and a note in the alarm list) if show mode is on */
export function refusedInShowMode(what: string) {
    if (showMode) {
        ipcs.misc.openGenericToast('Show mode', `${what} is locked in show mode`, ToastSeverity.info, 'show-mode');
    }
    return showMode;
}

export function registerShowModeIPC(ipc: MainIPC) {
    ipc.on(IPC_CONSTANTS_TO_MAIN.setShowMode, (on: boolean) => showMode = on);
}
