import {MediaFileType, PlayerActivity} from "../../common/MediaTypes";
import {getMixer} from "../connection/connection";
import {media_state} from "../media/media_player";
import {filePanAt} from "./midi_file";

/*
 * "Record pan" of a MIDI track: while the track is armed and the song plays, turning its pan (knob on the screen,
 * X-Touch encoder) is recorded instead of becoming the track's fixed pan. Punch-in: only the stretch where the pan was
 * moved is replaced. A second without a movement ends the stretch and the file's own pan takes over again. The
 * stretches go into the file (one undo step) once the song is stopped: the player plays the data it started with.
 */

// Without a movement for this long the recorded stretch ends (and the file's pan continues)
const PUNCH_OUT_MS = 1000;
// At most one recorded value per this many ms (the last value within it wins)
const MIN_POINT_MS = 50;

export interface PanStretch {
    channel: number;
    fromMs: number;
    toMs: number;
    points: Array<{ms: number, pan: number}>;
}

interface LiveStretch {
    points: Array<{ms: number, pan: number}>;
    lastAt: number;
    timer: ReturnType<typeof setTimeout>;
}

const armed = new Set<number>();
const live = new Map<number, LiveStretch>();
const finished: PanStretch[] = [];

export function armedPanChannels(): number[] {
    return [...armed].sort((a, b) => a - b);
}

export function setPanRecordArmed(channel: number, on: boolean) {
    if (on) {
        armed.add(channel);
    } else {
        armed.delete(channel);
        endStretch(channel);
    }
}

/** The armed tracks are forgotten (another song) */
export function clearPanRecording() {
    armed.clear();
    for (const stretch of live.values()) {
        clearTimeout(stretch.timer);
    }
    live.clear();
    finished.length = 0;
}

/**
 * The user moved a track's pan. True if it was recorded: then it is not saved as the track's fixed pan (it still
 * sounds right away).
 */
export function recordPan(channel: number, pan: number): boolean {
    if (!armed.has(channel) || media_state.type !== MediaFileType.midi ||
        media_state.state !== PlayerActivity.playing) {
        return false;
    }
    const ms = media_state.positionMs ?? 0;
    let stretch = live.get(channel);
    const last = stretch?.points[stretch.points.length - 1];
    if (stretch && last && ms < last.ms) {
        // The song jumped back: what came before is one stretch, this starts another
        endStretch(channel);
        stretch = undefined;
    }
    if (!stretch) {
        stretch = {lastAt: Date.now(), points: [], timer: undefined};
        live.set(channel, stretch);
    }
    const points = stretch.points;
    if (points.length > 0 && ms - points[points.length - 1].ms < MIN_POINT_MS) {
        points[points.length - 1].pan = pan;
    } else {
        points.push({ms, pan});
    }
    stretch.lastAt = Date.now();
    clearTimeout(stretch.timer);
    stretch.timer = setTimeout(() => endStretch(channel), PUNCH_OUT_MS);
    return true;
}

/** Ends a track's recorded stretch: it lasts as long as the pan was heard (up to the punch-out) */
function endStretch(channel: number) {
    const stretch = live.get(channel);
    if (!stretch) {
        return;
    }
    clearTimeout(stretch.timer);
    live.delete(channel);
    const last = stretch.points[stretch.points.length - 1];
    if (last) {
        const heldMs = Math.min(PUNCH_OUT_MS, Date.now() - stretch.lastAt);
        finished.push({channel, fromMs: stretch.points[0].ms, points: stretch.points, toMs: last.ms + heldMs + 1});
    }
    // The file's own pan again
    getMixer()?.releasePanOverride(channel, filePanAt(channel, media_state.positionMs ?? 0));
}

/** Recorded stretches to write into the file now that the song is stopped (taken: returned only once) */
export function takeFinishedPanStretches(): PanStretch[] {
    if (media_state.state !== PlayerActivity.idle) {
        return [];
    }
    for (const channel of [...live.keys()]) {
        endStretch(channel);
    }
    return finished.splice(0, finished.length);
}
