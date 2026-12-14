import {dialog} from "electron";
import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {
    AvailableSerialPort,
    IPC_CONSTANTS_TO_RENDERER,
    IUDPConnectionSuggestion,
    ToastSeverity,
} from "../../common/IPCConstantsToRenderer";
import {clearCoils, connectToCoils} from "../connection/connection";
import {sendConnectionSuggestions} from "../connection/types/Suggestions";
import {mainWindow} from "../main_electron";
import {getUIConfig} from "../UIConfigHandler";
import {ipcs, MainIPC} from "./IPCProvider";

export class ConnectionUIIPC {
    private readonly processIPC: MainIPC;

    constructor(processIPC: MainIPC) {
        this.processIPC = processIPC;
        this.processIPC.onAsync(
            IPC_CONSTANTS_TO_MAIN.connect.connect,
            async (args) => await connectToCoils(args),
        );
        this.processIPC.on(IPC_CONSTANTS_TO_MAIN.connect.requestSuggestions, () => {
            sendConnectionSuggestions();
            this.suggestCachedCoils();
        });
        this.processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.connect.chooseSimConfigFile, (requestId) => this.chooseSimConfig(requestId));
        this.processIPC.on(IPC_CONSTANTS_TO_MAIN.clearCoils, clearCoils);
    }

    public suggestUDP(suggestions: IUDPConnectionSuggestion[]) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.connect.setUDPSuggestions, suggestions);
    }

    public suggestSerial(ports: AvailableSerialPort[]) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.connect.setSerialSuggestions, ports);
    }

    /** Coils a simulated UD3 can take the settings of (cached at their last connect) */
    public suggestCachedCoils() {
        const cache = getUIConfig().coilCache || {};
        this.processIPC.send(
            IPC_CONSTANTS_TO_RENDERER.connect.setCachedCoils,
            Object.entries(cache).map(([name, entry]) => ({name, savedAt: entry.savedAt}))
                .sort((a, b) => a.name.localeCompare(b.name)),
        );
    }

    private async chooseSimConfig(requestId: string) {
        const result = await dialog.showOpenDialog(mainWindow, {
            filters: [{extensions: ['json'], name: 'UD3 settings (Export JSON)'}, {extensions: ['*'], name: 'All files'}],
            // A new file is fine when the simulator saves into it
            properties: ['openFile', 'promptToCreate'],
            title: 'Settings file of the simulated UD3',
        });
        const path = result.filePaths?.[0];
        if (!result.canceled && path) {
            this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.connect.simConfigFileChosen, {path, requestId});
        }
    }

    /** Opening the coils failed before any was set up: the connect screen shows why (and can try again) */
    public connectFailed(error: string) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.connect.connectFailed, error);
    }

    public sendConnectionError(coil: CoilID, error: string) {
        ipcs.coilMisc(coil).openToast('Connection Error', error, ToastSeverity.error, 'connect-error');
    }
}
