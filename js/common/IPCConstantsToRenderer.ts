import {AppQuestion} from "./AppQuestion";
import {MidiEditState} from "./MidiEditTypes";
import {CoilID, coilSuffix, UD3AlarmLevel} from "./constants";
import {InitialFRState, ParsedEvent, StoredScopeSnapshot} from "./FlightRecorderTypes";
import {MediaFileType, PlayerActivity} from './MediaTypes';
import {AllFaders, EndOfSongMode, MixerLayer, MixerSnapshot} from "./MixerTypes";
import {PreviewSyncState, TwinMessage} from "./PreviewTypes";
import {SimBuildState} from "./SimProgram";
import {SongTimeline} from "./SongTimeline";
import {TTConfig} from "./TTConfig";
import {MediaKeyMode, SyncedUIConfig} from "./UIConfig";
import {FullVMSData} from "./vms/VMS";
import {SignalStatePayload} from "./SignalTypes";
import {TuneState} from "./TuneTypes";
import {TelemetryState} from "./TelemetryTypes";
import {StereoSettings} from "./Stereo";
import {LevelMeterState, SurfaceAction} from "./SurfaceTypes";
import {FirmwareUpdateState} from "./FirmwareUpdateTypes";
import {UpdateState} from "./UpdateTypes";
import {FibernetCoilState, FibernetTerminalData, FibernetUD3State} from "./FibernetTypes";

// The type parameter is purely a compile-time safeguard to make sure both sides agree on what data should be sent over
// this channel
export interface IPCToRendererKey<Type> {
    channel: string;
}

function makeKey<Type>(channel: string): IPCToRendererKey<Type> {
    return {channel};
}

export const IPC_CONSTANTS_TO_RENDERER = {
    // Track tools state: undo / redo, unsaved changes, sustain off (common/MidiEditTypes.ts)
    midiEditState: makeKey<MidiEditState>('midi-edit-state'),
    // A note in the short message at the bottom of the main window (like "Stop the song first"), shown for `ms`
    noteFlash: makeKey<{text: string, ms: number}>('note-flash'),
    // Closing the window was refused (show mode): a short note near the close button
    closeBlocked: makeKey<undefined>('close-blocked'),
    // A question for the user, shown in Teslaterm's own dialog (common/AppQuestion.ts)
    askQuestion: makeKey<AppQuestion>('ask-question'),
    centralTab: {
        informTelemetryNames: makeKey<string[]>('present-telemetry-names'),
        mixerSnapshot: makeKey<MixerSnapshot>('mixer-snapshot'),
        setCentralTelemetry: makeKey<[CoilID, CentralTelemetryValue[]]>('central-telemetry'),
        setMixerLayer: makeKey<[MixerLayer, AllFaders]>('set-mixer-layer'),
        setSongList: makeKey<SongListData>('songlist'),
        // Notes, bars and tempo of the loaded MIDI song (undefined for SID or nothing loaded)
        songTimeline: makeKey<SongTimeline | undefined>('song-timeline'),
    },
    connect: {
        setSerialSuggestions: makeKey<AvailableSerialPort[]>('suggest-serial'),
        setUDPSuggestions: makeKey<IUDPConnectionSuggestion[]>('suggest-udp'),
        // Coils whose settings Teslaterm cached (by UD3 name, with the time of their last connect): a simulated UD3 can
        // start with them
        setCachedCoils: makeKey<Array<{name: string, savedAt: string}>>('suggest-cached-coils'),
        // The settings file chosen for a simulated UD3 (requestId: as sent with chooseSimConfigFile)
        simConfigFileChosen: makeKey<{requestId: string, path: string}>('sim-config-file-chosen'),
        // The simulator program chosen in the file dialog (for the form that asked)
        simProgramChosen: makeKey<{requestId: string, path: string}>('sim-program-chosen'),
        // The simulator program chosen last: new simulated coils start with it
        setLastSimProgram: makeKey<string>('suggest-sim-program'),
        // Teslaterm's own simulator: source folder, whether it is built, build progress and failure
        simBuildState: makeKey<SimBuildState>('sim-build-state'),
        // Opening the coils failed before the first one was set up (the connect screen stays): why
        connectFailed: makeKey<string>('connect-failed'),
    },
    flightRecorder: {
        // A black box file was opened: its events, and the scope's memory if the file has it
        fullList: makeKey<{events: ParsedEvent[], initial: InitialFRState, scope?: StoredScopeSnapshot}>('fr-event-list'),
    },
    menu: {
        setMediaTitle: makeKey<string>('menu-media-title'),
        setScriptName: makeKey<string>('menu-script-name'),
    },
    openToastOn: makeKey<[ToastData, CoilID?]>('open-toast-coil'),
    // What a connecting coil is waiting for (main/connection/ConnectSteps.ts); undefined once done
    connectStep: makeKey<{coil: CoilID, text: string | undefined}>('connect-step'),
    preview: {
        state: makeKey<PreviewSyncState>('preview-state'),
        twin: makeKey<TwinMessage>('preview-twin'),
    },
    // Firmware update window: files, coils, progress and log
    firmwareState: makeKey<FirmwareUpdateState>('firmware-state'),
    // Versions of the UD3s and of Teslaterm, available releases, the update notices (common/UpdateTypes.ts)
    updateState: makeKey<UpdateState>('update-state'),
    // Coils connected through a Fibernet that says what it can do (common/FibernetTypes.ts)
    fibernetState: makeKey<FibernetCoilState[]>('fibernet-state'),
    // Output of a Fibernet's own terminal
    fibernetTerminal: makeKey<FibernetTerminalData>('fibernet-terminal'),
    signals: {
        // Live signal metadata and values for an open signal-state view
        state: makeKey<SignalStatePayload>('signals-state'),
    },
    vms: {
        // The session's VMS presets (what the editor shows, and what the coils are assumed to hold)
        state: makeKey<VMSSessionState>('vms-state'),
        // A coil connected that may hold other presets
        syncQuestion: makeKey<VMSSyncQuestion>('vms-sync-question'),
        // Coils that don't have the session's presets because an upload didn't happen or failed (banner)
        uploadProblems: makeKey<VMSUploadProblem[]>('vms-upload-problems'),
        // Upload/download progress while the editor is open (also for the initial load)
        progress: makeKey<VMSProgress>('vms-progress'),
    },
    redrawMedia: makeKey<MediaState>('scope-draw-media'),
    // A media key of the keyboard was pressed (main/MediaKeys.ts); the main screen acts on it like on its own keys
    mediaKey: makeKey<MediaKey>('media-key'),
    // Whether the media keys are in use, and which of them Teslaterm could not get
    mediaKeyState: makeKey<MediaKeyState>('media-key-state'),
    // Control surface (X-Touch) keys that act on screen state
    surfaceAction: makeKey<SurfaceAction>('surface-action'),
    // Level meters of coils and tracks (only sent when they changed)
    levelMeters: makeKey<LevelMeterState>('level-meters'),
    registerCoil: makeKey<[coil: CoilID, multicoil: boolean]>('register-coil'),
    script: {
        requestConfirm: makeKey<ConfirmationRequest>('script-request-confirm'),
    },
    ttConfig: makeKey<TTConfig>('tt-config'),
    uiConfig: makeKey<SyncedUIConfig>('uiConfig'),
};

export function getToRenderIPCPerCoil(coil: CoilID) {
    const suffix = coilSuffix(coil);
    const makeCoilKey = <Type>(channel: string) => makeKey<Type>(channel + suffix);
    return {
        alarmList: makeCoilKey<UD3Alarm[]>('alarms'),
        meters: {
            configure: makeCoilKey<MeterConfig>('meter-config'),
            // Drop all meters of the coil (the telemetry source changed); configure messages follow
            reset: makeCoilKey<undefined>('meter-reset'),
            setValue: makeCoilKey<SetMeters>('meter-set-value'),
        },
        qcwRamp: makeCoilKey<number[]>('qcw-ramp'),
        telemetry: {
            state: makeCoilKey<TelemetryState>('telemetry-state'),
        },
        scope: {
            addValues: makeCoilKey<ScopeValues>('scope-values'),
            configure: makeCoilKey<ScopeTraceConfig>('scope-config'),
            drawLine: makeCoilKey<ScopeLine>('scope-draw-line'),
            drawString: makeCoilKey<ScopeText>('scope-draw-string'),
            startControlled: makeCoilKey<string>('scope-start-controlled'),
        },
        sliders: {
            syncSettings: makeCoilKey<ISliderState>('slider-sync'),
        },
        terminal: makeCoilKey<string>('terminal'),
        // The coil's tuning sweep: its state, the points measured so far and the peaks the UD3 found
        tune: makeCoilKey<TuneState>('tune-state'),
        udConfig: makeCoilKey<UD3ConfigOption[]>('ud-config'),
        coilSettings: makeCoilKey<CoilSettings>('coil-settings'),
        udName: makeCoilKey<string>('ud-name'),
        // The coil's stereo placement as its UD3 plays it; null: the UD3 has no stereo settings (every pan at full volume)
        stereo: makeCoilKey<StereoSettings | null>('coil-stereo'),
        // The coil's max glide time (UD3 setting porta_max, ms: the glide time at MIDI CC 5 = 127); null: the UD3 has
        // no such setting
        glideMax: makeCoilKey<number | null>('coil-glide-max'),
        udState: makeCoilKey<UD3State>('menu-ud3-state'),
        updateConnectionState: makeCoilKey<ConnectionStatus>('update-connection-state'),
    };
}

export type PerCoilRenderIPCs = ReturnType<typeof getToRenderIPCPerCoil>;

export interface SetMeters {
    readonly values: { [id: number]: number };
}

export interface MeterConfig {
    readonly meterId: number;
    readonly min: number;
    readonly max: number;
    readonly scale: number;
    readonly name: string;
    // Unit string from the new telemetry metadata; legacy meters use their name mapping
    readonly unit?: string;
}

export interface CentralTelemetryValue {
    readonly valueName: string;
    readonly min: number;
    readonly max: number;
    readonly value: number;
}

export interface UD3State {
    readonly busActive: boolean;
    readonly busControllable: boolean;
    readonly transientActive: boolean;
    readonly killBitSet: boolean;
    readonly isQCW: boolean;
}

export function ud3StateEquals(first: UD3State, second: UD3State) {
    if (first.busActive !== second.busActive) { return false; }
    if (first.busControllable !== second.busControllable) { return false; }
    if (first.transientActive !== second.transientActive) { return false; }
    if (first.killBitSet !== second.killBitSet) { return false; }
    if (first.isQCW !== second.isQCW) { return false; }
    return true;
}

export const DEFAULT_UD3_STATE: UD3State = {
    busActive: false,
    busControllable: true,
    isQCW: false,
    killBitSet: false,
    transientActive: false,
};

export interface ScopeTraceConfig {
    readonly id: number;
    readonly min: number;
    readonly max: number;
    readonly offset: number;
    readonly div: number;
    readonly unit: string;
    readonly name: string;
}

export interface ScopeValues {
    readonly values: Array<{ [key: number]: number }>;
}

export interface ScopeLine {
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
    readonly traceColorIndex: number;
}

export interface ScopeText {
    readonly x: number;
    readonly y: number;
    readonly traceColorIndex: number;
    readonly size: number;
    readonly str: string;
    readonly center: boolean;
}

// The keyboard's media keys Teslaterm can use
export type MediaKey = 'playPause' | 'stop' | 'next' | 'previous';

export interface MediaKeyState {
    // The setting ("Media keys" in Keyboard Settings)
    mode: MediaKeyMode;
    // Keys Teslaterm could not get although the setting asks for them (another program holds them), as shown to the
    // user
    failed: string[];
}

export interface MediaState {
    readonly progressPercent: number;
    readonly state: PlayerActivity;
    readonly title: string;
    readonly type: MediaFileType;
    // Length of the loaded song, if known
    readonly durationMs?: number;
    // Song position in ms at the time positionAt (Date.now() of the main process; while playing it advances from there)
    readonly positionMs?: number;
    readonly positionAt?: number;
    // The loaded song can be paused / jumped around in (MIDI)
    readonly canPause?: boolean;
    readonly canSeek?: boolean;
    // Cue point of the song (ms): loading and stopping go there
    readonly cueMs?: number;
    // Stop point of the song (ms): playback ends there
    readonly stopMs?: number;
    // .sid files: composer, release info and subtunes
    readonly sidInfo?: SidInfo;
    // The song may go on after durationMs (a SID tune still playing at the end of the preview scan, e.g. a loop)
    readonly durationOpenEnded?: boolean;
    // MIDI: why the file's VMS preset choices don't fit the loaded presets (undefined: they do)
    readonly presetProblem?: string;
}

export interface SidInfo {
    author: string;
    // "Released" field of the PSID header (year and publisher)
    released: string;
    // Number of subtunes and the playing one (0-based)
    songs: number;
    subtune: number;
}

export interface ConfirmationRequest {
    readonly confirmationID: number;
    readonly message: string;
    readonly title: string | undefined;
}

export interface ISliderState {
    readonly ontimeAbs: number;
    // Master ontime limit in µs (same for all coils)
    readonly masterOntime: number;
    // Music mode: coil duty fader (0..1 of the coil's max duty), master duty (0..1, same for all coils) and the
    // coil's max duty (max_tr_duty in %, undefined until its configuration was read)
    readonly dutyFraction: number;
    readonly masterDuty: number;
    readonly maxDutyPercent?: number;
    // What is sent to the UD3 as "pw" right now (µs)
    readonly pw: number;
    readonly bps: number;
    readonly burstOntime: number;
    readonly burstOfftime: number;
    readonly onlyMaxOntimeSettable: boolean;
    readonly maxOntime: number;
    readonly maxBPS: number;
    readonly volumeFraction: number;
}

export interface IUDPConnectionSuggestion {
    remoteIP: string;
    desc?: string;
    // The network card of this computer it answered on, e.g. "Ethernet 2", and that card's address
    networkName?: string;
    localAddress?: string;
    // The UD3 answered, but its address is not in that card's network: connecting will likely fail
    otherSubnet?: boolean;
    // Newer Fibernet firmware: it has its own terminal over the network, and what it knows about the UD3 behind it
    fiberTerm?: boolean;
    ud3State?: FibernetUD3State;
}

export enum ConnectionStatus {
    IDLE,
    CONNECTING,
    CONNECTED,
    RECONNECTING,
    BOOTLOADING,
}

export enum UD3ConfigType {
    TYPE_UNSIGNED,
    TYPE_SIGNED,
    TYPE_FLOAT,
    TYPE_STRING,
}

export interface VMSCoilInfo {
    coil: CoilID;
    name: string;
}

export interface VMSProgress {
    operation: 'upload' | 'download';
    target: string;
    current: number;
    total: number;
    state: 'running' | 'done' | 'error';
    detail?: string;
}

export interface VMSSessionState {
    programs: FullVMSData;
    name: string;
    // Connected coils the editor can upload to / download from
    coils: VMSCoilInfo[];
    // The file the presets came from
    path?: string;
    // "Save" can write to `path` (a .tcf file); otherwise only "Save as"
    canSave: boolean;
    // Changed since loading / the last save
    dirty: boolean;
    // The built-in default presets (not changed yet)
    builtIn: boolean;
    // Changes when other presets are loaded (not on edits), so the editor knows to show them
    loadId: number;
}

export interface VMSUploadProblem {
    coil: CoilID;
    coilName: string;
    // armed: not sent, the coil was armed (sent once it is disarmed); failed: the coil didn't acknowledge the upload
    reason: 'armed' | 'failed';
    detail?: string;
}

export interface VMSSyncQuestion {
    coil: CoilID;
    coilName: string;
    vmsName: string;
    // Teslaterm sent presets to this coil before (they differ from the current ones); false: never sent from here
    known: boolean;
    // The coil's readback has no blocks at all (memory erased, e.g. after a reflash)
    empty?: boolean;
}

/** The Settings tab of a coil */
export interface CoilSettings {
    // All settings the UD3 reports
    options: UD3ConfigOption[];
    // Teslaterm's per-coil stereo placement (position, width, slope; see common/Stereo.ts)
    stereo: StereoSettings;
}

export interface UD3ConfigOption {
    type: UD3ConfigType;
    name: string;
    help: string;
    min?: number;
    max?: number;
    current: string;
}

export enum ToastSeverity {
    info,
    warning,
    error,
}

export interface ToastData {
    title: string;
    message: string;
    level: ToastSeverity;
    mergeKey?: string;
}

export interface AvailableSerialPort {
    path: string;
    manufacturer: string;
    vendorID: string;
    productID: string;
}

export interface UD3Alarm {
    message: string;
    level: UD3AlarmLevel;
    timestamp: number;
    // Already scaled by the UD3 (newer firmware sends e.g. 53.2; older firmware the raw number, e.g. 532)
    value?: number;
    // Unit of the value, if the UD3 sends one (newer firmware only)
    unit?: string;
}

/** An alarm's value for display ("53.2 °C"), undefined if it has none */
export function formatAlarmValue(alarm: UD3Alarm): string | undefined {
    if (alarm.value === undefined) {
        return undefined;
    }
    const value = typeof alarm.value === 'number' ? alarm.value.toLocaleString() : String(alarm.value);
    return alarm.unit ? `${value} ${alarm.unit}` : value;
}

export type ChannelID = number;

export type FaderID = number;

export interface SongListData {
    songs: string[];
    // -1 if no song from the list is loaded
    current: number;
    endMode: EndOfSongMode;
    loop: boolean;
    shuffle: boolean;
    // The song loaded after the current one ends (-1: none)
    next: number;
}

