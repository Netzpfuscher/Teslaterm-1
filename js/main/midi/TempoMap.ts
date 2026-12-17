import {MidiData} from "midi-file";
import {NOTE_FIELDS, SongTimeline} from "../../common/SongTimeline";
import {GLIDE_CC_KEY} from "../../common/Glide";

const DEFAULT_US_PER_QUARTER = 500_000;

interface TempoSegment {
    tick: number;
    usPerQuarter: number;
    // Time at the start of the segment
    ms: number;
}

/** Converts between ticks, milliseconds and bars of a MIDI file, following all tempo and time signature changes */
export class TempoMap {
    public readonly ticksPerQuarter: number;
    public readonly endTick: number;
    // First note-on, e.g. to skip silence at the start
    public readonly firstNoteTick: number;
    private readonly segments: TempoSegment[] = [];
    private readonly signatures: Array<{tick: number, numerator: number, denominator: number}> = [];

    public constructor(data: MidiData) {
        this.ticksPerQuarter = data.header.ticksPerBeat || 120;
        const tempoChanges: Array<{tick: number, usPerQuarter: number}> = [];
        let endTick = 0;
        let firstNote = Infinity;
        for (const track of data.tracks) {
            let tick = 0;
            for (const event of track) {
                tick += event.deltaTime;
                if (event.type === 'setTempo') {
                    tempoChanges.push({tick, usPerQuarter: event.microsecondsPerBeat});
                } else if (event.type === 'timeSignature') {
                    this.signatures.push({denominator: event.denominator, numerator: event.numerator, tick});
                } else if (event.type === 'noteOn' && event.velocity > 0) {
                    firstNote = Math.min(firstNote, tick);
                }
            }
            endTick = Math.max(endTick, tick);
        }
        this.endTick = endTick;
        this.firstNoteTick = Number.isFinite(firstNote) ? firstNote : 0;
        tempoChanges.sort((a, b) => a.tick - b.tick);
        this.signatures.sort((a, b) => a.tick - b.tick);
        let current: TempoSegment = {ms: 0, tick: 0, usPerQuarter: DEFAULT_US_PER_QUARTER};
        this.segments.push(current);
        for (const change of tempoChanges) {
            const ms = this.segmentMs(current, change.tick);
            if (change.tick === current.tick) {
                current.usPerQuarter = change.usPerQuarter;
            } else {
                current = {ms, tick: change.tick, usPerQuarter: change.usPerQuarter};
                this.segments.push(current);
            }
        }
    }

    public get durationMs() {
        return this.tickToMs(this.endTick);
    }

    public tickToMs(tick: number) {
        return this.segmentMs(this.segmentAt((s) => s.tick <= tick), tick);
    }

    public msToTick(ms: number) {
        const segment = this.segmentAt((s) => s.ms <= ms);
        return segment.tick + (ms - segment.ms) * 1000 * this.ticksPerQuarter / segment.usPerQuarter;
    }

    /** Bar starts in ticks (4/4 unless the file says otherwise) */
    public barTicks(): number[] {
        const bars: number[] = [];
        let tick = 0;
        let signatureIndex = 0;
        let signature = {denominator: 4, numerator: 4};
        // A file that ends exactly on a bar line doesn't get an extra empty bar
        while (tick < Math.max(1, this.endTick) && bars.length < 100_000) {
            while (signatureIndex < this.signatures.length && this.signatures[signatureIndex].tick <= tick) {
                signature = this.signatures[signatureIndex++];
            }
            bars.push(tick);
            tick += Math.max(1, signature.numerator * this.ticksPerQuarter * 4 / signature.denominator);
        }
        return bars;
    }

    /** Everything the track view and the transport need, in ms */
    public buildTimeline(data: MidiData): SongTimeline {
        const notes: {[channel: number]: number[]} = {};
        for (const track of data.tracks) {
            let tick = 0;
            // Started notes per channel and note number (a note can be started again before it ends)
            const open = new Map<number, Array<{tick: number, velocity: number}>>();
            const end = (channel: number, note: number, endTick: number) => {
                const started = open.get(channel * 128 + note)?.shift();
                if (started) {
                    const startMs = this.tickToMs(started.tick);
                    (notes[channel] ||= []).push(startMs, this.tickToMs(endTick) - startMs, note, started.velocity);
                }
            };
            for (const event of track) {
                tick += event.deltaTime;
                if (event.type === 'noteOn' && event.velocity > 0) {
                    const key = event.channel * 128 + event.noteNumber;
                    if (!open.has(key)) {
                        open.set(key, []);
                    }
                    open.get(key).push({tick, velocity: event.velocity});
                } else if (event.type === 'noteOff' || event.type === 'noteOn') {
                    end(event.channel, event.noteNumber, tick);
                }
            }
            // Notes that never end last until the end of the track
            for (const [key, list] of open) {
                list.forEach(() => end(Math.floor(key / 128), key % 128, tick));
            }
        }
        // Program changes after the start
        const programs: {[channel: number]: Array<{ms: number, program: number}>} = {};
        for (const track of data.tracks) {
            let tick = 0;
            for (const event of track) {
                tick += event.deltaTime;
                if (event.type === 'programChange' && tick > 0) {
                    (programs[event.channel] ||= []).push({ms: this.tickToMs(tick), program: event.programNumber});
                }
            }
        }
        Object.values(programs).forEach((list) => list.sort((a, b) => a.ms - b.ms));
        // Glide time changes (CC 5) after the start, like the program changes
        const glides: {[channel: number]: Array<{ms: number, value: number}>} = {};
        for (const track of data.tracks) {
            let tick = 0;
            for (const event of track) {
                tick += event.deltaTime;
                if (event.type === 'controller' && event.controllerType === GLIDE_CC_KEY && tick > 0) {
                    (glides[event.channel] ||= []).push({ms: this.tickToMs(tick), value: event.value});
                }
            }
        }
        Object.values(glides).forEach((list) => list.sort((a, b) => a.ms - b.ms));
        // Pan changes (CC 10): only channels whose pan really changes during the song
        const allPans: {[channel: number]: Array<{ms: number, pan: number}>} = {};
        for (const track of data.tracks) {
            let tick = 0;
            for (const event of track) {
                tick += event.deltaTime;
                if (event.type === 'controller' && event.controllerType === 10) {
                    (allPans[event.channel] ||= []).push({ms: this.tickToMs(tick), pan: event.value});
                }
            }
        }
        const pans: {[channel: number]: Array<{ms: number, pan: number}>} = {};
        for (const [channel, list] of Object.entries(allPans)) {
            list.sort((a, b) => a.ms - b.ms);
            // Repeated values don't change anything
            const changes = list.filter((p, i) => i === 0 || p.pan !== list[i - 1].pan);
            if (changes.length > 1) {
                pans[Number(channel)] = changes;
            }
        }
        const trackCounts: {[channel: number]: number} = {};
        for (const track of data.tracks) {
            const channels = new Set<number>();
            track.forEach((e) => 'channel' in e && channels.add(e.channel));
            channels.forEach((c) => trackCounts[c] = (trackCounts[c] ?? 0) + 1);
        }
        for (const list of Object.values(notes)) {
            // Sort by start time (groups of NOTE_FIELDS)
            const groups: number[][] = [];
            for (let i = 0; i < list.length; i += NOTE_FIELDS) {
                groups.push(list.slice(i, i + NOTE_FIELDS));
            }
            groups.sort((a, b) => a[0] - b[0]);
            list.splice(0, list.length, ...groups.flat());
        }
        return {
            bars: this.barTicks().map((t) => this.tickToMs(t)),
            durationMs: this.durationMs,
            glides,
            notes,
            pans,
            programs,
            trackCounts,
            tempos: this.segments.map((s) => ({bpm: 60_000_000 / s.usPerQuarter, ms: s.ms})),
        };
    }

    private segmentMs(segment: TempoSegment, tick: number) {
        return segment.ms + (tick - segment.tick) * segment.usPerQuarter / this.ticksPerQuarter / 1000;
    }

    /** The last segment matching (segments are sorted, so the matches form a prefix) */
    private segmentAt(matches: (s: TempoSegment) => boolean) {
        let low = 0;
        let high = this.segments.length - 1;
        while (low < high) {
            const mid = (low + high + 1) >> 1;
            if (matches(this.segments[mid])) {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        return this.segments[low];
    }
}
