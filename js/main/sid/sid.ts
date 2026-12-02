import * as path from "path";
import {DroppedFile} from "../../common/IPCConstantsToMain";
import {MediaFileType, PlayerActivity, SynthType} from "../../common/MediaTypes";
import {SavedMixerState} from "../../common/UIConfig";
import {forEachCoil, forEachCoilAsync, getConnectedCoils, getMixer, getUD3Connection} from "../connection/connection";
import {ipcs} from "../ipc/IPCProvider";
import {checkAllTransientDisabled, isSID, LoadedMixerState, media_state} from "../media/media_player";
import * as microtime from "../microtime";
import {getActiveSIDConnection} from "./ISidConnection";
import {AbsoluteSIDFrame, ISidSource, SidFrame} from "./sid_api";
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

async function startPlayingSID() {
    await flushAllSID();
    forEachCoil((coil) => {
        const sidConnection = getActiveSIDConnection(coil);
        if (sidConnection) {
            sidConnection.onStart();
        }
    });
}

export function getFirstQueuedFrameAfter(afterMicrotime: number) {
    for (const frame of queuedFutureFrames) {
        if (frame.time > afterMicrotime) {
            return frame;
        }
    }
    return undefined;
}

export function shouldQueueSIDFrames() {
    return queuedFutureFrames.length < 10;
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
    await loadSidFile(media_state.currentFile);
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
    media_state.externalPositionMs = 0;
    setSongTimeline(undefined);
    if (extension === "dmp") {
        current_sid_source = new DumpSidSource(file.bytes);
        await media_state.loadFile(
            file, MediaFileType.sid_dmp, name, startPlayingSID, stopPlayingSID, adjustMixerSID,
        );
        requestSidTimeline(file, true, undefined);
    } else if (extension === "sid") {
        const subtune = chosenSubtune?.file === file.name ? chosenSubtune.subtune : undefined;
        const source_emulated = new EmulationSidSource(file.bytes, subtune);
        current_sid_source = source_emulated;
        await media_state.loadFile(
            file,
            MediaFileType.sid_emulated,
            source_emulated.sid_info.title,
            startPlayingSID,
            stopPlayingSID,
            adjustMixerSID,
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
    queuedFutureFrames = [];
    nextFrameTime = 0;
}

export function update() {
    updateAsync().catch(err => console.error("Ticking SID", err));
}

async function updateAsync() {
    if (queuedFutureFrames.length > 0) {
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
        media_state.externalPositionMs = Math.max(0, (microtime.now() - playStartMicro) / 1000);
        if (shouldQueueSIDFrames()) {
            for (let i = 0; i < 4 && !current_sid_source.isDone(); ++i) {
                queueSIDFrame(current_sid_source.next_frame());
            }
        }
        feedOfflineTwins();
        const totalFrames = current_sid_source.getTotalFrameCount();
        if (totalFrames) {
            const currentFrames = current_sid_source.getCurrentFrameCount();
            media_state.progress = Math.floor(100 * currentFrames / totalFrames);
            // SID frames are played at 50 Hz
            media_state.durationMs = totalFrames * 20;
        }
        if (current_sid_source.isDone()) {
            media_state.finishSong();
        }
        ipcs.misc.updateMediaInfo();
    }
}
