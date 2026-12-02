import {dialog} from "electron";
import * as fs from "fs";
import {DroppedFile, IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {VMS_OPEN_SUFFIXES} from "../../common/vms/VMSFileIO";
import {mainWindow} from "../main_electron";
import {
    answerVMSSync, editSessionVMS, loadDroppedVMS, loadVMSFromCoil, retryUpload, saveSessionVMS, sendSessionState,
    sendUploadProblems, uploadSessionTo,
    uploadToCoils,
} from "../vms/SessionVMS";
import {MainIPC} from "./IPCProvider";

/** A preset file dropped on the main window: becomes the session presets and is sent to the coils */
export function loadVMS(file: DroppedFile) {
    loadDroppedVMS(file, true);
}

export function registerVMSIPC(processIPC: MainIPC) {
    const channels = IPC_CONSTANTS_TO_MAIN.vms;
    processIPC.on(channels.requestState, () => {
        sendSessionState();
        sendUploadProblems();
    });
    processIPC.on(channels.edit, editSessionVMS);
    processIPC.on(channels.apply, (programs) => {
        editSessionVMS(programs);
        uploadToCoils();
    });
    processIPC.onAsync(channels.save, ([programs, saveAs]) => saveSessionVMS(programs, saveAs));
    processIPC.on(channels.loadFile, (file) => loadDroppedVMS(file, false));
    processIPC.onAsync(channels.open, async () => {
        const result = await dialog.showOpenDialog(mainWindow, {
            filters: [{extensions: VMS_OPEN_SUFFIXES.map((s) => s.substring(s.lastIndexOf('.') + 1)),
                name: 'VMS presets (.tcf, .vms.json, legacy .mcf)'}],
            properties: ['openFile'],
            title: 'Open VMS presets',
        });
        const path = result.filePaths?.[0];
        if (!result.canceled && path) {
            const bytes = [...await fs.promises.readFile(path)];
            loadDroppedVMS({bytes, name: path.replace(/^.*[\\/]/, ''), path}, false);
        }
    });
    processIPC.onAsync(channels.syncAnswer, ([coil, send]) => answerVMSSync(coil, send));
    processIPC.onAsync(channels.loadFromCoil, loadVMSFromCoil);
    processIPC.onAsync(channels.uploadTo, ([target, programs]) => uploadSessionTo(target, programs));
    processIPC.onAsync(channels.retryUpload, retryUpload);
}
