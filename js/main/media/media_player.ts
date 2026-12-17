import * as path from "path";
import {CoilID} from "../../common/constants";
import {DroppedFile} from "../../common/IPCConstantsToMain";
import {ChannelID, SidInfo, ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {MediaFileType, PlayerActivity} from "../../common/MediaTypes";
import {CoilMixerState, SavedMixerState} from "../../common/UIConfig";
import {
    findCoilByName,
    forEachCoilAsync,
    getCoilCommands, getMixer,
    getUD3Connection,
    hasUD3Connection, isMulticoil,
} from "../connection/connection";
import {getUD3State} from "../connection/telemetry/UD3State";
import {sleep} from "../../common/helper";
import {IPCCollection, ipcs, processIPC} from "../ipc/IPCProvider";
import {CommonMenuIPC} from "../ipc/Menu";
import {askAboutUnsavedSongSettings} from "../midi/MidiSettingsPrompt";
import {liveInputStopped} from "../midi/MidiComms";
import {
    clearMidiFile, currentMidiFile, guessMicrosecondsPerQuarter, loadMidiFile, warnPresetProblemOnce,
} from "../midi/midi_file";
import * as scripting from "../scripting";
import {clearSidFile, loadSidFile} from "../sid/sid";
import {songSettingsKey} from "./SongSettingsKey";
import {getDefaultVolumes, getUIConfig, overwriteStoredMixerState, setSongCue, setSongStop} from "../UIConfigHandler";
import {MixerState} from "./mixer/MixerState";

export function isSID(type: MediaFileType): boolean {
    return type === MediaFileType.sid_dmp || type === MediaFileType.sid_emulated;
}

function applyCoilMixerState(mixer: MixerState, coil: CoilID | undefined, state: CoilMixerState) {
    mixer.updateVolume({coil}, state.masterSetting, false);
    mixer.updateVolume({coil, channel: 'sidSpecial'}, state.sidSpecialSettings, false);
    state.channelSettings.forEach((settings, channel) => {
        if (settings !== undefined) {
            mixer.updateVolume({coil, channel}, settings, false);
        }
    });
}

// Live mode (MIDI input): its mixer settings are stored like a song's under this key; MIDI has 16 channels
export const LIVE_SETTINGS_KEY = 'live-midi-input';
const LIVE_CHANNELS = 16;

async function setSynthForAllCoils(type: MediaFileType) {
    await forEachCoilAsync(async (coil) => {
        if (hasUD3Connection(coil)) {
            await getUD3Connection(coil).setSynthByFiletype(type, false);
        }
    });
}

function applyMixerState(state: LoadedMixerState) {
    const mixer = getMixer();
    if (!mixer) { return; }
    mixer.resetBeforeSongLoad();
    mixer.setChannels(state.channels.map((c) => c.id));
    const channelNames = new Map<ChannelID, string>();
    const channelPrograms = new Map<ChannelID, number>();
    for (const channel of state.channels) {
        channelNames.set(channel.id, channel.name || `Channel ${channel.id}`);
    }
    mixer.setChannelNames(channelNames);
    mixer.setProgramsByVoice(channelPrograms);
    applyCoilMixerState(mixer, undefined, state.faders.masterSettings);
    for (const [coilName, settings] of Object.entries(state.faders.coilSettings)) {
        const coil = findCoilByName(coilName);
        if (coil !== undefined) {
            applyCoilMixerState(mixer, coil, settings);
        }
    }
    (state.faders.channelPans || []).forEach((pan, channel) => {
        if (typeof pan === 'number') {
            mixer.setPanForChannel(channel, pan, false);
        }
    });
    (state.faders.channelGlides || []).forEach((glide, channel) => {
        if (typeof glide === 'number') {
            mixer.setGlideForChannel(channel, glide, false);
        }
    });
    state.faders.channelPrograms.forEach((programName, channel) => {
        if (programName !== undefined) {
            const programID = getUIConfig().syncedConfig.midiPrograms.indexOf(programName);
            if (programID >= 0) {
                mixer.setProgramForChannel(channel, programID);
            }
        }
    });
    mixer.songSettingsApplied();
}

async function doPrecount() {
    const precountOptions = getUIConfig().syncedConfig.showmodeOptions.precount;
    if (!(isMulticoil() && precountOptions.enabled)) {
        return;
    }
    const delayMs = (() => {
        if (precountOptions.useMIDIQuarters && currentMidiFile) {
            const usPerQuarter = guessMicrosecondsPerQuarter(currentMidiFile);
            if (usPerQuarter) {
                return usPerQuarter / 1000;
            }
        }
        return precountOptions.delayMs;
    })();
    for (let i = 0; i < precountOptions.numBeats; ++i) {
        await forEachCoilAsync(async (coil) => {
            if (!hasUD3Connection(coil)) {
                return;
            }
            const ontime = precountOptions.ontimePercent / 100 * ipcs.sliders(coil).ontime;
            const volume = precountOptions.volumePercent * getMixer().getCoilVolumeMultiplier(coil);
            await getCoilCommands(coil).singlePulse(ontime, volume);
        });
        await sleep(delayMs);
    }
}

export interface LoadedMixerState {
    faders: SavedMixerState;
    channels: Array<{id: number, name?: string}>;
}

/** Pause and seek, for players that support them (MIDI and SID) */
export interface MediaControls {
    pause: () => any;
    resume: () => any;
    seek: (ms: number) => any;
    // Current position in ms
    position: () => number;
}

// Scrubbing while playing: the output pauses and continues this long after the last scrub step
const SCRUB_RESUME_DELAY_MS = 250;

export class PlayerState {
    private scrubResumeTimer: NodeJS.Timeout | undefined;

    public get currentFile(): DroppedFile | undefined {
        return this.currentFileInt;
    }

    public get type(): MediaFileType {
        return this.typeInt;
    }

    /** Live mode: MIDI from an input of this computer plays, songs don't (see setLive) */
    public get live(): boolean {
        return this.liveInt;
    }

    /** MIDI is what plays: a MIDI song is loaded, or Live mode */
    public get midiLike(): boolean {
        return this.typeInt === MediaFileType.midi || this.liveInt;
    }

    public get state(): PlayerActivity {
        return this.stateInt;
    }

    public get title(): string {
        return this.titleInt;
    }

    public progress: number;
    // Metadata of a .sid file (set by sid.ts)
    public sidInfo: SidInfo | undefined;
    // durationMs is only known to be at least this long (SID tunes that still play at the end of the preview scan)
    public durationOpenEnded = false;
    // Length of the loaded song, if known
    public durationMs: number | undefined;
    private currentFileInt: DroppedFile | undefined;
    private liveInt = false;
    // The loaded song's tracks and settings key, while Live mode has the mixer
    private songChannels: LoadedMixerState['channels'] = [];
    private songKey = '';
    private typeInt: MediaFileType;
    private startCallback: (() => Promise<void>) | undefined = undefined;
    private stopCallback: (() => void) | undefined = undefined;
    private titleInt: string | undefined;
    private stateInt: PlayerActivity = PlayerActivity.idle;
    private readonly listeners: Array<(state: PlayerActivity) => any> = [];
    private controls: MediaControls | undefined;
    // Position chosen while stopped: the next start begins there
    private startAtMs = 0;

    public get canPause() {
        return this.controls !== undefined;
    }

    public get canSeek() {
        return this.controls !== undefined;
    }

    /** Song position in ms (estimated from the progress for players without exact positions) */
    // Key of the loaded song's settings (MixerState, show bundles), see SongSettingsKey.ts
    public settingsKey: string = '';

    // Position reported by a player without controls (SID: time since the first frame)
    public externalPositionMs?: number;

    public get positionMs(): number | undefined {
        if (this.controls && this.state !== PlayerActivity.idle) {
            return this.controls.position();
        } else if (this.controls) {
            return this.startAtMs;
        }
        if (this.externalPositionMs !== undefined) {
            return this.state === PlayerActivity.idle ? 0 : this.externalPositionMs;
        }
        return this.durationMs !== undefined ? this.durationMs * this.progress / 100 : undefined;
    }

    /** Cue point of the loaded song (ms), only for songs that can jump (MIDI, SID). Loading and stopping go there. */
    public get cueMs(): number | undefined {
        if (!this.canSeek || !this.settingsKey) {
            return undefined;
        }
        const cue = getDefaultVolumes(this.settingsKey).cueMs;
        return cue !== undefined && (this.durationMs === undefined || cue < this.durationMs) ? cue : undefined;
    }

    /** Sets the cue point to the current position, or removes it (undefined) */
    public setCue(ms: number | undefined) {
        if (!this.canSeek || !this.settingsKey) {
            return;
        }
        setSongCue(this.settingsKey, ms);
        ipcs.misc.updateMediaInfo();
    }

    /** Stop point of the loaded song (ms): playback ends there as if the song were over. MIDI and SID. */
    public get stopMs(): number | undefined {
        if (this.type === MediaFileType.none || !this.settingsKey) {
            return undefined;
        }
        const stop = getDefaultVolumes(this.settingsKey).stopMs;
        return stop !== undefined && stop > 0 && (this.durationMs === undefined || stop < this.durationMs) ?
            stop : undefined;
    }

    /** Sets the stop point (at a position after the start), or removes it (undefined) */
    public setStopPoint(ms: number | undefined) {
        if (this.type === MediaFileType.none || !this.settingsKey || (ms !== undefined && ms <= 0)) {
            return;
        }
        setSongStop(this.settingsKey, ms);
        ipcs.misc.updateMediaInfo();
    }

    /** Called regularly: ends the song at its stop point */
    public checkStopPoint() {
        const stop = this.stopMs;
        if (stop !== undefined && this.state === PlayerActivity.playing && (this.positionMs ?? 0) >= stop) {
            this.finishSong();
        }
    }

    /**
     * The Stop button: stops playback and goes back to the cue point (if the song has one). While stopped: to the cue
     * point from anywhere else, from the cue point itself to the real start of the song.
     */
    public stopButton() {
        if (this.state !== PlayerActivity.idle) {
            this.stopPlaying();
        } else if (this.canSeek) {
            const cue = this.cueMs;
            this.seek(cue !== undefined && this.startAtMs !== cue ? cue : 0);
        }
    }

    /** Where the next start begins (MIDI: a position chosen while stopped) */
    public takeStartPosition() {
        const result = this.startAtMs;
        this.startAtMs = this.cueMs ?? 0;
        return result;
    }

    public constructor() {
        this.currentFileInt = undefined;
        this.typeInt = MediaFileType.none;
        this.progress = 0;
        this.titleInt = undefined;
    }

    /**
     * Live mode on or off. On: the song stops and the mixer gets the 16 MIDI channels of the input, with their own
     * saved settings (volume, routing, pan, forced programs); songs can't start. Off: the loaded song's mixer again.
     */
    public async setLive(on: boolean) {
        if (on === this.liveInt) {
            return;
        }
        if (on) {
            if (this.state !== PlayerActivity.idle) {
                this.stopPlaying();
            }
            this.liveInt = true;
            this.songKey = this.settingsKey;
            this.settingsKey = LIVE_SETTINGS_KEY;
            await setSynthForAllCoils(MediaFileType.midi);
            const channels = [...Array(LIVE_CHANNELS).keys()].map((id) => ({id, name: `Channel ${id + 1}`}));
            applyMixerState({channels, faders: structuredClone(getDefaultVolumes(LIVE_SETTINGS_KEY))});
            await getMixer()?.resendChannelState();
        } else {
            this.liveInt = false;
            this.settingsKey = this.songKey;
            liveInputStopped();
            if (this.typeInt !== undefined && this.typeInt !== MediaFileType.none) {
                await setSynthForAllCoils(this.typeInt);
                applyMixerState({channels: this.songChannels, faders: structuredClone(getDefaultVolumes(this.songKey))});
            } else {
                getMixer()?.resetBeforeSongLoad();
            }
        }
        ipcs.misc.updateMediaInfo();
    }

    public async loadFile(
        file: DroppedFile,
        type: MediaFileType,
        title: string,
        startCallback: () => Promise<void>,
        stopCallback: () => void,
        adjustMixerState: (baseState: SavedMixerState) => LoadedMixerState,
        durationMs?: number,
        controls?: MediaControls,
    ) {
        this.durationMs = durationMs;
        this.controls = controls;
        this.sidInfo = undefined;
        this.startAtMs = 0;
        this.titleInt = title;
        this.typeInt = type;
        this.currentFileInt = file;
        this.settingsKey = songSettingsKey(file);
        this.songKey = this.settingsKey;
        this.startCallback = startCallback;
        this.stopCallback = stopCallback;
        this.progress = 0;
        const prefix = type === MediaFileType.midi ? 'MIDI file: ' : "SID file: ";
        ipcs.menu.setMediaName(prefix + title);
        ipcs.misc.updateMediaInfo();
        await forEachCoilAsync(async (coil) => {
            if (hasUD3Connection(coil)) {
                await getUD3Connection(coil).setSynthByFiletype(type, false);
            }
        });
        const mixerBaseState = structuredClone(getDefaultVolumes(this.settingsKey));
        const loadedState = adjustMixerState(mixerBaseState);
        this.songChannels = loadedState.channels;
        if (this.liveInt) {
            // Live mode keeps the mixer; the song's settings apply when Live mode ends
            this.settingsKey = LIVE_SETTINGS_KEY;
            overwriteStoredMixerState(this.songKey, loadedState.faders);
            ipcs.misc.updateMediaInfo();
            return;
        }
        applyMixerState(loadedState);
        overwriteStoredMixerState(this.settingsKey, loadedState.faders);
        this.goToCue();
    }

    public async startPlaying(): Promise<void> {
        if (this.liveInt) {
            ipcs.misc.openGenericToast('Media', 'Live mode: switch to Music mode to play songs', ToastSeverity.info,
                'media');
            return;
        }
        if (this.currentFile === null) {
            ipcs.misc.openGenericToast(
                "Media", "Please select a media file using drag&drop", ToastSeverity.info, "media",
            );
            return;
        }
        if (this.state === PlayerActivity.paused && this.controls) {
            this.controls.resume();
            this.setState(PlayerActivity.playing);
            ipcs.misc.updateMediaInfo();
            return;
        }
        if (this.state !== PlayerActivity.idle) {
            ipcs.misc.openGenericToast(
                "Media",
                "A media file is currently playing, stop it before starting it again",
                ToastSeverity.info,
                "media",
            );
            return;
        }
        if (this.type === MediaFileType.midi) {
            warnPresetProblemOnce();
        }
        await doPrecount();
        await this.startCallback();
        this.setState(PlayerActivity.playing);
    }

    /**
     * A scrub step (X-Touch jog wheel): like seek, but while playing the output pauses and only continues
     * SCRUB_RESUME_DELAY_MS after the last step, so the song doesn't burst out at every step.
     */
    public scrub(ms: number): void {
        if (this.state !== PlayerActivity.playing || !this.controls) {
            this.seek(ms);
            return;
        }
        if (this.scrubResumeTimer) {
            clearTimeout(this.scrubResumeTimer);
        } else {
            this.controls.pause();
        }
        this.seek(ms);
        this.scrubResumeTimer = setTimeout(() => {
            this.scrubResumeTimer = undefined;
            if (this.state === PlayerActivity.playing && this.controls) {
                this.controls.resume();
            }
        }, SCRUB_RESUME_DELAY_MS);
    }

    private endScrub() {
        if (this.scrubResumeTimer) {
            clearTimeout(this.scrubResumeTimer);
            this.scrubResumeTimer = undefined;
        }
    }

    public stopPlaying(): void {
        this.endScrub();
        if (this.currentFile === null || this.state === PlayerActivity.idle) {
            ipcs.misc.openGenericToast("Media", "No media file is currently playing", ToastSeverity.info, "media");
            return;
        }
        this.stopCallback();
        this.setState(PlayerActivity.idle);
        this.goToCue();
        ipcs.misc.updateMediaInfo();
        scripting.onMediaStopped();
    }

    /** Stops the output but keeps the position; Play continues from there */
    public pausePlaying(): void {
        if (this.state === PlayerActivity.playing && this.controls) {
            if (this.scrubResumeTimer) {
                // Already paused for scrubbing
                this.endScrub();
            } else {
                this.controls.pause();
            }
            this.setState(PlayerActivity.paused);
            ipcs.misc.updateMediaInfo();
        }
    }

    /** Jumps to a position: right away while playing or paused, or as the start position while stopped */
    public seek(ms: number): void {
        if (!this.controls || this.durationMs === undefined) {
            return;
        }
        const target = Math.max(0, Math.min(this.durationMs, ms));
        if (this.state === PlayerActivity.idle) {
            this.startAtMs = target;
        } else {
            this.controls.seek(target);
        }
        this.progress = this.durationMs > 0 ? 100 * target / this.durationMs : 0;
        ipcs.misc.updateMediaInfo();
    }

    /** Called by the players when the song reached its end (as opposed to being stopped by the user) */
    public finishSong(): void {
        if (this.state !== PlayerActivity.idle) {
            this.stopPlaying();
        }
        songFinishedHandler?.();
    }

    public addUpdateCallback(mediaUpdateCallback: (state: PlayerActivity) => any) {
        this.listeners.push(mediaUpdateCallback);

    }

    public removeUpdateCallback(mediaUpdateCallback: (state: PlayerActivity) => any) {
        const index = this.listeners.indexOf(mediaUpdateCallback);
        this.listeners[index] = this.listeners[this.listeners.length - 1];
        this.listeners.pop();
    }

    // Stopped: the next start begins at the cue point (or the start)
    private goToCue() {
        const cue = this.cueMs ?? 0;
        this.startAtMs = cue;
        this.progress = this.durationMs ? 100 * cue / this.durationMs : 0;
    }

    private setState(state: PlayerActivity) {
        this.stateInt = state;
        this.listeners.forEach((cb) => cb(state));
    }
}


export let media_state = new PlayerState();

let songFinishedHandler: (() => any) | undefined;

/** The playlist uses this to load or play the next song */
export function setSongFinishedHandler(handler: (() => any) | undefined) {
    songFinishedHandler = handler;
}

export function resetMediaPlayer() {
    media_state = new PlayerState();
    ipcs.misc.updateMediaInfo();
    ipcs.menu.setMediaName(CommonMenuIPC.INITIAL_MEDIA_TITLE);
}

const lastTimeoutReset: Map<CoilID, number> = new Map<CoilID, number>();

export async function checkTransientDisabled(coil: CoilID) {
    if (getUD3State(coil).transientActive) {
        const currTime = new Date().getTime();
        if (!lastTimeoutReset.has(coil) || currTime - lastTimeoutReset.get(coil) > 500) {
            await getCoilCommands(coil).setTransientEnabled(false);
            lastTimeoutReset.set(coil, currTime);
        }
    }
}

export async function checkAllTransientDisabled() {
    await forEachCoilAsync(checkTransientDisabled);
}

export function isMediaFile(filename: string): boolean {
    const extension = path.extname(filename).substring(1).toLowerCase();
    return extension === "mid" || extension === "sid" || extension === "dmp";
}

export async function loadMediaFile(file: DroppedFile): Promise<void> {
    // The settings of the song loaded so far: save them into its file? (asked, doesn't hold up loading)
    askAboutUnsavedSongSettings();
    if (media_state.state === PlayerActivity.playing) {
        media_state.stopPlaying();
    }
    const extension = path.extname(file.name).substring(1).toLowerCase();
    clearSidFile();
    clearMidiFile();
    media_state.externalPositionMs = undefined;
    media_state.durationOpenEnded = false;
    if (extension === "mid") {
        await loadMidiFile(file);
    } else if (extension === "dmp" || extension === "sid") {
        await loadSidFile(file);
    } else {
        ipcs.misc.openGenericToast('Media', "Unknown extension: " + extension, ToastSeverity.warning, 'unknown-extension');
    }
}
