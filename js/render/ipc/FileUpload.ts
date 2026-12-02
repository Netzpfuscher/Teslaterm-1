import {webUtils} from 'electron';
import {DroppedFile, IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {processIPC} from "./IPCProvider";

export class FileUploadIPC {
    /** `dropped`: dropped onto the window, the first song is loaded right away (unless something is playing) */
    public static async uploadFiles(files: File[], dropped = false) {
        const droppedFiles = await Promise.all(files.map(async (f) => ({
            bytes: [...new Uint8Array(await f.arrayBuffer())],
            name: f.name,
            path: webUtils.getPathForFile(f),
        } as DroppedFile)));
        processIPC.send(dropped ? IPC_CONSTANTS_TO_MAIN.dropFiles : IPC_CONSTANTS_TO_MAIN.loadFile, droppedFiles);
    }
}
