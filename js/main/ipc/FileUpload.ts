import JSZip from "jszip";
import {loadZipSafely} from "../SafeZip";
import {DroppedFile, IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {isVMSFileName} from "../../common/vms/VMSFileIO";
import {getMixer} from "../connection/connection";
import {isMediaFile} from "../media/media_player";
import * as media_player from "../media/media_player";
import {readShowBundle} from "../media/mixer/ShowBundle";
import {refusedInShowMode} from "../ShowMode";
import {loadVMS} from "./block";
import {ipcs, MainIPC} from "./IPCProvider";

export class FileUploadIPC {
    private static async loadSingleFile(file: DroppedFile) {
        const extension = file.name.substring(file.name.lastIndexOf(".") + 1);
        if (extension === "zip") {
            const loadedZip: JSZip = await loadZipSafely(file.bytes);
            const fileNames = Object.keys(loadedZip.files);
            const scriptName = FileUploadIPC.findScriptName(fileNames);
            if (scriptName !== undefined && !refusedInShowMode('Loading a script')) {
                await ipcs.scripting.loadScript(loadedZip, scriptName);
            }
            // A show bundle (playlist + songs + settings) or any zip with MIDI/SID files
            const show = await readShowBundle(loadedZip);
            if (show && getMixer()) {
                await getMixer().loadShow(show);
            } else if (scriptName === undefined) {
                ipcs.misc.openGenericToast('Open', `${file.name} contains no songs and no script`, ToastSeverity.warning);
            }
        } else if (extension === 'cyacd' || extension === 'hex') {
            // Updates only go through the firmware update window: it sets the kill bit and waits for the bus to
            // discharge on every coil first
            ipcs.misc.openGenericToast(
                'Firmware update',
                'Disconnect, then use "Firmware update…" at the top of the connect screen. It makes the coils safe ' +
                'before anything is written.',
                ToastSeverity.info,
            );
        } else if (isVMSFileName(file.name)) {
            if (!refusedInShowMode('Loading VMS presets')) {
                loadVMS(file);
            }
        } else {
            await media_player.loadMediaFile(file);
        }
    }

    private static async loadFiles(files: DroppedFile[], load = false) {
        // MIDI and SID files go to the playlist of the playback tab
        if (FileUploadIPC.isMediaCollection(files.map((f) => f.name)) && getMixer()) {
            await getMixer().addToPlaylist(files, load);
            return;
        }
        if (files.length === 1) {
            await FileUploadIPC.loadSingleFile(files[0]);
            return;
        }
        const fileNames = files.map((f) => f.name);
        const hasScript = FileUploadIPC.findScriptName(fileNames);
        if (hasScript) {
            const zip = new JSZip();
            for (const file of files) {
                zip.file(file.name, file.bytes);
            }
            const zipContent = await zip.generateAsync({type: 'array'});
            await FileUploadIPC.loadSingleFile({name: 'multiple-files.zip', bytes: zipContent});
        }
    }

    private static findScriptName(files: string[]) {
        const scriptNames = files.filter((name) => name.endsWith('.js'));
        if (scriptNames.length === 1) {
            return scriptNames[0];
        } else {
            return undefined;
        }
    }

    private static isMediaCollection(files: string[]) {
        return files.length > 0 && files.every(isMediaFile);
    }

    constructor(processIPC: MainIPC) {
        const load = (files: DroppedFile[], loadNow: boolean) => FileUploadIPC.loadFiles(files, loadNow).catch((e) => {
            console.error('Opening files', e);
            ipcs.misc.openGenericToast(
                'Could not open the file', e instanceof Error ? e.message : String(e), ToastSeverity.error,
            );
        });
        processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.loadFile, (files) => load(files, false));
        processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.dropFiles, (files) => load(files, true));
    }
}
