import {ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {FullVMSData} from "../../common/vms/VMS";
import {buildVMSMessages} from "../../common/vms/VMSWireFormat";
import {UD3Connection} from "../connection/types/UD3Connection";
import {ipcs} from "../ipc/IPCProvider";

export function sendBlocks(programs: FullVMSData, connection: UD3Connection) {
    const messages = buildVMSMessages(programs);
    sendVMSFramesToUD(connection, messages).catch((e) => {
        ipcs.coilMisc(connection.getCoil())
            .openToast('VMS error', 'Failed to transmit VMS frames, check log for details', ToastSeverity.error);
        console.error('Sending VMS frames', e);
    });
}

export async function sendVMSFramesToUD(connection: UD3Connection, messages: Buffer[]) {
    const showToast = (message: string) => {
        ipcs.coilMisc(connection.getCoil()).openToast('VMS progress', message, ToastSeverity.info, 'vms-progress');
    };
    for (let i = 0; i < messages.length; ++i) {
        if (i === 0 || i % 10 === 9) {
            showToast(`Transmitting frame ${i + 1} of ${messages.length}`);
        }
        await connection.sendVMSFrame(messages[i]);
    }
    showToast(`Transmitted ${messages.length} frames`);
}
