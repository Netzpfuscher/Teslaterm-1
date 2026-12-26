import {AppAnswer} from "./AppQuestion";
import {MidiEditRequest} from "./MidiEditTypes";
import {EndOfSongMode, MixerLayer, VolumeKey, VolumeUpdate} from "./MixerTypes";
import {CoilID, coilSuffix} from "./constants";
import {FullVMSData} from "./vms/VMS";
import {StereoSettings} from "./Stereo";
import {ConnectRequest} from "./ConnectionConfig";
import {ChannelID, FaderID} from "./IPCConstantsToRenderer";
import {SyncedUIConfig} from "./UIConfig";
import {SurfaceStatus} from "./SurfaceTypes";
import {FirmwareKind, FirmwareUpdateRequest} from "./FirmwareUpdateTypes";
import {FirmwareTarget, ForgetRequest} from "./UpdateTypes";
import {ScopeSnapshot} from "./FlightRecorderTypes";
import {FibernetTerminalData} from "./FibernetTypes";

export interface WindowHeartbeat {
    // Longest single task since the last beat in ms (the window could not react for that long)
    longestTaskMs: number;
    // When that task started (ms since 1970); the browser reports long tasks a little late
    longestTaskStart: number;
    // False while the window is minimized: its timers slow down, that is no hang
    visible: boolean;
}

// The type parameter is purely a compile-time safeguard to make sure both sides agree on what data should be sent over
// this channel
export interface IPCToMainKey<Type> {
    channel: string;
}

function makeKey<Type>(channel: string): IPCToMainKey<Type> {
    return {channel};
}

export const IPC_CONSTANTS_TO_MAIN = {
    // Show mode on / off (main/ShowMode.ts)
    setShowMode: makeKey<boolean>('set-show-mode'),
    // A pop-out window (render/PopOutWindow.tsx) in front of all other windows or not (main/PopOutWindows.ts)
    setPopOutOnTop: makeKey<{frameName: string, onTop: boolean}>('set-pop-out-on-top'),
    // An error in the window (uncaught, or reported by React): written to the error log (main/ErrorLog.ts)
    reportError: makeKey<{source: string, message: string}>('report-error'),
    // Once a second from the window (render/HangWatch.ts): frames drawn and the longest task since the last beat
    windowHeartbeat: makeKey<WindowHeartbeat>('window-heartbeat'),
    // Track tools: edits of the loaded MIDI file, undo / redo, save (common/MidiEditTypes.ts)
    midiEdit: makeKey<MidiEditRequest>('midi-edit'),
    // Answer to a question shown in Teslaterm's dialog (common/AppQuestion.ts)
    questionAnswer: makeKey<AppAnswer>('question-answer'),
    // Something else in Teslaterm opens (VMS editor, connect screen): ask about unsaved song settings now
    songSettingsCheckpoint: makeKey<undefined>('song-settings-checkpoint'),
    centralTab: {
        requestCentralTelemetrySync: makeKey<undefined>('central-telemetry-sync'),
        requestTelemetryNames: makeKey<undefined>('request-telemetry-names'),
        setMIDIProgramOverride: makeKey<[FaderID, number]>('set-program-override'),
        setMixerLayer: makeKey<MixerLayer>('set-mixer-layer'),
        setPlaylistIndex: makeKey<number>('playlist-index'),
        setVolume: makeKey<[VolumeKey, VolumeUpdate]>('set-volume'),
    },
    clearCoils: makeKey<undefined>('clear-coils'),
    commands: {
        // Kill bit on every coil, disarm, stop TR and playback
        emergencyStop: makeKey<undefined>('emergency-stop'),
        setAllKillState: makeKey<boolean>('set-kill-state'),
        setBusState: makeKey<boolean>('set-bus-state'),
        setTRState: makeKey<boolean>('set-tr-state'),
    },
    connect: {
        // Connect to every coil in the list; more than one coil starts show (multicoil) mode
        connect: makeKey<ConnectRequest>('connect-to-coils'),
        requestSuggestions: makeKey<undefined>('request-connect-suggestions'),
        // Choose the settings file of a simulated UD3 with the file dialog (the answer names the request)
        chooseSimConfigFile: makeKey<string>('choose-sim-config-file'),
        // Choose the simulator program with the file dialog (starting at the current one)
        chooseSimProgram: makeKey<{requestId: string, current: string}>('choose-sim-program'),
        // Teslaterm's own simulator: choose the UD3 firmware source folder it is built from; build it (again)
        chooseSimSource: makeKey<undefined>('choose-sim-source'),
        buildSim: makeKey<undefined>('build-sim'),
    },
    loadFile: makeKey<DroppedFile[]>('load-file'),
    // Files dropped onto the window: songs are added to the playlist and the first one is loaded right away
    dropFiles: makeKey<DroppedFile[]>('drop-files'),
    loadFlightRecording: makeKey<Uint8Array>('load-flight-recording'),
    menu: {
        startMedia: makeKey<undefined>('start-media'),
        stopMedia: makeKey<undefined>('stop-media'),
        pauseMedia: makeKey<undefined>('pause-media'),
        // Jump to a song position in ms (MIDI)
        seekMedia: makeKey<number>('seek-media'),
        // Cue point of the loaded song at this position (ms), undefined removes it
        setCue: makeKey<number | undefined>('set-media-cue'),
        // Stop point of the loaded song at this position (ms), undefined removes it
        setStopPoint: makeKey<number | undefined>('set-media-stop-point'),
    },
    midiMessage: makeKey<Uint8Array>('midi-message'),
    // Live mode (MIDI input) on / off
    setLiveMode: makeKey<boolean>('set-live-mode'),
    playback: {
        loadIndex: makeKey<number>('playlist-load-index'),
        // Moves the "next" marker up (-1) / down (+1) (arrow keys)
        step: makeKey<number>('playlist-step'),
        // Loads the song marked as next, only while stopped (Enter)
        loadNext: makeKey<undefined>('playlist-load-next'),
        // Skips to the next song (true) or the one played before (false), like the X-Touch's left / right keys: a
        // playing song is replaced by the new one, which then plays
        skip: makeKey<boolean>('playlist-skip'),
        // Removes every song
        clear: makeKey<undefined>('playlist-clear'),
        move: makeKey<[from: number, to: number]>('playlist-move'),
        remove: makeKey<number>('playlist-remove'),
        setEndMode: makeKey<EndOfSongMode>('playlist-end-mode'),
        setLoop: makeKey<boolean>('playlist-loop'),
        setShuffle: makeKey<boolean>('playlist-shuffle'),
        setProgram: makeKey<[ChannelID, number]>('track-set-program'),
        // Track pan as CC 10 value, 0..127
        setPan: makeKey<[ChannelID, number]>('track-set-pan'),
        // Track glide time at the start of the song as CC 5 value, 0..127 (0 = off)
        setGlide: makeKey<[ChannelID, number]>('track-set-glide'),
        // .sid files: play another subtune (0-based)
        setSidSubtune: makeKey<number>('sid-set-subtune'),
        // Save the playlist as a show bundle (.zip); main asks for the file name
        saveShow: makeKey<undefined>('playlist-save-show'),
        // Standard view: one program for all tracks; undefined = use the tracks' own programs again
        setForcedProgram: makeKey<number | undefined>('set-forced-program'),
        // Volume change that is not saved as the song's setting (e.g. "Ignore them" in the standard view)
        setVolumeTemporary: makeKey<[VolumeKey, VolumeUpdate]>('set-volume-temporary'),
    },
    vms: {
        requestState: makeKey<undefined>('vms-request-state'),
        // The editor changed the presets (no upload)
        edit: makeKey<FullVMSData>('vms-edit'),
        // The editor was closed: these are the presets now, send changes to the coils
        apply: makeKey<FullVMSData>('vms-apply'),
        // Save (false) or save as (true)
        save: makeKey<[FullVMSData, boolean]>('vms-save'),
        // Open a preset file (asks for it)
        open: makeKey<undefined>('vms-open'),
        // A preset file dropped on the editor
        loadFile: makeKey<DroppedFile>('vms-load-file'),
        syncAnswer: makeKey<[CoilID, boolean]>('vms-sync-answer'),
        // Read the presets stored on the coil instead of sending Teslaterm's
        loadFromCoil: makeKey<CoilID>('vms-load-from-coil'),
        // Send the editor's presets to one connected coil or to all of them
        uploadTo: makeKey<[CoilID | 'all', FullVMSData]>('vms-upload-to'),
        // "Retry now" on the upload banner (disarms an armed coil first)
        retryUpload: makeKey<CoilID>('vms-retry-upload'),
    },
    firmware: {
        // The firmware update window opened: the current state is sent back
        requestState: makeKey<undefined>('firmware-request-state'),
        // Choose a .cyacd (UD3) or .hex (Fibernet) file with the file dialog
        chooseFile: makeKey<FirmwareKind>('firmware-choose-file'),
        // A file dropped onto the window
        loadFile: makeKey<[FirmwareKind, DroppedFile]>('firmware-load-file'),
        clearFile: makeKey<FirmwareKind>('firmware-clear-file'),
        start: makeKey<FirmwareUpdateRequest>('firmware-start'),
        // Stops before anything is flashed (ignored once flashing started)
        cancel: makeKey<undefined>('firmware-cancel'),
        // The user confirmed that the bus of this coil (index) is discharged
        confirmDischarged: makeKey<number>('firmware-confirm-discharged'),
        // Back to choosing files and coils after an update
        reset: makeKey<undefined>('firmware-reset'),
        // Opens the folder with the settings saved before each update
        openBackupFolder: makeKey<undefined>('firmware-open-backup-folder'),
    },
    // Versions and update checks (common/UpdateTypes.ts, main/updates/UpdateCheck.ts)
    updates: {
        // The current state is sent back
        requestState: makeKey<undefined>('updates-request-state'),
        // Online checks (github.com) on or off
        setEnabled: makeKey<boolean>('updates-set-enabled'),
        checkNow: makeKey<undefined>('updates-check-now'),
        // The firmware notice is on the screen (UD3s without version info are only told about once)
        firmwareNoticeShown: makeKey<undefined>('updates-fw-notice-shown'),
        // Buttons of the firmware notice
        skipFirmware: makeKey<undefined>('updates-skip-firmware'),
        dismissUD3: makeKey<string>('updates-dismiss-ud3'),
        firmwareLater: makeKey<undefined>('updates-fw-later'),
        // Buttons of the Teslaterm notice; the release page opens in the system's browser
        skipApp: makeKey<undefined>('updates-skip-app'),
        appLater: makeKey<undefined>('updates-app-later'),
        openAppRelease: makeKey<undefined>('updates-open-app-release'),
        // Takes a remembered choice back (a skipped version, a UD3 set to "Not for this UD3")
        forget: makeKey<ForgetRequest>('updates-forget'),
        // Firmware update window: download the newest release's file for this board and use it as the chosen file
        downloadFirmware: makeKey<FirmwareTarget>('updates-download-firmware'),
        // The same for the Fibernet firmware notice, and the download of the newest Fibernet release's image
        fibernetNoticeShown: makeKey<undefined>('updates-fn-notice-shown'),
        skipFibernet: makeKey<undefined>('updates-skip-fibernet'),
        dismissFibernet: makeKey<string>('updates-dismiss-fibernet'),
        fibernetLater: makeKey<undefined>('updates-fn-later'),
        downloadFibernet: makeKey<undefined>('updates-download-fibernet'),
    },
    // Fibernet's own terminal and what it reports about its UD3 (common/FibernetTypes.ts)
    fibernet: {
        // The states of all coils are sent back
        requestState: makeKey<undefined>('fibernet-request-state'),
        // Keys typed in the coil's Fibernet tab
        keys: makeKey<FibernetTerminalData>('fibernet-keys'),
        // The Fibernet tab opened: what the terminal printed so far is sent again
        requestBacklog: makeKey<CoilID>('fibernet-request-backlog'),
    },
    signals: {
        // A signal-state view opened/closed for this coil
        start: makeKey<CoilID>('signals-start'),
        stop: makeKey<CoilID>('signals-stop'),
    },
    preview: {
        // All coils in preview back to firing
        allBackToCoils: makeKey<undefined>('preview-all-back'),
        // Coil plays on the PC instead of firing
        setCoil: makeKey<[CoilID, boolean]>('preview-set-coil'),
        // Track (MIDI channel) plays on the PC through the twins of the coils it is routed to
        setListen: makeKey<[number, boolean]>('preview-set-listen'),
        // Offline coil simulated from its cached settings (or back to the real coil)
        setSimulated: makeKey<[CoilID, boolean]>('preview-set-simulated'),
        // Audio output level of each running twin (0..1, dB scale), for the level meters of coils in preview
        twinLevels: makeKey<Array<[CoilID, number]>>('preview-twin-levels'),
    },
    requestFullSync: makeKey<undefined>('request-full-sync'),
    // Asks for the state of the media keys (answer: mediaKeyState)
    requestMediaKeyState: makeKey<undefined>('request-media-key-state'),
    // Mute, solo and preview of the coils and tracks for the control surface (X-Touch)
    surfaceStatus: makeKey<SurfaceStatus>('surface-status'),
    // Song time (ms) per jog wheel tick while scrubbing, for the zoom of the song view (0: the default)
    surfaceScrubStep: makeKey<number>('surface-scrub-step'),
    script: {
        confirmOrDeny: makeKey<ConfirmReply>('script-confirm'),
        startScript: makeKey<undefined>('start-script'),
        stopScript: makeKey<undefined>('stop-script'),
    },
    setUIConfig: makeKey<Partial<SyncedUIConfig>>('set-ui-config'),
    sliders: {
        setBPS: makeKey<number>('slider-set-bps'),
        setBurstOfftime: makeKey<number>('slider-set-burst-offtime'),
        setBurstOntime: makeKey<number>('slider-set-burst-ontime'),
        // Master ontime limit in µs: the real ontime of each coil is min(coil ontime, master limit)
        setMasterOntime: makeKey<number>('slider-set-master-ontime'),
        // Music mode: master duty, 0..1 of each coil's max duty
        setMasterDuty: makeKey<number>('slider-set-master-duty'),
        // Music or TR: decides whether the coils' "pw" follows the duty or the ontime faders
        setPlayMode: makeKey<'music' | 'tr'>('slider-set-play-mode'),
    },
};

export interface SettingsToSend {
    // UD3 settings by name (not the stereo ones)
    parms: Map<string, string>;
    // Stereo placement of the coil (any of position, width, slope); saved per coil (UD3 name) and sent to a UD3
    // that has the stereo settings
    stereo?: Partial<StereoSettings>;
    // Also save the UD3's settings to its EEPROM
    save: boolean;
}

export function getToMainIPCPerCoil(coil: CoilID) {
    const suffix = coilSuffix(coil);
    const makeCoilKey = <Type>(channel: string) => makeKey<Type>(channel + suffix);
    return {
        commands: {
            saveEEPROM: makeCoilKey<undefined>('save-eeprom'),
            setBusState: makeCoilKey<boolean>('set-bus-state'),
            setKillState: makeCoilKey<boolean>('set-kill-state'),
            // Settings tab: sets these UD3 settings one after the other, saves the stereo placement (Teslaterm's own,
            // per UD3 name), optionally saves the UD3's settings to its EEPROM, then reads the settings back
            sendSettings: makeCoilKey<SettingsToSend>('send-settings'),
            setParms: makeCoilKey<Map<string, string>>('set-parms'),
            setTRState: makeCoilKey<boolean>('set-tr-state'),
        },
        // Save the black box, with the scope's memory of the coil
        dumpFlightRecorder: makeCoilKey<{coil: CoilID, scope?: ScopeSnapshot}>('dump-flight-recorder'),
        manualCommand: makeCoilKey<string>('manual-command'),
        menu: {
            disconnect: makeCoilKey<undefined>('disconnect-from-coil'),
            downloadUD3ConfigElectron: makeCoilKey<undefined>('download-ud-config-electron'),
            reconnect: makeCoilKey<undefined>('reconnect-if-idle'),
            requestAlarmList: makeCoilKey<undefined>('request-alarms'),
            requestUDConfig: makeCoilKey<undefined>('request-ud-config'),
            // Settings tab: all settings of the UD3 plus Teslaterm's own per-coil settings
            requestCoilSettings: makeCoilKey<undefined>('request-coil-settings'),
        },
        // Tuning sweep (main/connection/TuneSweep.ts): start and stop it, ask for its state
        tune: {
            requestState: makeCoilKey<undefined>('tune-request-state'),
            start: makeCoilKey<undefined>('tune-start'),
            stop: makeCoilKey<undefined>('tune-stop'),
            // Development only (TT_TUNE_FAKE=1): plays a made-up sweep through the frame parser; the name of the
            // scenario (main/connection/TuneFake.ts)
            fake: makeCoilKey<string>('tune-fake'),
        },
        qcw: {
            configurePulseFull: makeCoilKey<QCWPulse>('qcw-configure-pulse-full'),
            setSimplePulseProp: makeCoilKey<SimpleQCWPulseSet>('qcw-set-pw'),
            setRepeat: makeCoilKey<number>('qcw-set-repeat-ms'),
            singleShot: makeCoilKey<undefined>('qcw-single-shot'),
            start: makeCoilKey<QCWStart>('qcw-start-periodic'),
            stop: makeCoilKey<undefined>('qcw-stop'),
        },
        sliders: {
            setBPS: makeCoilKey<number>('slider-set-bps'),
            setBurstOfftime: makeCoilKey<number>('slider-set-burst-offtime'),
            setBurstOntime: makeCoilKey<number>('slider-set-burst-ontime'),
            setOntimeAbsolute: makeCoilKey<number>('slider-set-ontime-abs'),
            // Music mode: coil duty fader, 0..1 of the coil's max duty
            setDutyFraction: makeCoilKey<number>('slider-set-duty-fraction'),
            setVolumeFraction: makeKey<number>('slider-volume-fraction'),
        },
    };
}

export type PerCoilMainIPCs = ReturnType<typeof getToMainIPCPerCoil>;

export class ConfirmReply {
    public readonly confirmed: boolean;
    public readonly requestID: number;

    constructor(confirmed: boolean, id: number) {
        this.confirmed = confirmed;
        this.requestID = id;
    }
}

export interface DroppedFile {
    name: string;
    bytes: number[];
    path?: string;
}

export interface SimpleQCWPulse {
    type: 'simple';
    pulseWidth: number;
    slope: number;
    initialValue: number;
    initialTime: number;
    maxValue: number;
    modulationFreq: number;
    modulationAmplitude: number;
}

export function makeDefaultSimplePulse(): SimpleQCWPulse {
    return {
        initialTime: 0,
        initialValue: 0,
        maxValue: 255,
        modulationAmplitude: 0,
        modulationFreq: 100,
        pulseWidth: 0,
        slope: 2,
        type: 'simple',
    };
}

export type SimpleQCWPulseKey = {
    [K in keyof SimpleQCWPulse]-?: number extends SimpleQCWPulse[K] ? K : never
}[keyof SimpleQCWPulse];

export interface SimpleQCWPulseSet {
    key: SimpleQCWPulseKey;
    value: number;
}

export interface CustomQCWPulse {
    type: 'custom';
}

export type QCWPulse = SimpleQCWPulse | CustomQCWPulse;

export interface QCWStart {
    // TODO assert equal 0 or >= 100
    repeat: number;
}
