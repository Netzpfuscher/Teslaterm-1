import {MidiData, MidiEvent} from "midi-file";
import {GLIDE_CC_KEY} from "../../common/Glide";

/*
 * Edits of one MIDI channel ("track" on the screen) in a whole file. They work on absolute times; every track of the
 * file is searched, since a channel can be spread over several tracks.
 */

interface Placed {
    tick: number;
    event: MidiEvent;
}

/** A note with where its on and off events are (track, index in the absolute list) */
interface Note {
    track: number;
    start: number;
    end: number;
    note: number;
    velocity: number;
    on: Placed;
    off?: Placed;
}

function toAbsolute(track: MidiEvent[]): Placed[] {
    let tick = 0;
    return track.map((event) => {
        tick += event.deltaTime;
        return {event, tick};
    });
}

function isAnyNoteOff(event: MidiEvent) {
    return event.type === 'noteOff' || (event.type === 'noteOn' && event.velocity === 0);
}

function fromAbsolute(placed: Placed[]): MidiEvent[] {
    // Stable sort: events at the same tick keep their order, except that note offs come first (a note shortened to
    // where the next one starts must end before that one starts, also with the same pitch)
    const sorted = placed.map((p, i) => ({...p, i})).sort((a, b) => a.tick - b.tick ||
        Number(isAnyNoteOff(b.event)) - Number(isAnyNoteOff(a.event)) || a.i - b.i);
    let last = 0;
    return sorted.map((p) => {
        const event = {...p.event, deltaTime: p.tick - last};
        last = p.tick;
        return event;
    });
}

function isNoteOn(event: MidiEvent, channel: number) {
    return event.type === 'noteOn' && event.channel === channel && event.velocity > 0;
}

function isNoteOff(event: MidiEvent, channel: number) {
    return (event.type === 'noteOff' || event.type === 'noteOn') && event.channel === channel &&
        (event.type === 'noteOff' || event.velocity === 0);
}

/** The notes of a channel, with their events (absolute lists per track are returned for rebuilding) */
function collectNotes(data: MidiData, channel: number) {
    const tracks = data.tracks.map(toAbsolute);
    const notes: Note[] = [];
    tracks.forEach((track, trackIndex) => {
        const open = new Map<number, Note[]>();
        for (const placed of track) {
            const event = placed.event;
            if (isNoteOn(event, channel) && event.type === 'noteOn') {
                const note: Note = {
                    end: Number.POSITIVE_INFINITY, note: event.noteNumber, on: placed, start: placed.tick,
                    track: trackIndex, velocity: event.velocity,
                };
                notes.push(note);
                const list = open.get(event.noteNumber) ?? [];
                list.push(note);
                open.set(event.noteNumber, list);
            } else if (isNoteOff(event, channel) && (event.type === 'noteOff' || event.type === 'noteOn')) {
                const note = open.get(event.noteNumber)?.shift();
                if (note) {
                    note.end = placed.tick;
                    note.off = placed;
                }
            }
        }
        // Notes that never end: until the end of their track
        const trackEnd = track.length > 0 ? track[track.length - 1].tick : 0;
        for (const list of open.values()) {
            list.forEach((note) => note.end = trackEnd);
        }
    });
    // By start, then lowest first (limitVoices drops the lowest notes of a chord first)
    notes.sort((a, b) => a.start - b.start || a.note - b.note);
    return {notes, tracks};
}

function rebuild(data: MidiData, tracks: Placed[][]) {
    data.tracks = tracks.map(fromAbsolute);
}

/** Removes notes (their on and off events) */
function removeNotes(tracks: Placed[][], remove: Note[]) {
    const gone = new Set<Placed>();
    for (const note of remove) {
        gone.add(note.on);
        if (note.off) {
            gone.add(note.off);
        }
    }
    return tracks.map((track) => track.filter((p) => !gone.has(p)));
}

/** Moves all notes of a channel by semitones (notes that would leave 0..127 are kept at the edge) */
export function transposeChannel(data: MidiData, channel: number, semitones: number) {
    for (const track of data.tracks) {
        for (const event of track) {
            if ((event.type === 'noteOn' || event.type === 'noteOff') && event.channel === channel) {
                event.noteNumber = Math.max(0, Math.min(127, event.noteNumber + semitones));
            }
        }
    }
}

/**
 * Chords become single notes: notes starting together (within a 32nd) form a chord, of which only the highest
 * (usually the melody) or the lowest (the bass) stays.
 */
export function simplifyChords(data: MidiData, channel: number, keep: 'highest' | 'lowest') {
    const {notes, tracks} = collectNotes(data, channel);
    const window = Math.max(1, Math.round((data.header.ticksPerBeat || 120) / 8));
    const remove: Note[] = [];
    let i = 0;
    while (i < notes.length) {
        const chord = [notes[i]];
        let j = i + 1;
        while (j < notes.length && notes[j].start - notes[i].start <= window) {
            chord.push(notes[j++]);
        }
        if (chord.length > 1) {
            const kept = chord.reduce((best, n) => keep === 'highest' ? (n.note > best.note ? n : best) :
                (n.note < best.note ? n : best));
            remove.push(...chord.filter((n) => n !== kept));
        }
        i = j;
    }
    rebuild(data, removeNotes(tracks, remove));
    return remove.length;
}

/**
 * At most `voices` notes at once: when another note starts, the one that has been playing longest ends there (as an
 * instrument with that many voices would do).
 */
export function limitVoices(data: MidiData, channel: number, voices: number) {
    const {notes, tracks} = collectNotes(data, channel);
    const sounding: Note[] = [];
    let shortened = 0;
    const remove: Note[] = [];
    for (const note of notes) {
        // Notes that ended by now
        for (let k = sounding.length - 1; k >= 0; --k) {
            if (sounding[k].end <= note.start) {
                sounding.splice(k, 1);
            }
        }
        while (sounding.length >= voices) {
            const oldest = sounding.shift();
            if (oldest.start === note.start) {
                // Started together: it doesn't get to sound at all
                remove.push(oldest);
            } else if (oldest.off) {
                oldest.off.tick = note.start;
                oldest.end = note.start;
            } else {
                // No off event: add one
                const off: Placed = {
                    event: {channel, deltaTime: 0, noteNumber: oldest.note, type: 'noteOff', velocity: 0},
                    tick: note.start,
                };
                tracks[oldest.track].push(off);
                oldest.off = off;
                oldest.end = note.start;
            }
            ++shortened;
        }
        sounding.push(note);
    }
    rebuild(data, removeNotes(tracks, remove));
    return shortened;
}

/** Program changes of a channel after the start (the one at the start is the track's sound preset dropdown) */
export function laterProgramChanges(data: MidiData, channel: number) {
    const result: Array<{tick: number, program: number}> = [];
    for (const track of data.tracks) {
        for (const placed of toAbsolute(track)) {
            if (placed.event.type === 'programChange' && placed.event.channel === channel && placed.tick > 0) {
                result.push({program: placed.event.programNumber, tick: placed.tick});
            }
        }
    }
    return result.sort((a, b) => a.tick - b.tick);
}

/** Adds a program change (or changes the one at that tick) */
export function setProgramChangeAt(data: MidiData, channel: number, tick: number, program: number) {
    for (const track of data.tracks) {
        for (const placed of toAbsolute(track)) {
            if (placed.event.type === 'programChange' && placed.event.channel === channel && placed.tick === tick) {
                placed.event.programNumber = program;
                return;
            }
        }
    }
    // Into the track that has most of the channel's events
    const counts = data.tracks.map((t) => t.filter((e) => 'channel' in e && e.channel === channel).length);
    const target = counts.indexOf(Math.max(...counts));
    const tracks = data.tracks.map(toAbsolute);
    tracks[Math.max(0, target)].push({
        event: {channel, deltaTime: 0, programNumber: program, type: 'programChange'},
        tick,
    });
    rebuild(data, tracks);
}

/**
 * Gives every program change of the file the program `programFor` picks for its channel; no event is added, removed or
 * moved (so the running player can take the edit). Returns how many program changes got another program.
 */
export function setAllPrograms(data: MidiData, programFor: (channel: number) => number) {
    let changed = 0;
    for (const track of data.tracks) {
        for (const event of track) {
            if (event.type === 'programChange' && event.programNumber !== programFor(event.channel)) {
                event.programNumber = programFor(event.channel);
                ++changed;
            }
        }
    }
    return changed;
}

/** Changes the glide time (CC 5) at that tick, or adds one there (like setProgramChangeAt) */
export function setGlideAt(data: MidiData, channel: number, tick: number, value: number) {
    const cc = Math.max(0, Math.min(127, Math.round(value)));
    for (const track of data.tracks) {
        for (const placed of toAbsolute(track)) {
            if (placed.event.type === 'controller' && placed.event.channel === channel &&
                placed.event.controllerType === GLIDE_CC_KEY && placed.tick === tick) {
                placed.event.value = cc;
                return;
            }
        }
    }
    // Into the track that has most of the channel's events
    const counts = data.tracks.map((t) => t.filter((e) => 'channel' in e && e.channel === channel).length);
    const target = counts.indexOf(Math.max(...counts));
    const tracks = data.tracks.map(toAbsolute);
    tracks[Math.max(0, target)].push({
        event: {channel, controllerType: GLIDE_CC_KEY, deltaTime: 0, type: 'controller', value: cc},
        tick,
    });
    rebuild(data, tracks);
}

/**
 * Replaces the pan (CC 10) of a channel from fromTick to toTick by `points` (ticks inside that range). After toTick the
 * pan that was there before continues (punch-in): it is set again at toTick. Returns the number of pan values written.
 */
export function replacePanRange(data: MidiData, channel: number, fromTick: number, toTick: number,
                                points: Array<{tick: number, pan: number}>): number {
    const isPan = (e: MidiEvent) => e.type === 'controller' && e.channel === channel && e.controllerType === 10;
    const tracks = data.tracks.map(toAbsolute);
    // The pan in effect at the end of the range before the edit (undefined: the file never sets one there)
    let panAtEnd: number | undefined;
    let panAtEndTick = -1;
    for (const track of tracks) {
        for (const p of track) {
            if (isPan(p.event) && p.tick <= toTick && p.tick >= panAtEndTick && p.event.type === 'controller') {
                panAtEnd = p.event.value;
                panAtEndTick = p.tick;
            }
        }
    }
    const kept = tracks.map((track) => track.filter((p) => !(isPan(p.event) && p.tick >= fromTick && p.tick <= toTick)));
    // Into the track that has most of the channel's events
    const counts = kept.map((t) => t.filter((p) => 'channel' in p.event && p.event.channel === channel).length);
    const target = kept[Math.max(0, counts.indexOf(Math.max(...counts)))];
    const add = (tick: number, pan: number) => target.push({
        event: {channel, controllerType: 10, deltaTime: 0, type: 'controller', value: Math.max(0, Math.min(127, pan))},
        tick,
    });
    const inside = points.filter((p) => p.tick >= fromTick && p.tick < toTick).sort((a, b) => a.tick - b.tick);
    inside.forEach((p) => add(p.tick, p.pan));
    const lastWritten = inside[inside.length - 1]?.pan;
    const restore = panAtEnd ?? 64;
    if (lastWritten !== undefined && lastWritten !== restore) {
        add(toTick, restore);
    }
    rebuild(data, kept);
    return inside.length;
}

/**
 * Removes a channel: all its events in every track. A track that only held this channel (and no tempo or time
 * signature) is removed with it; the first track always stays.
 */
/**
 * Several tracks of the file on one channel: every track after the first moves to a channel nobody uses (not 10, the
 * drum channel, unless the shared channel is 10 itself). Returns the moves; fewer than the extra tracks if the free
 * channels ran out.
 */
export function splitChannel(data: MidiData, channel: number): Array<{track: number, name?: string, to: number}> {
    const used = new Set<number>();
    for (const track of data.tracks) {
        for (const event of track) {
            if ('channel' in event) {
                used.add(event.channel);
            }
        }
    }
    const free = [...Array(16).keys()].filter((c) => !used.has(c) && (c !== 9 || channel === 9));
    const sharing = data.tracks
        .map((track, index) => ({index, track}))
        .filter(({track}) => track.some((e) => 'channel' in e && e.channel === channel));
    const moves: Array<{track: number, name?: string, to: number}> = [];
    for (const {index, track} of sharing.slice(1)) {
        const to = free.shift();
        if (to === undefined) {
            break;
        }
        for (const event of track) {
            if ('channel' in event && event.channel === channel) {
                event.channel = to;
            }
        }
        const name = track.find((e) => e.type === 'trackName');
        moves.push({name: name && name.type === 'trackName' ? name.text : undefined, to, track: index});
    }
    return moves;
}

export function deleteChannel(data: MidiData, channel: number) {
    const keep: MidiEvent[][] = [];
    data.tracks.forEach((track, index) => {
        const hadChannel = track.some((e) => 'channel' in e && e.channel === channel);
        const placed = toAbsolute(track).filter((p) => !('channel' in p.event && p.event.channel === channel));
        const rest = placed.filter((p) => 'channel' in p.event || ['setTempo', 'timeSignature', 'keySignature',
            'smpteOffset', 'marker', 'lyrics', 'text', 'cuePoint'].includes(p.event.type));
        if (index > 0 && hadChannel && rest.length === 0) {
            return;
        }
        keep.push(fromAbsolute(placed));
    });
    data.tracks = keep;
    data.header.numTracks = keep.length;
}

/** Removes program changes after the start: the one at `tick`, or all of them */
export function removeProgramChanges(data: MidiData, channel: number, tick?: number) {
    let removed = 0;
    const tracks = data.tracks.map((track) => toAbsolute(track).filter((placed) => {
        const drop = placed.event.type === 'programChange' && placed.event.channel === channel && placed.tick > 0 &&
            (tick === undefined || placed.tick === tick);
        if (drop) {
            ++removed;
        }
        return !drop;
    }));
    rebuild(data, tracks);
    return removed;
}
