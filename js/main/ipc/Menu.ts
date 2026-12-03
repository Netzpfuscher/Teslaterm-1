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
import {STEREO_POSITION_MAX, STEREO_POSITION_MIN, STEREO_VOLUME_MAX, withStereoDefaults} from "../../common/Stereo";
import {sendStereoToUD3} from "../connection/StereoSync";
import {previewRouter} from "../preview/PreviewRouter";
import {Idle} from "../connection/state/Idle";
import {requestConfig} from "../connection/telemetry/TelemetryFrame";
import {media_state} from "../media/media_player";
import {ipcs, MainIPC} from "./IPCProvider";
import {TemporaryIPC} from "./TemporaryIPC";

// UD3 options on the quick settings tab of a coil, in this order (only those the coil has)
const QUICK_SETTINGS = [
    'max_tr_pw', 'max_tr_prf', 'max_tr_duty', 'max_tr_current', 'min_tr_current', 'max_fb_errors', 'temp1_max',
    // The duty compressor has a card of its own (render/control/DutyCompressorCard.tsx)
    'comp_attac', 'comp_sustain', 'comp_release', 'comp_dutyOffset',
];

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
            requestConfig(this.coil, (cfg) => ipcs.coilMisc(coil).openUDConfig(cfg));
        });
        const coilName = () => getOptionalUD3Connection(coil)?.getUDName();
        const sendQuick = (options: UD3ConfigOption[]) => this.processIPC.send(this.ipcsToRender.quickSettings, {
            options: options.filter((o) => QUICK_SETTINGS.includes(o.name))
                .sort((a, b) => QUICK_SETTINGS.indexOf(a.name) - QUICK_SETTINGS.indexOf(b.name)),
            stereo: withStereoDefaults(getCoilSettings(coilName() || '').stereo),
        });
        processIPC.on(mainIPCs.menu.requestQuickSettings, () => requestConfig(this.coil, sendQuick));
        processIPC.on(mainIPCs.menu.setStereo, (patch) => {
            const name = coilName();
            if (!name) {
                return;
            }
            const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(v)));
            const stereo = {...withStereoDefaults(getCoilSettings(name).stereo), ...patch};
            setCoilSettings(name, {stereo: {
                position: clamp(stereo.position, STEREO_POSITION_MIN, STEREO_POSITION_MAX),
                slope: clamp(stereo.slope, 1, STEREO_VOLUME_MAX),
                width: clamp(stereo.width, 0, 127),
            }});
            previewRouter.stereoChanged(coil);
            // A UD3 with the stereo settings plays them (StereoSync.ts)
            requestConfig(this.coil, (config) => sendStereoToUD3(this.coil, config));
        });
        processIPC.on(mainIPCs.menu.disconnect, () => disconnectFrom(coil));
        processIPC.on(mainIPCs.menu.reconnect, () => {
            const coilState = getConnectionState(coil);
            if (coilState instanceof Idle) {
                coilState.connect(coil).catch((err) => console.error("While reconnecting", err));
            }
        });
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
