import {dialog} from "electron";
import * as fs from "fs";
import * as path from "path";
import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {
    AvailableSerialPort,
    IPC_CONSTANTS_TO_RENDERER,
    IUDPConnectionSuggestion,
    ToastSeverity,
} from "../../common/IPCConstantsToRenderer";
import {SimBuildState} from "../../common/SimProgram";
import {clearCoils, connectToCoils} from "../connection/connection";
import {buildSimulator, chooseSimSource, requestSimBuildState} from "../connection/simulator/SimBuild";
import {sendConnectionSuggestions} from "../connection/types/Suggestions";
import {mainWindow} from "../main_electron";
import {getLastSimProgram, getUIConfig, setLastSimProgram} from "../UIConfigHandler";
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
            this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.connect.setLastSimProgram, getLastSimProgram());
            requestSimBuildState();
        });
        this.processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.connect.chooseSimSource, () => this.chooseSimSource());
        // A failure is shown from the build state
        this.processIPC.on(IPC_CONSTANTS_TO_MAIN.connect.buildSim, () => buildSimulator().catch(() => undefined));
        this.processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.connect.chooseSimConfigFile, (requestId) => this.chooseSimConfig(requestId));
        this.processIPC.onAsync(
            IPC_CONSTANTS_TO_MAIN.connect.chooseSimProgram, ({requestId, current}) => this.chooseSimProgram(requestId, current),
        );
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

    public sendSimBuildState(state: SimBuildState) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.connect.simBuildState, state);
    }

    private async chooseSimSource() {
        const result = await dialog.showOpenDialog(mainWindow, {
            properties: ['openDirectory'],
            title: 'Folder of the UD3 firmware source (with the folders "common" and "simulator")',
        });
        const chosen = result.filePaths?.[0];
        if (!result.canceled && chosen) {
            chooseSimSource(chosen);
        }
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

    private async chooseSimProgram(requestId: string, current: string) {
        const result = await dialog.showOpenDialog(mainWindow, {
            defaultPath: simProgramFolder(current),
            properties: ['openFile'],
            title: 'Choose the UD3 simulator (ud3sim)',
        });
        const chosen = result.filePaths?.[0];
        if (!result.canceled && chosen) {
            setLastSimProgram(chosen);
            this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.connect.simProgramChosen, {path: chosen, requestId});
            this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.connect.setLastSimProgram, chosen);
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

/** Where the file dialog for the simulator starts: the current program's folder, else (Windows) the WSL files */
function simProgramFolder(current: string): string | undefined {
    const candidates = [current.trim(), getLastSimProgram()].filter((p) => p && path.isAbsolute(p));
    for (const candidate of candidates) {
        const folder = path.dirname(candidate);
        if (fs.existsSync(folder)) {
            return folder;
        }
    }
    return process.platform === 'win32' ? '\\\\wsl.localhost\\' : undefined;
}
