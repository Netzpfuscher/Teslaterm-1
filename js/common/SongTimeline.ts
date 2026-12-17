/** Timing and notes of the loaded MIDI song, for the track view (note lanes, bar ruler) and the transport */
export interface SongTimeline {
    durationMs: number;
    // Start of every bar in ms (index 0 = bar 1)
    bars: number[];
    // Tempo changes, sorted by time
    tempos: Array<{ms: number, bpm: number}>;
    // Notes per MIDI channel as a flat list: startMs, durationMs, note, velocity, startMs, ...
    notes: {[channel: number]: number[]};
    // Number of tracks of the file that use each MIDI channel (more than 1: they share one mixer track)
    trackCounts?: {[channel: number]: number};
    // Program changes after the start per MIDI channel, sorted (the one at the start is the track's preset dropdown)
    programs?: {[channel: number]: Array<{ms: number, program: number}>};
    // Channels whose pan (CC 10) changes during the song: every pan value with its time, sorted (the first one is the
    // pan at the start). Channels with one pan for the whole song aren't listed
    pans?: {[channel: number]: Array<{ms: number, pan: number}>};
    // Glide time changes (CC 5) after the start per MIDI channel, sorted (the one at the start is the track's glide
    // setting, like the program)
    glides?: {[channel: number]: Array<{ms: number, value: number}>};
    // SID songs: no tempo, `bars` are whole seconds and the ruler shows times instead of bar numbers
    timeBased?: boolean;
    // SID songs: per voice, one entry per note (same order as `notes`): 1 if the voice plays noise during it
    noisy?: {[channel: number]: number[]};
    // SID: the tune was still playing at the end of the scan (probably loops), so the real length is unknown
    openEnded?: boolean;
}

export const NOTE_FIELDS = 4;

/** Index of the last entry <= value in a sorted list (-1 if value is before the first) */
function lastAtOrBefore(sorted: number[], value: number) {
    let low = 0;
    let high = sorted.length - 1;
    let result = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (sorted[mid] <= value) {
            result = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return result;
}

/** The program a track has at a position from the file's program changes after the start; undefined before the first */
export function programChangeAt(timeline: SongTimeline | undefined, channel: number, ms: number) {
    const list = timeline?.programs?.[channel];
    if (!list) {
        return undefined;
    }
    let found: {ms: number, program: number} | undefined;
    for (const pc of list) {
        if (pc.ms <= ms) {
            found = pc;
        }
    }
    return found;
}

/** The file's glide time change (CC 5) in effect at a position, after the start; undefined before the first */
export function glideChangeAt(timeline: SongTimeline | undefined, channel: number, ms: number) {
    let found: {ms: number, value: number} | undefined;
    for (const change of timeline?.glides?.[channel] || []) {
        if (change.ms <= ms) {
            found = change;
        }
    }
    return found;
}

/** Bar number (1-based) at a time */
export function barAt(timeline: SongTimeline, ms: number) {
    return Math.max(0, lastAtOrBefore(timeline.bars, ms)) + 1;
}

export function bpmAt(timeline: SongTimeline, ms: number) {
    const index = lastAtOrBefore(timeline.tempos.map((t) => t.ms), ms);
    return timeline.tempos[Math.max(0, index)]?.bpm ?? 120;
}

/** Start time of a bar (1-based); past the last bar: the song's end */
export function barStartMs(timeline: SongTimeline, bar: number) {
    if (bar <= 1) {
        return 0;
    }
    return bar - 1 < timeline.bars.length ? timeline.bars[bar - 1] : timeline.durationMs;
}
