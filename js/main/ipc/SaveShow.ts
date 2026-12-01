import {dialog} from "electron";
import * as fs from "fs";
import {ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {getMixer} from "../connection/connection";
import {mainWindow} from "../main_electron";
import {ipcs} from "./IPCProvider";

/** Asks for a file name and saves the playlist as a show bundle (.zip) there */
export async function saveShowBundle() {
    const mixer = getMixer();
    if (!mixer) {
        return;
    }
    const target = await dialog.showSaveDialog(mainWindow, {
        defaultPath: 'show.zip',
        filters: [{extensions: ['zip'], name: 'Teslaterm show bundle'}],
        title: 'Save the playlist as a show bundle',
    });
    if (target.canceled || !target.filePath) {
        return;
    }
    try {
        await fs.promises.writeFile(target.filePath, await mixer.buildShowBundle());
        ipcs.misc.openGenericToast('Playlist', `Saved the show bundle ${target.filePath}`, ToastSeverity.info);
    } catch (e) {
        ipcs.misc.openGenericToast('Playlist', `Saving the show bundle failed: ${e}`, ToastSeverity.error);
    }
}
