import {useEffect, useState} from "react";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {FirmwareTarget, ForgetRequest, UpdateState} from "../../common/UpdateTypes";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";

/* Versions and update checks as the main process reports them (main/updates/UpdateCheck.ts) */

const channels = IPC_CONSTANTS_TO_MAIN.updates;

// The last state received, so a view that opens later starts with it
let lastState: UpdateState | undefined;

export function useUpdateState(): UpdateState | undefined {
    const [state, setState] = useState(lastState);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.updateState, (next) => {
        lastState = next;
        setState(next);
    });
    useEffect(() => processIPC.send(channels.requestState, undefined), []);
    return state;
}

export const updateActions = {
    appLater: () => processIPC.send(channels.appLater, undefined),
    checkNow: () => processIPC.send(channels.checkNow, undefined),
    dismissFibernet: (key: string) => processIPC.send(channels.dismissFibernet, key),
    dismissUD3: (key: string) => processIPC.send(channels.dismissUD3, key),
    downloadFibernet: () => processIPC.send(channels.downloadFibernet, undefined),
    downloadFirmware: (target: FirmwareTarget) => processIPC.send(channels.downloadFirmware, target),
    fibernetLater: () => processIPC.send(channels.fibernetLater, undefined),
    fibernetNoticeShown: () => processIPC.send(channels.fibernetNoticeShown, undefined),
    firmwareLater: () => processIPC.send(channels.firmwareLater, undefined),
    firmwareNoticeShown: () => processIPC.send(channels.firmwareNoticeShown, undefined),
    forget: (request: ForgetRequest) => processIPC.send(channels.forget, request),
    openAppRelease: () => processIPC.send(channels.openAppRelease, undefined),
    setEnabled: (on: boolean) => processIPC.send(channels.setEnabled, on),
    skipFibernet: () => processIPC.send(channels.skipFibernet, undefined),
    skipApp: () => processIPC.send(channels.skipApp, undefined),
    skipFirmware: () => processIPC.send(channels.skipFirmware, undefined),
};

export function formatDate(iso: string | number | undefined): string {
    if (iso === undefined || iso === '') {
        return '';
    }
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' :
        date.toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});
}
