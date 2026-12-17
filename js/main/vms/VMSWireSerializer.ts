import {withTimeout} from "../../common/helper";
import {ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {FullVMSData} from "../../common/vms/VMS";
import {UD3Connection} from "../connection/types/UD3Connection";
import {ipcs} from "../ipc/IPCProvider";
import {vmsFramesFor, vmsSupportOf} from "./VMSCoilSupport";

// A frame counts as sent when the UD3 acknowledged it (MIN transport); no answer for this long fails the upload
const FRAME_TIMEOUT_MS = 3000;

/** Sends the presets to the coil. Rejects if a frame isn't acknowledged (connection lost, coil not answering). */
export async function sendBlocks(
    programs: FullVMSData, connection: UD3Connection, onProgress?: (current: number, total: number) => void,
) {
    await sendVMSFramesToUD(connection, vmsFramesFor(programs, vmsSupportOf(connection.getCoil())), onProgress);
}

export async function sendVMSFramesToUD(
    connection: UD3Connection, messages: Buffer[], onProgress?: (current: number, total: number) => void,
) {
    const showToast = (message: string) => {
        ipcs.coilMisc(connection.getCoil()).openToast('VMS progress', message, ToastSeverity.info, 'vms-progress');
    };
    for (let i = 0; i < messages.length; ++i) {
        if (i === 0 || i % 10 === 9) {
            showToast(`Transmitting frame ${i + 1} of ${messages.length}`);
        }
        await withTimeout(connection.sendVMSFrame(messages[i]), FRAME_TIMEOUT_MS, `VMS frame ${i + 1}`);
        onProgress?.(i + 1, messages.length);
    }
    showToast(`Transmitted ${messages.length} frames`);
}
