import * as crypto from "crypto";
import {app} from "electron";
import * as fs from "fs";
import * as path from "path";
import {NOTE_FIELDS, SongTimeline} from "../../common/SongTimeline";
import {ISidSource} from "./sid_api";
import {DumpSidSource} from "./sid_dump";
import {EmulationSidSource} from "./sid_emulated";

/*
 * Track view for SID songs: the song is run through the emulator once (faster than real time, in chunks so the main
 * process stays responsive), and the frequency and gate of each voice become notes. Cached in memory and on disk (by
 * file content and subtune), so loading the song again is instant.
 */

// .sid files have no length: preview at most this much
const MAX_PREVIEW_S = 240;
const FRAMES_PER_CHUNK = 500;
const VOICES = 3;
// Bump when the note extraction (or the emulation) changes, so old cache files are ignored. 3: banking and IRQ-vector
// tunes in the emulator (some tunes were silent before). 4: noise notes marked
const CACHE_VERSION = 4;
const SID_NOISE = 0x80;

const memoryCache = new Map<string, SongTimeline>();

function cacheDir() {
    return path.join(app.getPath('userData'), 'sid-preview');
}

function cacheKey(bytes: number[], subtune: number) {
    return crypto.createHash('sha1').update(Buffer.from(bytes)).digest('hex') + `-${subtune}-v${CACHE_VERSION}`;
}

function readDiskCache(key: string): SongTimeline | undefined {
    try {
        return JSON.parse(fs.readFileSync(path.join(cacheDir(), key + '.json')).toString());
    } catch {
        return undefined;
    }
}

function writeDiskCache(key: string, timeline: SongTimeline) {
    let dir: string;
    try {
        dir = cacheDir();
    } catch {
        // Not running in Electron (tests)
        return;
    }
    fs.promises.mkdir(dir, {recursive: true})
        .then(() => fs.promises.writeFile(path.join(dir, key + '.json'), JSON.stringify(timeline)))
        .catch((e) => console.warn('Saving the SID preview cache', e));
}

function noteOf(hz: number) {
    return Math.max(0, Math.min(127, Math.round(69 + 12 * Math.log2(hz / 440))));
}

/** Turns SID frames into notes per voice (channel = voice 0..2, like the mixer's SID tracks) */
class NoteCollector {
    private readonly notes: {[voice: number]: number[]} = {};
    // Per voice and note: 1 if it plays noise
    private readonly noisy: {[voice: number]: number[]} = {};
    // Per voice: the note that is sounding, since when, and whether with noise
    private readonly open: Array<{note: number, startMs: number, noise: boolean} | undefined> = [];
    private lastGate: boolean[] = [];

    constructor(private readonly clockHz: number) {
    }

    public frame(registers: number[], ms: number) {
        const masterVolume = registers[24] & 0x0f;
        for (let v = 0; v < VOICES; ++v) {
            const base = v * 7;
            const freq = registers[base] | (registers[base + 1] << 8);
            const control = registers[base + 4];
            const gate = (control & 0x01) !== 0;
            const sounding = gate && (control & 0xf0) !== 0 && (control & 0x08) === 0 && freq > 0 && masterVolume > 0;
            const note = sounding ? noteOf(freq * this.clockHz / 16777216) : -1;
            const noise = (control & SID_NOISE) !== 0;
            const retrigger = gate && !this.lastGate[v];
            this.lastGate[v] = gate;
            const current = this.open[v];
            // Noise switched on or off: a new note, so each note is either noise or not
            if (current && (note !== current.note || retrigger || noise !== current.noise)) {
                this.close(v, ms);
            }
            if (note >= 0 && !this.open[v]) {
                this.open[v] = {noise, note, startMs: ms};
            }
        }
    }

    public finish(ms: number): {notes: {[voice: number]: number[]}, noisy: {[voice: number]: number[]}} {
        for (let v = 0; v < VOICES; ++v) {
            this.close(v, ms);
        }
        return {noisy: this.noisy, notes: this.notes};
    }

    private close(voice: number, ms: number) {
        const current = this.open[voice];
        if (current && ms > current.startMs) {
            (this.notes[voice] ||= []).push(current.startMs, ms - current.startMs, current.note, 100);
            (this.noisy[voice] ||= []).push(current.noise ? 1 : 0);
        }
        this.open[voice] = undefined;
    }
}

async function build(bytes: number[], dump: boolean, subtune: number | undefined, knownLengthMs: number | undefined,
                     stillWanted: () => boolean): Promise<SongTimeline | undefined> {
    let source: ISidSource;
    let frameMs = 20;
    let clockHz = 985248;
    let maxFrames: number;
    if (dump) {
        source = new DumpSidSource(bytes);
        maxFrames = source.getTotalFrameCount() ?? 0;
    } else {
        const emulated = new EmulationSidSource(bytes, subtune);
        source = emulated;
        frameMs = 1000 / emulated.sid_info.timing.framerate;
        clockHz = emulated.sid_info.timing.framerate === 60 ? 1022727 : 985248;
        // With a length from the song length database the scan stops there (that also ends looping tunes)
        maxFrames = Math.round((knownLengthMs ?? MAX_PREVIEW_S * 1000) / frameMs);
    }
    const collector = new NoteCollector(clockHz);
    let frame = 0;
    let lastSound = 0;
    while (frame < maxFrames && !source.isDone()) {
        for (let i = 0; i < FRAMES_PER_CHUNK && frame < maxFrames && !source.isDone(); ++i, ++frame) {
            const registers = source.next_frame().data;
            collector.frame(registers, frame * frameMs);
            if ([0, 1, 2].some((v) => (registers[v * 7 + 4] & 0x01) !== 0)) {
                lastSound = frame;
            }
        }
        // Let the main process do its other work (MIDI, telemetry, the coils) between chunks
        await new Promise((resolve) => setImmediate(resolve));
        if (!stillWanted()) {
            return undefined;
        }
    }
    // A song that ended (silent for the rest of the preview) is cut a little after its last note
    const endFrame = Math.min(frame, lastSound + Math.round(2000 / frameMs));
    // Still playing at the end of the scan: it probably loops, the length is open
    const openEnded = !dump && frame >= maxFrames && lastSound >= frame - Math.round(2000 / frameMs);
    const durationMs = Math.max(frameMs, endFrame * frameMs);
    const {notes, noisy} = collector.finish(durationMs);
    // Seconds instead of bars: SID files have no tempo
    const bars: number[] = [];
    for (let ms = 0; ms < durationMs; ms += 1000) {
        bars.push(ms);
    }
    return {bars, durationMs, noisy, notes, openEnded, tempos: [], timeBased: true};
}

let currentRequest = 0;

/**
 * Builds (or loads from the cache) the note view of a SID song. Resolves with undefined if another song was requested
 * meanwhile.
 */
export async function sidTimeline(bytes: number[], dump: boolean, subtune: number | undefined,
                                  knownLengthMs?: number):
    Promise<SongTimeline | undefined> {
    const request = ++currentRequest;
    const key = cacheKey(bytes, dump ? -1 : subtune ?? -2) + (knownLengthMs ? `-${knownLengthMs}` : '');
    const cached = memoryCache.get(key) ?? readDiskCache(key);
    if (cached) {
        memoryCache.set(key, cached);
        return cached;
    }
    const started = Date.now();
    const timeline = await build(bytes, dump, subtune, knownLengthMs, () => request === currentRequest);
    if (timeline) {
        memoryCache.set(key, timeline);
        writeDiskCache(key, timeline);
        console.log(`SID preview built in ${Date.now() - started} ms`);
    }
    return timeline;
}

/** Notes of a voice are sorted by start time already; kept for symmetry with the MIDI timeline */
export const SID_NOTE_FIELDS = NOTE_FIELDS;
