import {sendGlideMaxSync} from "../connection/GlideMax";
import {CoilID} from "../../common/constants";
import {getToMainIPCPerCoil, IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {
    VMSSessionState,
    VMSProgress,
    VMSUploadProblem,
    VMSSyncQuestion,
    ConnectionStatus, getToRenderIPCPerCoil,
    IPC_CONSTANTS_TO_RENDERER, PerCoilRenderIPCs, ToastData,
    ToastSeverity,
    UD3ConfigOption,
} from "../../common/IPCConstantsToRenderer";
import {forEachCoil, getMixer} from "../connection/connection";
import {getFlightRecorder} from "../connection/flightrecorder/FlightRecorder";
import {config} from "../init";
import {media_state} from "../media/media_player";
import {playLiveMidi} from "../midi/MidiComms";
import {midiPresetProblem, sendSongTimeline} from "../midi/midi_file";
import {MediaFileType} from "../../common/MediaTypes";
import {announceMediaKeyProblem, applyMediaKeys, sendMediaKeyState} from "../MediaKeys";
import {getUIConfig, setUIConfig} from "../UIConfigHandler";
import {sendSessionState} from "../vms/SessionVMS";
import {ipcs, MainIPC} from "./IPCProvider";
import {TemporaryIPC} from "./TemporaryIPC";

export function sendCoilSync(coil: CoilID) {
    ipcs.coilMenu(coil).sendFullState();
    ipcs.coilMisc(coil).sendSync();
    ipcs.scope(coil).sendConfig();
    ipcs.meters(coil).sendConfig();
    ipcs.sliders(coil).sendSliderSync();
    sendGlideMaxSync(coil);
}

export class ByCoilMiscIPC {
    private readonly processIPC: TemporaryIPC;
    private readonly coil: CoilID;
    private lastConnectionState: ConnectionStatus = ConnectionStatus.IDLE;
    private renderIPCs: PerCoilRenderIPCs;
    private udName: string;

    constructor(processIPC: TemporaryIPC, coil: CoilID) {
        this.coil = coil;
        this.processIPC = processIPC;
        this.renderIPCs = getToRenderIPCPerCoil(this.coil);
        processIPC.on(
            getToMainIPCPerCoil(coil).dumpFlightRecorder,
            (request) => getFlightRecorder(request.coil).exportAsFile(request.scope),
        );
    }

    public setConnectionState(newState: ConnectionStatus) {
        this.lastConnectionState = newState;
        this.processIPC.send(this.renderIPCs.updateConnectionState, newState);
    }

    /** The UD3's settings for the setup assistant (the Settings tab has its own channel, see Menu.ts) */
    public sendUDConfig(configToSync: UD3ConfigOption[]) {
        this.processIPC.send(this.renderIPCs.udConfig, configToSync);
    }

    public openToast(title: string, message: string, level: ToastSeverity, mergeKey?: string) {
        const msg: ToastData = {level, title, message, mergeKey};
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.openToastOn, [msg, this.coil]);
    }

    public sendUDName(name: string) {
        this.udName = name;
        this.sendSync();
    }

    public sendSync() {
        if (this.udName) {
            this.processIPC.send(this.renderIPCs.udName, this.udName);
        }
        this.processIPC.send(this.renderIPCs.updateConnectionState, this.lastConnectionState);
    }

    public init() {
    }
}
export class CommonMiscIPC {
    private readonly processIPC: MainIPC;

    constructor(processIPC: MainIPC) {
        this.processIPC = processIPC;
        this.processIPC.on(IPC_CONSTANTS_TO_MAIN.requestFullSync, () => {
            ipcs.menu.sendFullState();
            this.syncUIConfig();
            sendSessionState();
            this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.ttConfig, config);
            forEachCoil(sendCoilSync);
            getMixer()?.sendFullState();
            sendSongTimeline();
            this.updateMediaInfo();
        });
        // MIDI input of this computer: plays in Live mode only (songs and the input don't mix)
        this.processIPC.on(IPC_CONSTANTS_TO_MAIN.midiMessage, (msg) => {
            playLiveMidi(msg).catch((e) => console.error('Playing MIDI from the input', e));
        });
        this.processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.setLiveMode, (on) => media_state.setLive(on));
        this.processIPC.on(IPC_CONSTANTS_TO_MAIN.setUIConfig, (newConfig) => {
            setUIConfig(newConfig);
            if ('mediaKeys' in newConfig) {
                applyMediaKeys();
            }
        });
        // Sent when the main screen appears (render/control/ShortcutEditor.tsx), and when "Keyboard Settings" opens
        this.processIPC.on(IPC_CONSTANTS_TO_MAIN.requestMediaKeyState, () => {
            sendMediaKeyState();
            announceMediaKeyProblem();
        });
        this.processIPC.on(
            IPC_CONSTANTS_TO_MAIN.centralTab.requestCentralTelemetrySync,
            () => forEachCoil((coil) => ipcs.meters(coil).sendCentralTelemetry()),
        );
    }

    public openGenericToast(title: string, message: any, severity: ToastSeverity, mergeKey?: string) {
        this.processIPC.send(
            IPC_CONSTANTS_TO_RENDERER.openToastOn, [{title, message, level: severity, mergeKey}, undefined],
        );
    }

    public sendVMSState(state: VMSSessionState) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.vms.state, state);
    }

    public sendVMSUploadProblems(problems: VMSUploadProblem[]) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.vms.uploadProblems, problems);
    }

    public sendVMSProgress(progress: VMSProgress) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.vms.progress, progress);
    }

    public askVMSSync(question: VMSSyncQuestion) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.vms.syncQuestion, question);
    }

    public syncUIConfig() {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.uiConfig, getUIConfig().syncedConfig);
    }

    public updateMediaInfo() {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.redrawMedia,
            {
                progressPercent: media_state.progress,
                state: media_state.state,
                title: media_state.title,
                type: media_state.type,
                durationMs: media_state.durationMs,
                canPause: media_state.canPause,
                canSeek: media_state.canSeek,
                cueMs: media_state.cueMs,
                stopMs: media_state.stopMs,
                positionAt: Date.now(),
                positionMs: media_state.positionMs,
                sidInfo: media_state.sidInfo,
                durationOpenEnded: media_state.durationOpenEnded,
                presetProblem: media_state.type === MediaFileType.midi ? midiPresetProblem() : undefined,
            });
    }

    public init() {
    }
}
