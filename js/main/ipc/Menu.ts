import {CoilID} from "../../common/constants";
import {getToMainIPCPerCoil, IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {
    DEFAULT_UD3_STATE,
    getToRenderIPCPerCoil,
    IPC_CONSTANTS_TO_RENDERER,
    PerCoilRenderIPCs,
    UD3ConfigOption,
    UD3State, ud3StateEquals,
} from "../../common/IPCConstantsToRenderer";
import {disconnectFrom, getConnectionState, getOptionalUD3Connection} from "../connection/connection";
import {getCoilSettings, setCoilSettings} from "../UIConfigHandler";
import {
    STEREO_POSITION_MAX, STEREO_POSITION_MIN, STEREO_VOLUME_MAX, StereoSettings, withStereoDefaults,
} from "../../common/Stereo";
import {sendStereoToUD3} from "../connection/StereoSync";
import {previewRouter} from "../preview/PreviewRouter";
import {Idle} from "../connection/state/Idle";
import {requestConfig, requestFreshConfig} from "../connection/telemetry/TelemetryFrame";
import {media_state} from "../media/media_player";
import {ipcs, MainIPC} from "./IPCProvider";
import {TemporaryIPC} from "./TemporaryIPC";

export class PerCoilMenuIPC {
    private lastUD3State: UD3State = DEFAULT_UD3_STATE;
    private readonly processIPC: TemporaryIPC;
    private readonly coil: CoilID;
    private readonly ipcsToRender: PerCoilRenderIPCs;

    constructor(processIPC: TemporaryIPC, coil: CoilID) {
        this.coil = coil;
        this.processIPC = processIPC;
        this.ipcsToRender = getToRenderIPCPerCoil(this.coil);
        const mainIPCs = getToMainIPCPerCoil(coil);
        processIPC.on(mainIPCs.menu.requestUDConfig, async () => {
            requestConfig(this.coil, (cfg) => ipcs.coilMisc(coil).sendUDConfig(cfg));
        });
        processIPC.on(mainIPCs.menu.requestCoilSettings, () => requestConfig(this.coil, this.sendSettings));
        processIPC.on(mainIPCs.menu.disconnect, () => disconnectFrom(coil));
        processIPC.on(mainIPCs.menu.reconnect, () => {
            const coilState = getConnectionState(coil);
            if (coilState instanceof Idle) {
                coilState.connect(coil).catch((err) => console.error("While reconnecting", err));
            }
        });
    }

    private coilName() {
        return getOptionalUD3Connection(this.coil)?.getUDName();
    }

    private readonly sendSettings = (options: UD3ConfigOption[]) => this.processIPC.send(
        this.ipcsToRender.coilSettings,
        {options, stereo: withStereoDefaults(getCoilSettings(this.coilName() || '').stereo)},
    );

    /** Reads the UD3's settings again (after they were set) and sends them to the Settings tab */
    public readBackSettings() {
        requestFreshConfig(this.coil, this.sendSettings);
    }

    /**
     * Saves the stereo placement of the coil (per UD3 name) and sends it to a UD3 that has the stereo settings
     * @return resolves once the UD3 got them
     */
    public saveStereo(patch: Partial<StereoSettings>) {
        const name = this.coilName();
        if (!name) {
            return Promise.resolve();
        }
        const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(v)));
        const stereo = {...withStereoDefaults(getCoilSettings(name).stereo), ...patch};
        setCoilSettings(name, {stereo: {
            position: clamp(stereo.position, STEREO_POSITION_MIN, STEREO_POSITION_MAX),
            slope: clamp(stereo.slope, 1, STEREO_VOLUME_MAX),
            width: clamp(stereo.width, 0, 127),
        }});
        previewRouter.stereoChanged(this.coil);
        // A UD3 with the stereo settings plays them (StereoSync.ts)
        return new Promise<void>((resolve) => requestConfig(
            this.coil,
            (config) => sendStereoToUD3(this.coil, config).then(resolve, resolve),
        ));
    }

    public setUD3State(newState: UD3State) {
        if (!ud3StateEquals(newState, this.lastUD3State)) {
            this.lastUD3State = newState;
            this.processIPC.send(this.ipcsToRender.udState, this.lastUD3State);
        }
    }

    public sendFullState() {
        this.processIPC.send(this.ipcsToRender.udState, this.lastUD3State);
    }
}

export class CommonMenuIPC {
    public static INITIAL_MEDIA_TITLE = 'No song loaded';

    private lastScriptName: string = "Script: none";
    private lastMediaName: string = CommonMenuIPC.INITIAL_MEDIA_TITLE;
    private readonly processIPC: MainIPC;

    constructor(processIPC: MainIPC) {
        this.processIPC = processIPC;
        processIPC.on(IPC_CONSTANTS_TO_MAIN.menu.startMedia, () => media_state.startPlaying());
        processIPC.on(IPC_CONSTANTS_TO_MAIN.menu.stopMedia, () => media_state.stopButton());
        processIPC.on(IPC_CONSTANTS_TO_MAIN.menu.setCue, (ms) => media_state.setCue(ms));
        processIPC.on(IPC_CONSTANTS_TO_MAIN.menu.setStopPoint, (ms) => media_state.setStopPoint(ms));
        processIPC.on(IPC_CONSTANTS_TO_MAIN.menu.pauseMedia, () => media_state.pausePlaying());
        processIPC.on(IPC_CONSTANTS_TO_MAIN.menu.seekMedia, (ms) => media_state.seek(ms));
    }

    public setScriptName(scriptName: string) {
        this.lastScriptName = "Script: " + scriptName;
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.menu.setScriptName, this.lastScriptName);
    }

    public setMediaName(buttonText: string) {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.menu.setMediaTitle, buttonText);
        this.lastMediaName = buttonText;
    }

    public sendFullState() {
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.menu.setScriptName, this.lastScriptName);
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.menu.setMediaTitle, this.lastMediaName);
    }
}
