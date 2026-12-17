import * as path from "path";
import {DroppedFile} from "../../common/IPCConstantsToMain";
import {MediaFileType, PlayerActivity, SynthType} from "../../common/MediaTypes";
import {SavedMixerState} from "../../common/UIConfig";
import {forEachCoil, forEachCoilAsync, getConnectedCoils, getMixer, getUD3Connection} from "../connection/connection";
import {ipcs} from "../ipc/IPCProvider";
import {checkAllTransientDisabled, isSID, LoadedMixerState, MediaControls, media_state} from "../media/media_player";
import * as microtime from "../microtime";
import {getActiveSIDConnection} from "./ISidConnection";
import {AbsoluteSIDFrame, FRAME_LENGTH, ISidSource, SidFrame} from "./sid_api";
import {DumpSidSource} from "./sid_dump";
import {EmulationSidSource} from "./sid_emulated";
import {sidTimeline} from "./SidPreview";
import {sidSongLength} from "./SongLengths";
import {getOfflineSimulatedCoils, routeSidFrameForPreview} from "../preview/PreviewState";
import {CoilID} from "../../common/constants";
import {setSongTimeline} from "../midi/midi_file";
import {clearSidLevels, onSidFrame} from "../media/mixer/ChannelLevels";

let current_sid_source: ISidSource | undefined = undefined;
let queuedFutureFrames: AbsoluteSIDFrame[] = [];
let nextFrameTime = 0;

/*
 * Pause and seek for SID songs: a dump jumps to the frame; an emulated tune gets a new emulator that is run to the
 * position without output (a few minutes of song take well under 200 ms). Before the frames at the new position a
 * silent frame (gates off, volume 0) goes out, so the notes held there start again with their gate.
 */

// What the loaded song is made of, to build its source again at another position
let loadedSong: {bytes: number[], dump: boolean, subtune?: number} | undefined;
// Song position (ms) of the first frame of the current run
let runStartMs = 0;
// Paused there (ms)
let pausedAtMs: number | undefined;
// A jump that is being prepared (its target), and a counter that cancels older ones
let pendingMs: number | undefined;
let restartRequest = 0;
// Fast-forwarding an emulated tune: let the main process do other work after this many frames
const FAST_FORWARD_CHUNK = 2000;

function sidPosition() {
    if (pausedAtMs !== undefined) {
        return pausedAtMs;
    } else if (pendingMs !== undefined) {
        return pendingMs;
    }
    return runStartMs + Math.max(0, (microtime.now() - playStartMicro) / 1000);
}

/** A source of the loaded song that continues at a position (rounded to a frame) */
async function sourceAt(ms: number, stillWanted: () => boolean):
    Promise<{source: ISidSource, startMs: number} | undefined> {
    const song = loadedSong;
    if (!song) {
        return undefined;
    }
    if (song.dump) {
        const dump = new DumpSidSource(song.bytes);
        const frame = Math.round(ms / 20);
        dump.seekFrame(frame);
        return {source: dump, startMs: dump.getCurrentFrameCount() * 20};
    }
    const emulated = new EmulationSidSource(song.bytes, song.subtune);
    const frameMs = 1000 / emulated.sid_info.timing.framerate;
    const frames = Math.max(0, Math.round(ms / frameMs));
    for (let i = 0; i < frames; ++i) {
        emulated.next_frame();
        if (i % FAST_FORWARD_CHUNK === FAST_FORWARD_CHUNK - 1) {
            await new Promise((resolve) => setImmediate(resolve));
            if (!stillWanted()) {
                return undefined;
            }
        }
    }
    return {source: emulated, startMs: frames * frameMs};
}

/** Ends the SID output where it is: the queued frames are dropped and a silent frame (gates off, volume 0) follows */
async function silenceSID() {
    await flushAllSID();
    queueSIDFrame(new SidFrame(new Array(FRAME_LENGTH).fill(0), 20e3));
    // The song's frames start after the silent one
    playStartMicro = nextFrameTime;
}

function sidConnectionsStart() {
    forEachCoil((coil) => getActiveSIDConnection(coil)?.onStart());
}

/** Plays on from a song position (seek while playing, resume) */
async function playFrom(ms: number) {
    const request = ++restartRequest;
    pendingMs = ms;
    // No frames from the old position meanwhile
    current_sid_source = undefined;
    const at = await sourceAt(ms, () => request === restartRequest);
    if (!at || request !== restartRequest) {
        return;
    }
    await silenceSID();
    runStartMs = at.startMs;
    pendingMs = undefined;
    current_sid_source = at.source;
    sidConnectionsStart();
}

const sidControls: MediaControls = {
    pause: () => {
        pausedAtMs = sidPosition();
        pendingMs = undefined;
        ++restartRequest;
        silenceSID().catch((e) => console.error('Pausing SID', e));
    },
    position: sidPosition,
    resume: () => {
        const at = pausedAtMs ?? 0;
        pausedAtMs = undefined;
        playFrom(at).catch((e) => console.error('Resuming SID', e));
    },
    seek: (ms: number) => {
        if (pausedAtMs !== undefined) {
            // Paused: continues there
            pausedAtMs = ms;
        } else {
            playFrom(ms).catch((e) => console.error('SID seek', e));
        }
    },
};

async function startPlayingSID() {
    const startAt = media_state.takeStartPosition();
    pausedAtMs = undefined;
    if (startAt > 0) {
        await playFrom(startAt);
        return;
    }
    ++restartRequest;
    pendingMs = undefined;
    runStartMs = 0;
    await flushAllSID();
    sidConnectionsStart();
}

export function getFirstQueuedFrameAfter(afterMicrotime: number) {
    for (const frame of queuedFutureFrames) {
        if (frame.time > afterMicrotime) {
            return frame;
        }
    }
    return undefined;
}

/*
 * How far ahead SID frames are made. A song file is played 20 frames (0.4 s at 50 Hz) ahead, so the UD3 can play on
 * through a short stall of the link (a lost frame that has to be sent again) instead of running dry. That is the
 * longest stall it bridges: frames that are due before they could be sent are dropped (MinConnection).
 * Pause, stop and seek don't wait for these frames (they flush them on the PC and on the UD3), fader commands are
 * not queued behind them. It stays below what the UD3 holds without asking to wait (its queue has 64 frames and it
 * sends "stop" when fewer than 30 are free) and below the 0.5 s UD3FormattedConnection sends ahead at most.
 * Network SID clients (NetworkSIDServer) keep the old 10 frames: their own player paces them by this.
 */
const FILE_LOOKAHEAD_FRAMES = 20;
const NETWORK_LOOKAHEAD_FRAMES = 10;

export function shouldQueueSIDFrames() {
    return queuedFutureFrames.length < NETWORK_LOOKAHEAD_FRAMES;
}

export function queueSIDFrame(frame: SidFrame) {
    queuedFutureFrames.push({data: frame.data, time: nextFrameTime});
    nextFrameTime += frame.delayMicrosecond;
}

// microtime of the first frame of the current playback (for the play position)
let playStartMicro = 0;

// Offline simulated coils: the time of the last frame passed to each one's twin
const offlineTwinCursors = new Map<CoilID, number>();

/** Coils that are simulated while offline have no connection ticking for them: their twins get the frames here */
function feedOfflineTwins() {
    for (const coil of getOfflineSimulatedCoils()) {
        let cursor = offlineTwinCursors.get(coil) ?? 0;
        for (let frame = getFirstQueuedFrameAfter(cursor); frame; frame = getFirstQueuedFrameAfter(cursor)) {
            routeSidFrameForPreview(coil, frame.data, frame.time);
            cursor = frame.time;
        }
        offlineTwinCursors.set(coil, cursor);
    }
}

export async function flushAllSID() {
    queuedFutureFrames = [];
    nextFrameTime = microtime.now() + 50e3;
    playStartMicro = nextFrameTime;
    offlineTwinCursors.clear();
    clearSidLevels();
    await forEachCoilAsync(async (coil) => {
        await getActiveSIDConnection(coil)?.flush();
    });
}

async function stopPlayingSID() {
    // Silent right away (also the twins of coils in preview), then the song is loaded again at its start
    ++restartRequest;
    await silenceSID();
    // A paused SID that is stopped because another song (e.g. a MIDI file) is being loaded: nothing to reload
    const file = media_state.currentFile;
    const extension = file ? path.extname(file.name).substring(1).toLowerCase() : '';
    if (extension === 'sid' || extension === 'dmp') {
        await loadSidFile(file);
    }
}

function adjustMixerSID(baseState: SavedMixerState): LoadedMixerState {
    const channel = (i) => ({id: i});
    return {
        channels: [channel(0), channel(1), channel(2)],
        faders: baseState,
    };
}

/** Builds the note view of the song in the background (cached after the first time) */
function requestSidTimeline(file: DroppedFile, dump: boolean, subtune: number | undefined) {
    (async () => {
        // .sid files have no length of their own: from the HVSC song length database if set up, else from the scan
        const known = dump ? undefined : await sidSongLength(file.bytes, subtune ?? 0);
        if (known !== undefined && media_state.currentFile === file) {
            media_state.durationMs = known;
            media_state.durationOpenEnded = false;
            ipcs.misc.updateMediaInfo();
        }
        const timeline = await sidTimeline(file.bytes, dump, subtune, known);
        if (timeline && media_state.currentFile === file) {
            setSongTimeline(timeline);
            if (!dump && known === undefined) {
                media_state.durationMs = timeline.durationMs;
                media_state.durationOpenEnded = !!timeline.openEnded;
                ipcs.misc.updateMediaInfo();
            }
        }
    })().catch((e) => console.error('Building the SID preview', e));
}

export async function loadSidFile(file: DroppedFile) {
    const extension = path.extname(file.name).substring(1).toLowerCase();
    const name = path.basename(file.name);
    media_state.externalPositionMs = undefined;
    setSongTimeline(undefined);
    ++restartRequest;
    pausedAtMs = undefined;
    pendingMs = undefined;
    runStartMs = 0;
    if (extension === "dmp") {
        const dump = new DumpSidSource(file.bytes);
        current_sid_source = dump;
        loadedSong = {bytes: file.bytes, dump: true};
        await media_state.loadFile(
            file, MediaFileType.sid_dmp, name, startPlayingSID, stopPlayingSID, adjustMixerSID,
            // SID frames are played at 50 Hz
            dump.getTotalFrameCount() * 20, sidControls,
        );
        requestSidTimeline(file, true, undefined);
    } else if (extension === "sid") {
        const subtune = chosenSubtune?.file === file.name ? chosenSubtune.subtune : undefined;
        const source_emulated = new EmulationSidSource(file.bytes, subtune);
        current_sid_source = source_emulated;
        loadedSong = {bytes: file.bytes, dump: false, subtune: source_emulated.currentSubtune};
        await media_state.loadFile(
            file,
            MediaFileType.sid_emulated,
            source_emulated.sid_info.title,
            startPlayingSID,
            stopPlayingSID,
            adjustMixerSID,
            // The length comes later (song length database or the note scan)
            undefined,
            sidControls,
        );
        const info = source_emulated.sid_info;
        media_state.sidInfo = {
            author: info.author,
            released: info.info,
            songs: info.songs,
            subtune: source_emulated.currentSubtune,
        };
        ipcs.misc.updateMediaInfo();
        requestSidTimeline(file, false, source_emulated.currentSubtune);
    } else {
        throw new Error("Unknown extension " + extension);
    }
}

// Subtune chosen for a .sid file (0-based); kept when the file is loaded again after Stop
let chosenSubtune: {file: string, subtune: number} | undefined;

/** Switches the loaded .sid file to another subtune (stops it if it is playing) */
export async function setSidSubtune(subtune: number) {
    if (!(current_sid_source instanceof EmulationSidSource) || !media_state.currentFile) {
        return;
    }
    chosenSubtune = {file: media_state.currentFile.name, subtune};
    if (media_state.state !== PlayerActivity.idle) {
        // Stopping loads the file again, with the chosen subtune
        media_state.stopPlaying();
    } else {
        await loadSidFile(media_state.currentFile);
    }
}

export function clearSidFile() {
    current_sid_source = undefined;
    loadedSong = undefined;
    ++restartRequest;
    queuedFutureFrames = [];
    nextFrameTime = 0;
}

export function update() {
    updateAsync().catch(err => console.error("Ticking SID", err));
}

async function updateAsync() {
    if (queuedFutureFrames.length > 0) {
        // Also while paused or stopping: the silent frame must reach them too
        feedOfflineTwins();
        await Promise.all([
            checkAllTransientDisabled(),
            ...getConnectedCoils().map((id) => getUD3Connection(id).setSynth(SynthType.SID, true)),
        ]);
        const now = microtime.now();
        while (queuedFutureFrames.length > 0 && queuedFutureFrames[0].time < now) {
            // Played now: for the track level meters
            const played = queuedFutureFrames.shift();
            onSidFrame(played.data, played.time);
        }
    }
    if (current_sid_source && media_state.state === PlayerActivity.playing && isSID(media_state.type)) {
        if (queuedFutureFrames.length < FILE_LOOKAHEAD_FRAMES) {
            for (let i = 0; i < 4 && !current_sid_source.isDone(); ++i) {
                queueSIDFrame(current_sid_source.next_frame());
            }
        }
        const totalFrames = current_sid_source.getTotalFrameCount();
        if (totalFrames) {
            const currentFrames = current_sid_source.getCurrentFrameCount();
            media_state.progress = Math.floor(100 * currentFrames / totalFrames);
        }
        if (current_sid_source.isDone()) {
            media_state.finishSong();
        }
        ipcs.misc.updateMediaInfo();
    }
}
