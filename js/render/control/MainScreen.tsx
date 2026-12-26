import React, {useEffect, useRef, useState} from "react";
import {Button, Modal} from "react-bootstrap";
import {CoilID} from "../../common/constants";
import {ConfirmReply, IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {
    ConfirmationRequest,
    ConnectionStatus,
    IPC_CONSTANTS_TO_RENDERER,
    MediaKey,
    MediaState,
    SongListData,
    ToastSeverity,
} from "../../common/IPCConstantsToRenderer";
import {MediaFileType, PlayerActivity} from "../../common/MediaTypes";
import {DEFAULT_VOLUME, MixerSnapshot} from "../../common/MixerTypes";
import {TTConfig} from "../../common/TTConfig";
import {ColorPalette, MainView, mediaKeyMode, SyncedUIConfig} from "../../common/UIConfig";
import {FileUploadIPC} from "../ipc/FileUpload";
import {processIPC} from "../ipc/IPCProvider";
import {useDropCallback} from "../ScreenWithDrop";
import {SongTimeline} from "../../common/SongTimeline";
import {usePreview} from "../preview/TwinHost";
import {useIPCListener} from "../TTComponent";
import {useSurfaceBridge, useSurfaceTR} from "./SurfaceBridge";
import {useConfirm} from "../TTWidgets";
import {actions} from "./Actions";
import {CoilPanel} from "./CoilPanel";
import {
    CoilUIState,
    coilName,
    DEFAULT_COIL_UI,
    getCoilStatus,
    isArmed,
    isConnected,
    useCoilInfos,
} from "./CoilModel";
import {CoilTabs} from "./CoilTabs";
import {VMSSyncDialog} from "./VMSSyncDialog";
import {VMSUploadBanner} from "./VMSUploadBanner";
import {FaderBank} from "./FaderBank";
import {MusicPanel, TrackUIState} from "./playback/MusicPanel";
import {standardTRCoils, startStandardTR, startTR, stopTR, TRPanel} from "./playback/TRPanel";
import {
    AlarmEntry, AlarmLevel, isPaused, isPlaying, PlayMode, positionNow, ScreenModel, TabKey, useOptimistic,
} from "./ScreenModel";
import {ShowSettingsDialog} from "./showmode/ShowSettingsDialog";
import {AlarmBell, AlarmSidebar, GaugeSidebar} from "./Sidebars";
import {StandardView} from "./StandardView";
import {addToast, getToasts, makeToastRemover, ToastManager} from "./ToastManager";
import {Toasts} from "./Toasts";
import {AppUpdateNotice, FirmwareUpdateNotice} from "../updates/UpdateNotices";
import {FibernetCoilState, FibernetRecoveryTarget, needsRecovery} from "../../common/FibernetTypes";
import {FibernetLostNotice, FibernetRecoveryDialog} from "../fibernet/FibernetNotices";
import {showFibernetTab, useFibernetStates} from "../fibernet/FibernetStore";
import {killReasons, useKillReasonWatch} from "./KillReasons";
import {SetupAssistant} from "./SetupAssistant";
import {getTuneStore} from "./tune/TuneStore";
import {TopBar} from "./TopBar";
import {getScopeStore} from "./scope/ScopeStore";
import {isShortcut, ShortcutAction, shortcutText} from "./Shortcuts";

export interface MainScreenProps {
    ttConfig: TTConfig;
    config: SyncedUIConfig;
    coils: CoilID[];
    multicoil: boolean;
    // openFirmware: the connect screen opens the firmware update window right away
    // recover: the firmware update window opens set up for a recovery of the UD3s behind these Fibernets
    // fibernetRelease: it opens with the newest Fibernet firmware release being downloaded into its slot
    returnToConnect: (openFirmware?: boolean, recover?: FibernetRecoveryTarget[], fibernetRelease?: boolean) => any;
    openVMSEditor: () => any;
    setDarkMode: (dark: boolean) => any;
    setColorPalette: (palette: ColorPalette) => any;
    setView: (view: MainView) => any;
}

const EMPTY_MEDIA: MediaState = {progressPercent: 0, state: PlayerActivity.idle, title: '', type: MediaFileType.none};
const EMPTY_MIXER: MixerSnapshot = {coils: {}, master: DEFAULT_VOLUME, tracks: []};
const EMPTY_SONGS: SongListData = {current: -1, endMode: 'none', loop: false, next: -1, shuffle: false, songs: []};

function alarmLevel(severity: ToastSeverity): AlarmLevel {
    switch (severity) {
        case ToastSeverity.error: return 'err';
        case ToastSeverity.warning: return 'warn';
        default: return 'info';
    }
}

/** True if a key press should be left to the focused element (text fields, the console) */
export function isTyping(target: EventTarget | null) {
    const el = target as HTMLElement | null;
    if (!el || !el.closest) {
        return false;
    }
    return !!el.closest('input, textarea, select, [contenteditable="true"], .xterm');
}

let lastPlayMode: PlayMode = 'music';
let lastShowMode = false;
const CLOSE_NOTE_MS = 4000;

/** The play mode of the main screen (also while another screen, e.g. the VMS editor, is shown) */
export function currentPlayMode() {
    return lastPlayMode;
}

export function MainScreen(props: MainScreenProps) {
    const coils = useCoilInfos(props.coils);
    const single = props.coils.length === 1;
    // The scope records every telemetry value from the start, not only once its tab is opened
    useEffect(() => props.coils.forEach((coil) => getScopeStore(coil)), [props.coils]);

    // UI-only state per coil (keep off, mute, solo)
    const [uiStates, setUIStates] = useState(new Map<CoilID, CoilUIState>());
    const ui = (coil: CoilID) => uiStates.get(coil) || DEFAULT_COIL_UI;
    const setUI = (coil: CoilID, patch: Partial<CoilUIState>) => setUIStates((old) => {
        const result = new Map(old);
        result.set(coil, {...(old.get(coil) || DEFAULT_COIL_UI), ...patch});
        return result;
    });

    // Kept while the main screen is away (VMS editor), so Live / TR mode is still on when coming back
    const [mode, setMode] = useState<PlayMode>(() => lastPlayMode);
    useEffect(() => {
        lastPlayMode = mode;
        // Live mode plays like Music mode (duty faders)
        actions.setPlayMode(mode === 'tr' ? 'tr' : 'music');
        actions.setLiveMode(mode === 'live');
    }, [mode]);
    // Show mode: kept like the play mode while another screen is shown
    const [showMode, setShowModeState] = useState(() => lastShowMode);
    const setShowMode = (on: boolean) => {
        lastShowMode = on;
        setShowModeState(on);
    };
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.setShowMode, showMode), [showMode]);
    // Closing was refused in show mode: a short note near the close button
    const [closeNote, setCloseNote] = useState(false);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.closeBlocked, () => {
        setCloseNote(true);
        window.setTimeout(() => setCloseNote(false), CLOSE_NOTE_MS);
    });
    // Setup assistant, and the offer to open it when a coil reports an EEPROM fault (once per coil and session)
    const [assistantCoil, setAssistantCoil] = useState<CoilID>();
    const [eepromOffer, setEepromOffer] = useState<CoilID>();
    const eepromOffered = useRef(new Set<CoilID>());
    const [tab, setTab] = useState<TabKey>('play');
    const [media, setMedia] = useState<MediaState>(EMPTY_MEDIA);
    const [mixer, setMixer] = useState<MixerSnapshot>(EMPTY_MIXER);
    const [songs, setSongs] = useState<SongListData>(EMPTY_SONGS);
    const [scriptName, setScriptName] = useState<string>();
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.redrawMedia, setMedia);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.centralTab.mixerSnapshot, setMixer);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.centralTab.setSongList, setSongs);
    const [timeline, setTimeline] = useState<SongTimeline>();
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.centralTab.songTimeline, setTimeline);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.menu.setScriptName, (name) => {
        const stripped = name.replace(/^Script: /, '');
        setScriptName(stripped === 'none' ? undefined : stripped);
    });

    // Master ontime limit, the same on all coils
    const syncedMaster = coils.find((c) => c.sliders)?.sliders.masterOntime ?? 0;
    const [masterOntime, setMasterLocal] = useOptimistic(syncedMaster);
    const setMasterOntime = (us: number) => {
        setMasterLocal(us);
        actions.setMasterOntime(us);
    };
    const maxOntime = Math.max(0, ...coils.map((c) => c.sliders?.maxOntime || 0));
    // Music mode: the faders set the duty cycle (the UD3 turns "pw" into a duty there), TR mode: the ontime
    const syncedMasterDuty = coils.find((c) => c.sliders)?.sliders.masterDuty ?? 0;
    const [masterDuty, setMasterDutyLocal] = useOptimistic(syncedMasterDuty);
    const setMasterDuty = (fraction: number) => {
        setMasterDutyLocal(fraction);
        actions.setMasterDuty(fraction);
    };

    // Alarm log (left sidebar) and toasts
    const [alarms, setAlarms] = useState<AlarmEntry[]>([]);
    const log = (level: AlarmLevel, message: string, coil?: CoilID, mergeKey?: string) => setAlarms((old) => {
        const entry: AlarmEntry = {coil, level, mergeKey, message, time: new Date()};
        // A progress message (e.g. "Transmitting frame 20 of 235") replaces the previous one of the same kind
        const rest = mergeKey !== undefined && old[0]?.mergeKey === mergeKey && old[0]?.coil === coil ? old.slice(1) : old;
        return [entry, ...rest].slice(0, 500);
    });
    // Fault bits of killed coils: status hovers and the alarm list
    useKillReasonWatch(coils.filter((c) => isConnected(c) && c.ud.killBitSet).map((c) => c.id), log);
    // An EEPROM fault (signal monitor, newer firmware): offer the setup assistant once per coil, not during a show
    useEffect(() => {
        if (showMode) {
            return;
        }
        const faulty = coils.find((c) => isConnected(c) && c.ud.killBitSet && !eepromOffered.current.has(c.id) &&
            killReasons(c.id).some((reason) => /eeprom/i.test(reason)));
        if (faulty) {
            eepromOffered.current.add(faulty.id);
            setEepromOffer(faulty.id);
        }
    });
    const [toasts, setToasts] = useState<ToastManager>({allToasts: [], nextIndex: 0});
    // What connecting coils wait for (status hover)
    const [connectSteps, setConnectSteps] = useState(new Map<CoilID, string>());
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connectStep, ({coil, text}) => setConnectSteps((old) => {
        const result = new Map(old);
        if (text) {
            result.set(coil, text);
        } else {
            result.delete(coil);
        }
        return result;
    }));
    // Fibernets (network interfaces) that answer while their UD3 doesn't (render/fibernet)
    const fibernetStates = useFibernetStates();
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.openToastOn, ([toast, coil]) => {
        // Info only goes to the alarm log; warnings and errors also pop up for a few seconds
        if (toast.level !== ToastSeverity.info) {
            addToast(setToasts, toast, coil, 6000);
        }
        const text = toast.title === 'UD3 alarm' ? toast.message : `${toast.title}: ${toast.message}`;
        log(alarmLevel(toast.level), text, coil, toast.mergeKey);
    });
    const lastConnection = useRef(new Map<CoilID, ConnectionStatus>());
    useEffect(() => {
        for (const coil of coils) {
            const previous = lastConnection.current.get(coil.id);
            if (previous !== coil.connection) {
                lastConnection.current.set(coil.id, coil.connection);
                // Lost connections are reported by the main process already
                if (coil.connection === ConnectionStatus.CONNECTED) {
                    log('info', 'Connected', coil.id);
                } else if (coil.connection === ConnectionStatus.IDLE && previous === ConnectionStatus.CONNECTED) {
                    log('info', 'Disconnected', coil.id);
                }
            }
        }
    }, [coils.map((c) => c.connection).join()]);

    // Short message at the bottom ("Hold the button to arm")
    const [flashText, setFlashText] = useState<string>();
    const flashTimer = useRef<number>(undefined);
    const flash = (text: string, ms = 1800) => {
        setFlashText(text);
        window.clearTimeout(flashTimer.current);
        flashTimer.current = window.setTimeout(() => setFlashText(undefined), ms);
    };
    // Notes from main in the same place (e.g. the first program pick on a track with several program changes)
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.noteFlash, (note: {text: string, ms: number}) => flash(note.text, note.ms));

    // Effective mute of the coils: muted by hand, or another coil is soloed
    const anyCoilSolo = props.coils.some((c) => ui(c).solo);
    const sentCoilMute = useRef(new Map<CoilID, boolean>());
    useEffect(() => {
        for (const coil of props.coils) {
            const muted = ui(coil).muted || (anyCoilSolo && !ui(coil).solo);
            if (sentCoilMute.current.get(coil) !== muted) {
                sentCoilMute.current.set(coil, muted);
                actions.setVolume({coil}, {muted});
            }
        }
    }, [uiStates, props.coils]);

    // Track mute/solo, reset for every song; seeded from the stored mute state of the song
    const [trackUI, setTrackUIState] = useState(new Map<string, TrackUIState>());
    // The mixer's songLoad the track states were taken from (not the title: the new title arrives before the new
    // song's tracks, and seeding from the old tracks showed their mutes without applying them)
    const seededSong = useRef<number>(undefined);
    // What was sent per track: the effective mute (mute or solo of another track, not saved) and the user's own mute
    // (saved as the song's setting). Solo never ends up in the saved settings.
    const sentTrackMute = useRef(new Map<string, boolean>());
    const sentUserMute = useRef(new Map<string, boolean>());
    useEffect(() => {
        if (mixer.songLoad !== undefined && seededSong.current !== mixer.songLoad) {
            seededSong.current = mixer.songLoad;
            const seeded = new Map<string, TrackUIState>();
            sentTrackMute.current.clear();
            sentUserMute.current.clear();
            for (const track of mixer.tracks) {
                if (track.id !== 'sidSpecial') {
                    seeded.set(String(track.id), {muted: track.volume.muted, solo: false});
                    sentTrackMute.current.set(String(track.id), track.volume.muted);
                    sentUserMute.current.set(String(track.id), track.volume.muted);
                }
            }
            setTrackUIState(seeded);
        }
    }, [mixer]);
    // Standard view, "Ignore them": unmute all tracks, without saving that as the song's setting
    const ignoreCustomSettings = () => {
        const cleared = new Map<string, TrackUIState>();
        for (const track of mixer.tracks) {
            if (track.id !== 'sidSpecial') {
                cleared.set(String(track.id), {muted: false, solo: false});
                sentTrackMute.current.set(String(track.id), false);
                actions.setVolumeTemporary({channel: track.id}, {muted: false});
            }
        }
        setTrackUIState(cleared);
    };
    const setTrackUI = (track: string, patch: Partial<TrackUIState>) => setTrackUIState((old) => {
        const result = new Map(old);
        result.set(track, {...(old.get(track) || {muted: false, solo: false}), ...patch});
        return result;
    });
    useEffect(() => {
        const anySolo = [...trackUI.values()].some((t) => t.solo);
        for (const track of mixer.tracks) {
            const key = String(track.id);
            const state = trackUI.get(key);
            if (track.id === 'sidSpecial' || !state) {
                continue;
            }
            // The user's mute is the song's setting; the effective one (with solo) only applies now
            if (sentUserMute.current.get(key) !== state.muted) {
                sentUserMute.current.set(key, state.muted);
                sentTrackMute.current.set(key, state.muted);
                actions.setVolume({channel: track.id}, {muted: state.muted});
            }
            const muted = state.muted || (anySolo && !state.solo);
            if (sentTrackMute.current.get(key) !== muted) {
                sentTrackMute.current.set(key, muted);
                actions.setVolumeTemporary({channel: track.id}, {muted});
            }
        }
    }, [trackUI]);

    // TR targets: all coils by default
    const [trTargets, setTrTargets] = useState(new Set<CoilID>(props.coils));
    useEffect(() => setTrTargets((old) => {
        const result = new Set(old);
        props.coils.forEach((c) => result.add(c));
        return result;
    }), [props.coils]);
    // PC preview: coils in preview play on the PC (their TR too) and never count as firing
    const preview = usePreview();
    const inPreview = (coil: CoilID) => preview.sync.coils.includes(coil) || preview.sync.simulated.includes(coil);
    const trRunning = coils.some((c) => isConnected(c) && c.ud.transientActive) || preview.sync.trCoils.length > 0;

    const firing = (coil: typeof coils[0]) => {
        const muted = (mixer.coils[coil.id] || DEFAULT_VOLUME).muted || mixer.master.muted;
        return isArmed(coil) && !muted && !inPreview(coil.id) && (isPlaying(media) || coil.ud.transientActive);
    };
    const coilPreview = (coil: CoilID) => ({
        simulated: preview.sync.simulated.includes(coil),
        on: inPreview(coil),
        playing: preview.sounding.includes(coil) || preview.sync.trCoils.includes(coil),
    });

    // Undefined: automatic (the coil if there is only one, otherwise all)
    const [gaugeChoice, setGaugeCoil] = useState<CoilID | 'all'>(undefined);
    const gaugeCoil = gaugeChoice ?? (single ? props.coils[0] : 'all');
    const openTab = (newTab: TabKey) => {
        setTab(newTab);
        if (newTab !== 'play') {
            setGaugeCoil(newTab);
        }
    };

    const allowReset = (current: number, target: number) => {
        if (target > current && coils.some(isArmed)) {
            flash('Reset blocked: it would raise the output while a coil is armed');
            return false;
        }
        return true;
    };

    const model: ScreenModel = {
        allowReset,
        coils,
        firing,
        flash,
        log,
        masterDuty,
        masterOntime,
        maxOntime,
        media,
        mixer,
        mode,
        openAssistant: setAssistantCoil,
        setShowMode,
        showMode,
        openTab,
        setMasterDuty,
        setMasterOntime,
        setUI,
        single,
        songs,
        inPreview,
        preview,
        status: (coil) => {
            const status = getCoilStatus(coil, ui(coil.id), firing(coil), coilPreview(coil.id),
                coil.ud.killBitSet ? killReasons(coil.id) : [], connectSteps.get(coil.id));
            const fibernet = fibernetStates.find((state) => state.coil === coil.id);
            const silent = needsRecovery(fibernet) || fibernet?.ud3State === 'lost';
            if (coil.connection === ConnectionStatus.CONNECTING && silent && fibernet.open) {
                // The network interface answers, the UD3 behind it doesn't: say so instead of "Connecting"
                return {
                    ...status,
                    color: 'var(--tt-live)',
                    label: fibernet.ud3State === 'bootloader' ? 'Bootloader' : 'UD3 silent',
                    reason: (fibernet.ud3State === 'bootloader' ?
                        'The Fibernet answers, but the UD3 behind it runs only its bootloader (no firmware). ' :
                        fibernet.ud3State === 'lost' ?
                            'The Fibernet answers, but the UD3 behind it stopped answering. ' :
                            'The Fibernet answers, but the UD3 behind it has not answered it. ') +
                        'Teslaterm keeps waiting for the UD3. ' + status.reason,
                    shape: 'x',
                };
            }
            return status;
        },
        timeline,
        ui,
    };

    // X-Touch: its Mute / Solo / Rec keys act on the screen's state, and see it
    useSurfaceBridge(model, trackUI, setTrackUI);
    // X-Touch Play / Stop in TR mode
    useSurfaceTR((run) => {
        if (trRunning || run === 'stop') {
            stopTR(model);
        } else {
            startTR(model, trTargets);
        }
    });

    // E-stop and black box (saved from the top bar menu; alarms are common, so there is no prompt to save one)
    const emergencyStop = () => {
        actions.emergencyStop();
        log('err', 'E-stop: kill bit set, all coils disarmed, playback and TR stopped');
    };
    const saveFlightLog = () => coils.forEach((c) => actions.exportFlightRecording(c.id));
    const stopOutput = () => {
        if (isPlaying(media) || isPaused(media)) {
            actions.stopMedia();
        }
        coils.filter((c) => c.ud.transientActive || preview.sync.trCoils.includes(c.id))
            .forEach((c) => actions.setTR(c.id, false));
    };

    // Keyboard shortcuts, close to what DAWs use (docs/teslaterm-ui-docs/05-xtouch-mapping.md):
    // Esc = E-stop, Space = play / pause (TR mode: start / stop TR), Arrow up / down = choose the next song, Enter =
    // load it (only while stopped), Arrow left / right (also , and .) = 5 s back / forward, Home = back to the start,
    // I / O = cue point / stop point at the current position (at it: remove it), L = loop. Space is the only key that
    // starts output (the song, or TR in TR mode; armed coils only).
    // mayStart false (media keys set to "pause and stop only"): only pauses and stops
    const playPause = (mayStart = true) => {
        if (coils.some((c) => c.ud.transientActive || preview.sync.trCoils.includes(c.id))) {
            stopOutput();
        } else if (isPlaying(media)) {
            if (media.canPause) {
                actions.pauseMedia();
            } else {
                actions.stopMedia();
            }
        } else if (!mayStart) {
            return;
        } else if (mode === 'tr') {
            // What the Start TR button of the view does, if it isn't greyed out (never the song: TR mode has no Play)
            const standardView = props.config.mainView === 'standard';
            const targets = standardView ? standardTRCoils(model) : coils.filter((c) => trTargets.has(c.id));
            if (targets.length === 0) {
                flash(standardView ? 'TR can\'t start: every coil is kept off' : 'TR can\'t start: no coil is selected');
            } else if (standardView) {
                startStandardTR(model);
            } else {
                startTR(model, trTargets);
            }
        } else if (media.type !== MediaFileType.none) {
            actions.startMedia();
        }
    };
    const keyHandler = useRef<(ev: KeyboardEvent) => any>(undefined);
    keyHandler.current = (ev: KeyboardEvent) => {
        if (isTyping(ev.target)) {
            return;
        }
        // Faders, knobs, menus, lists and dialogs use these keys themselves
        const target = ev.target as HTMLElement | null;
        const keysTaken = () => !!document.querySelector('.modal.show') ||
            !!target?.closest?.('[role="slider"], [role="listbox"], [role="menu"], .dropdown-menu, select');
        // Keys of the song transport (assignable, Shortcuts.ts): only with a song and when nothing else takes them
        const transport = media.type !== MediaFileType.none && !keysTaken();
        const transportKey = (action: ShortcutAction) => transport && isShortcut(action, ev);
        const position = positionNow(media);
        if (transportKey('back5') || transportKey('forward5') || transportKey('toStart')) {
            ev.preventDefault();
            if (!media.canSeek || position === undefined) {
                flash('This song can\'t jump around yet (its length isn\'t known yet)');
            } else if (transportKey('toStart')) {
                actions.seekMedia(0);
            } else {
                const back = transportKey('back5');
                actions.seekMedia(Math.max(0, position + (back ? -5000 : 5000)));
            }
            return;
        } else if (transportKey('cue')) {
            ev.preventDefault();
            if (media.canSeek && position !== undefined) {
                const atCue = media.cueMs !== undefined && Math.abs(position - media.cueMs) < 1;
                actions.setCue(atCue ? undefined : position);
            } else {
                flash('This song can\'t jump around yet (its length isn\'t known yet)');
            }
            return;
        } else if (transportKey('stopPoint')) {
            ev.preventDefault();
            const atStop = media.stopMs !== undefined && position !== undefined &&
                Math.abs(position - media.stopMs) < 1;
            if (atStop) {
                actions.setStopPoint(undefined);
            } else if (position !== undefined && position > 0) {
                actions.setStopPoint(position);
            } else {
                flash(`Play to (or jump to) where the song should end, then press ${shortcutText('stopPoint')}`);
            }
            return;
        } else if (transportKey('loop')) {
            ev.preventDefault();
            actions.setLoop(!songs.loop);
            return;
        }
        if (isShortcut('estop', ev)) {
            if (!document.querySelector('.modal.show')) {
                emergencyStop();
            }
        } else if (isShortcut('playPause', ev)) {
            // Also stops Space from clicking a focused button
            ev.preventDefault();
            // A held key doesn't start and stop over and over
            if (!ev.repeat && !document.querySelector('.modal.show')) {
                playPause();
            }
        } else if (isShortcut('nextUp', ev) || isShortcut('nextDown', ev)) {
            if (keysTaken()) {
                return;
            }
            ev.preventDefault();
            if (songs.songs.length > 0) {
                actions.stepSong(isShortcut('nextUp', ev) ? -1 : 1);
            }
        } else if (isShortcut('loadNext', ev)) {
            // Only when nothing else takes Enter (a focused button, link, menu ...)
            if (document.querySelector('.modal.show') ||
                target?.closest?.('button, a, [role="button"], [role="menu"], [role="listbox"], .dropdown-menu')) {
                return;
            }
            if (songs.next < 0 || songs.next === songs.current) {
                return;
            }
            ev.preventDefault();
            if (isPlaying(media) || isPaused(media)) {
                flash('Stop the song first to load the next one');
            } else {
                actions.loadNextSong();
            }
        }
    };
    useEffect(() => {
        const listener = (ev: KeyboardEvent) => keyHandler.current(ev);
        window.addEventListener('keydown', listener, true);
        return () => window.removeEventListener('keydown', listener, true);
    }, []);

    // The keyboard's media keys (if switched on in "Keyboard Settings", main/MediaKeys.ts). They arrive whatever
    // window has the focus, so they are stricter than the keys above: Play/Pause is the Space key's action, but
    // nothing starts in Live mode or while a dialog is open, and Next / Previous only act in Music mode. Stopping and
    // pausing always work. Set to "pause and stop only", they start nothing at all.
    const mediaKey = (key: MediaKey) => {
        const keyMode = mediaKeyMode(props.config);
        const trOn = trRunning || coils.some((c) => c.ud.transientActive);
        const outputOn = trOn || isPlaying(media);
        const dialogOpen = !!document.querySelector('.modal.show');
        const mayStart = (songOnly: boolean) => {
            if (keyMode !== 'all') {
                // Off (a key press that was still on its way) says nothing
                if (keyMode === 'stopOnly') {
                    flash('The media keys only pause and stop (see "Keyboard Settings" in the top bar menu)');
                }
            } else if (mode === 'live' || (songOnly && mode !== 'music')) {
                flash(`The media keys only start songs in Music mode (${mode === 'tr' ? 'TR' : 'Live'} mode is on)`);
            } else if (dialogOpen) {
                flash(`Close the dialog first, then the media keys can start ${mode === 'tr' ? 'TR' : 'a song'}`);
            } else {
                return true;
            }
            return false;
        };
        if (keyMode === 'off') {
            return;
        } else if (key === 'playPause') {
            // Pauses the song or stops TR; otherwise starts the song (TR mode: TR)
            if (outputOn) {
                playPause(false);
            } else if (mayStart(false)) {
                playPause();
            }
        } else if (key === 'stop') {
            if (trOn) {
                // Stops TR (and a song, should one play)
                stopOutput();
            } else if (media.type !== MediaFileType.none) {
                // Like the Stop button: stops; while stopped, back to the cue point or the start
                actions.stopMedia();
            }
        } else if ((key === 'next' || key === 'previous') && mayStart(true)) {
            // Next / previous song, like the X-Touch's skip keys: a playing song is replaced by the new one
            if (songs.songs.length > 0) {
                actions.skipSong(key === 'next');
            }
        }
    };
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.mediaKey, mediaKey);

    // Coils register one after the other; the state the main process sends together with the registration arrives
    // before this screen listens to the new coil, so ask for everything again whenever a coil is added
    useEffect(() => processIPC.send(IPC_CONSTANTS_TO_MAIN.requestFullSync, undefined), [props.coils.length]);
    const mainDiv = useRef<HTMLDivElement>(null);
    useDropCallback(mainDiv, async (e) => {
        const files: File[] = [];
        for (let i = 0; i < e.dataTransfer.files.length; ++i) {
            files.push(e.dataTransfer.files[i]);
        }
        await FileUploadIPC.uploadFiles(files, true);
    });

    // Scripts can ask for confirmation
    const [scriptRequest, setScriptRequest] = useState<ConfirmationRequest>();
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.script.requestConfirm, setScriptRequest);
    const answerScript = (ok: boolean) => {
        processIPC.send(IPC_CONSTANTS_TO_MAIN.script.confirmOrDeny, new ConfirmReply(ok, scriptRequest.confirmationID));
        setScriptRequest(undefined);
    };

    const [showOptions, setShowOptions] = useState(false);
    const [eepromDirty, setEepromDirty] = useState(new Set<CoilID>());
    const [alarmsPinned, setAlarmsPinned] = useState(false);
    const [gaugesPinned, setGaugesPinned] = useState(false);
    const allIdle = coils.every((c) => c.connection === ConnectionStatus.IDLE);
    const [confirmDialog, ask] = useConfirm();
    // Warn before disconnecting coils whose settings were applied but not saved to EEPROM
    const disconnect = async (toDisconnect: CoilID[]) => {
        const unsaved = coils.filter((c) => toDisconnect.includes(c.id) && eepromDirty.has(c.id));
        if (unsaved.length > 0) {
            const names = unsaved.map(coilName).join(', ');
            const ok = await ask({
                body: <>The settings of <b>{names}</b> were changed but not saved to EEPROM. They stay in the UD3
                    only until it is switched off. Save them in the coil tab with "Save to EEPROM".</>,
                confirmLabel: 'Disconnect anyway',
                danger: true,
                title: 'Settings not saved',
            });
            if (!ok) {
                return false;
            }
        }
        toDisconnect.forEach(actions.disconnect);
        return true;
    };
    // Update notice, "Close session and update firmware": asks, stops the output, disconnects every coil the usual
    // way, and once all are disconnected goes to the connect screen with the firmware update window open
    const [firmwareAfterClose, setFirmwareAfterClose] = useState<{recover?: FibernetRecoveryTarget[], fibernet?: boolean}>();
    // fibernet: from the Fibernet firmware notice; the window then fetches the newest Fibernet release
    const closeSessionForFirmware = async (fibernet: boolean = false) => {
        const ok = await ask({
            body: fibernet ?
                <>Playback and TR stop and all coils are disconnected. Then the firmware update window opens and
                    fetches the new Fibernet firmware. Nothing is written to a Fibernet or UD3 until you start the
                    update there.</> :
                <>Playback and TR stop and all coils are disconnected. Then the firmware update window opens.
                    Nothing is written to a UD3 until you start the update there.</>,
            confirmLabel: 'Close session',
            title: 'Close the session and update firmware?',
        });
        if (!ok) {
            return;
        }
        stopOutput();
        if (await disconnect(coils.filter((c) => c.connection !== ConnectionStatus.IDLE).map((c) => c.id))) {
            setFirmwareAfterClose({fibernet});
        }
    };
    // Recovery popup, "Try firmware recovery": the popup was the question. The same way out as above, and the
    // firmware update window opens with these coils set to "Already in the bootloader"
    const closeSessionForRecovery = async (states: FibernetCoilState[]) => {
        stopOutput();
        if (await disconnect(coils.filter((c) => c.connection !== ConnectionStatus.IDLE).map((c) => c.id))) {
            setFirmwareAfterClose({recover: states.map((state) => ({address: state.address, name: state.name}))});
        }
    };
    const fibernetCoils = coils.map((c) => ({connected: isConnected(c), id: c.id, name: coilName(c)}));
    const openFibernetTerminal = (coil: CoilID) => {
        openTab(coil);
        showFibernetTab(coil);
    };
    useEffect(() => {
        if (firmwareAfterClose && allIdle) {
            setFirmwareAfterClose(undefined);
            props.returnToConnect(true, firmwareAfterClose.recover, firmwareAfterClose.fibernet);
        }
    }, [firmwareAfterClose, allIdle]);
    const view = props.config.mainView;
    const standard = view === 'standard';
    // Standard view: a MIDI file's VMS presets are kept when they fit the loaded presets; otherwise (and for anything
    // that isn't a MIDI file) all tracks play the first preset ("plain square wave"). Live mode has its own presets.
    const forceDefault = standard && mode !== 'live' &&
        (media.type !== MediaFileType.midi || media.presetProblem !== undefined);
    useEffect(() => actions.setForcedProgram(forceDefault ? 0 : undefined), [forceDefault]);
    const clearInfo = () => setAlarms((old) => old.filter((a) => a.level !== 'info'));
    const clearAll = () => setAlarms([]);

    return <div
        className={'tt-control' + (standard ? ' tt-control-standard' : '') +
            (alarmsPinned && !standard ? ' tt-pin-left' : '') + (gaugesPinned && !standard ? ' tt-pin-right' : '')}
        ref={mainDiv}
    >
        <SetupAssistant
            coil={assistantCoil}
            coilName={coils.find((c) => c.id === assistantCoil) ? coilName(coils.find((c) => c.id === assistantCoil)) : ''}
            onHide={() => setAssistantCoil(undefined)}
            onMeasure={standard ? undefined : (coil) => {
                // The assistant hides (it keeps its edits) and the coil's Tune tab opens
                setAssistantCoil(undefined);
                openTab(coil);
                getTuneStore(coil).requestShow(true);
            }}
        />
        <Modal show={eepromOffer !== undefined && assistantCoil === undefined} onHide={() => setEepromOffer(undefined)}
            centered>
            <Modal.Header closeButton>
                <Modal.Title>EEPROM fault</Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {eepromOffer !== undefined && coilName(coils.find((c) => c.id === eepromOffer) ?? coils[0])} reports
                that the settings in its EEPROM were not complete or not valid at the last boot. After a firmware update
                that is normal: the new settings aren't saved yet and start at their defaults. Otherwise the stored
                settings may be corrupted. The setup assistant goes through the important settings and saves them
                again, which also clears the fault.
            </Modal.Body>
            <Modal.Footer>
                <button type={'button'} className={'btn btn-outline-secondary'}
                    onClick={() => setEepromOffer(undefined)}>Later</button>
                <button type={'button'} className={'btn btn-primary'} autoFocus onClick={() => {
                    setAssistantCoil(eepromOffer);
                    setEepromOffer(undefined);
                }}>Open the setup assistant</button>
            </Modal.Footer>
        </Modal>
        {closeNote && <div className={'tt-close-note'} role={'status'}>
            Show mode is on, so Teslaterm can't be closed. Hold the Show button to leave show mode first.
        </div>}
        {/* Full width above the side panels, so its buttons don't move when a panel is pinned */}
        <TopBar
            model={model}
            setMode={setMode}
            trRunning={trRunning}
            onEmergencyStop={emergencyStop}
            saveFlightLog={saveFlightLog}
            scriptName={scriptName}
            startScript={() => processIPC.send(IPC_CONSTANTS_TO_MAIN.script.startScript, undefined)}
            stopScript={() => processIPC.send(IPC_CONSTANTS_TO_MAIN.script.stopScript, undefined)}
            darkMode={props.config.darkMode}
            setDarkMode={props.setDarkMode}
            colorPalette={props.config.colorPalette || 'standard'}
            setColorPalette={props.setColorPalette}
            openShowOptions={() => setShowOptions(true)}
            disconnectAll={() => disconnect(
                coils.filter((c) => c.connection !== ConnectionStatus.IDLE).map((c) => c.id),
            )}
            backToConnect={allIdle ? () => props.returnToConnect() : undefined}
            view={view}
            setView={props.setView}
            alarmBell={standard && <AlarmBell model={model} alarms={alarms} clearInfo={clearInfo} clearAll={clearAll}/>}
        />
        {!standard && <AlarmSidebar
            model={model}
            alarms={alarms}
            clearInfo={clearInfo}
            clearAll={clearAll}
            pinned={alarmsPinned}
            setPinned={setAlarmsPinned}
        />}
        <div className={'tt-control-center'}>
            <VMSUploadBanner/>
            {allIdle && <div className={'tt-log-prompt tt-log-prompt-neutral'}>
                All coils are disconnected.
                <span className={'tt-spacer'}/>
                <button type={'button'} className={'btn btn-primary btn-sm'} onClick={() => props.returnToConnect()}>
                    Back to the connection screen
                </button>
            </div>}
            {standard && <StandardView model={model} trRunning={trRunning} ignoreCustomSettings={ignoreCustomSettings}/>}
            {!standard && <CoilTabs model={model} tab={tab}/>}
            <div className={'tt-tab-content'} hidden={standard}>
                {tab === 'play' && (mode !== 'tr' ?
                    <MusicPanel
                        model={model}
                        trackUI={trackUI}
                        setTrackUI={setTrackUI}
                        openVMSEditor={props.openVMSEditor}
                    /> :
                    <TRPanel model={model} targets={trTargets} setTargets={setTrTargets} trRunning={trRunning}/>)}
                {coils.map((coil) => <CoilPanel
                    key={coil.id}
                    model={model}
                    coil={coil}
                    visible={tab === coil.id}
                    eepromDirty={eepromDirty.has(coil.id)}
                    requestDisconnect={() => disconnect([coil.id])}
                    setEepromDirty={(dirty) => setEepromDirty((old) => {
                        const result = new Set(old);
                        if (dirty) {
                            result.add(coil.id);
                        } else {
                            result.delete(coil.id);
                        }
                        return result;
                    })}
                />)}
            </div>
            {!standard && <FaderBank model={model}/>}
            {flashText && <div className={'tt-flash'} role={'status'}>{flashText}</div>}
        </div>
        {!standard && <GaugeSidebar
            model={model}
            selected={gaugeCoil}
            setSelected={setGaugeCoil}
            pinned={gaugesPinned}
            setPinned={setGaugesPinned}
        />}
        <Toasts
            closeToast={makeToastRemover(setToasts)}
            toasts={getToasts(toasts, (c) => {
                const coil = coils.find((x) => x.id === c);
                return coil ? coilName(coil) : undefined;
            }).slice(-3)}
        >
            {/* Stay until answered; not during a show */}
            <AppUpdateNotice hidden={showMode}/>
            <FirmwareUpdateNotice
                hidden={showMode}
                log={(text) => log('info', text)}
                closeSessionAndUpdate={() => closeSessionForFirmware()}
            />
            <FirmwareUpdateNotice
                fibernet
                hidden={showMode}
                log={(text) => log('info', text)}
                closeSessionAndUpdate={() => closeSessionForFirmware(true)}
            />
            {/* A UD3 going silent matters during a show too */}
            <FibernetLostNotice coils={fibernetCoils} openTerminal={openFibernetTerminal}/>
        </Toasts>
        <ShowSettingsDialog
            visible={showOptions}
            darkMode={props.config.darkMode}
            close={() => setShowOptions(false)}
            globalShowSettings={props.config.showmodeOptions}
        />
        {confirmDialog}
        {!showMode && <FibernetRecoveryDialog
            coils={fibernetCoils}
            recover={closeSessionForRecovery}
            openTerminal={openFibernetTerminal}
        />}
        <VMSSyncDialog/>
        <Modal show={scriptRequest !== undefined} onHide={() => answerScript(false)}>
            {scriptRequest?.title && <Modal.Header><Modal.Title>{scriptRequest.title}</Modal.Title></Modal.Header>}
            <Modal.Body>{scriptRequest?.message}</Modal.Body>
            <Modal.Footer>
                <Button variant={'secondary'} onClick={() => answerScript(false)}>Abort script</Button>
                <Button variant={'primary'} onClick={() => answerScript(true)}>Confirm</Button>
            </Modal.Footer>
        </Modal>
    </div>;
}
