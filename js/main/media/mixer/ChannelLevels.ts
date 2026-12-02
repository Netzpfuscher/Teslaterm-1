import {MidiEvent} from "midi-file";
import {VolumeChannel} from "../../../common/MixerTypes";

/*
 * How loud each track plays right now (0..1), for the X-Touch's level meters. Worked out from what is sent to the
 * coils, not from audio, so it costs next to nothing:
 * - MIDI: the velocity of the loudest note held on the channel. A note that was shorter than a meter update still
 *   shows for a moment.
 * - SID: each voice's envelope (attack / decay / sustain / release like the SID chip, simplified to straight lines)
 *   times the SID's master volume. The noise track shows the voices that play noise.
 * The song's level before the mixer (faders, mute and solo don't change it).
 */

// A short note shows at least this long
const MIDI_PEAK_HOLD_MS = 100;
const SID_VOICES = 3;
// The SID's attack times per setting (ms from 0 to full); decay and release take three times as long
const SID_ATTACK_MS = [2, 8, 16, 24, 38, 56, 68, 80, 100, 250, 500, 800, 1000, 3000, 5000, 8000];
const SID_NOISE = 0x80;
const SID_WAVEFORMS = 0xf0;
const SID_TEST = 0x08;
const SID_GATE = 0x01;

// ---- MIDI ----

// Per MIDI channel: velocity of every held note
const heldNotes: Array<Map<number, number>> = [];
// Per MIDI channel: the last note-on, so short notes still show
const lastNoteOn: Array<{velocity: number, at: number} | undefined> = [];

const ALL_NOTES_OFF_CCS = [120, 123];

/** A MIDI event of the song, as it goes to the coils */
export function onMidiEvent(event: MidiEvent) {
    if (event.type === 'noteOn' && event.velocity > 0) {
        (heldNotes[event.channel] ||= new Map()).set(event.noteNumber, event.velocity);
        lastNoteOn[event.channel] = {at: Date.now(), velocity: event.velocity};
    } else if (event.type === 'noteOn' || event.type === 'noteOff') {
        heldNotes[event.channel]?.delete(event.noteNumber);
    } else if (event.type === 'controller' && ALL_NOTES_OFF_CCS.includes(event.controllerType)) {
        heldNotes[event.channel]?.clear();
    }
}

/** All notes stopped (stop, pause, seek) */
export function clearMidiLevels() {
    heldNotes.length = 0;
    lastNoteOn.length = 0;
}

function midiLevel(channel: number) {
    let velocity = 0;
    for (const v of heldNotes[channel]?.values() ?? []) {
        velocity = Math.max(velocity, v);
    }
    const last = lastNoteOn[channel];
    if (last && Date.now() - last.at < MIDI_PEAK_HOLD_MS) {
        velocity = Math.max(velocity, last.velocity);
    }
    return velocity / 127;
}

// ---- SID ----

interface SidEnvelope {
    level: number;
    phase: 'attack' | 'decay' | 'release';
    gate: boolean;
}

let sidEnvelopes: SidEnvelope[] = [];
// Per voice: the level it plays at (envelope × master volume, 0 without a waveform), and whether it plays noise
let sidLevels: number[] = [];
let sidNoise: boolean[] = [];
let lastSidFrameMicros: number | undefined;

/** A SID frame (register dump) at the time it plays */
export function onSidFrame(registers: number[], timeMicros: number) {
    const dtMs = lastSidFrameMicros !== undefined ? Math.max(0, Math.min(100, (timeMicros - lastSidFrameMicros) / 1000)) :
        20;
    lastSidFrameMicros = timeMicros;
    const masterVolume = (registers[24] & 0x0f) / 15;
    for (let v = 0; v < SID_VOICES; ++v) {
        const base = v * 7;
        const control = registers[base + 4];
        const attackDecay = registers[base + 5];
        const sustainRelease = registers[base + 6];
        const env = sidEnvelopes[v] ||= {gate: false, level: 0, phase: 'release'};
        const gate = (control & SID_GATE) !== 0;
        if (gate && !env.gate) {
            env.phase = 'attack';
        } else if (!gate) {
            env.phase = 'release';
        }
        env.gate = gate;
        if (env.phase === 'attack') {
            env.level += dtMs / SID_ATTACK_MS[attackDecay >> 4];
            if (env.level >= 1) {
                env.level = 1;
                env.phase = 'decay';
            }
        } else if (env.phase === 'decay') {
            const sustain = (sustainRelease >> 4) / 15;
            if (env.level > sustain) {
                env.level = Math.max(sustain, env.level - dtMs / (3 * SID_ATTACK_MS[attackDecay & 0x0f]));
            }
        } else {
            env.level = Math.max(0, env.level - dtMs / (3 * SID_ATTACK_MS[sustainRelease & 0x0f]));
        }
        const sounds = (control & SID_WAVEFORMS) !== 0 && (control & SID_TEST) === 0;
        sidLevels[v] = sounds ? env.level * masterVolume : 0;
        sidNoise[v] = (control & SID_NOISE) !== 0;
    }
}

/** The SID output was flushed (start, stop) */
export function clearSidLevels() {
    sidEnvelopes = [];
    sidLevels = [];
    sidNoise = [];
    lastSidFrameMicros = undefined;
}

function sidLevel(channel: VolumeChannel) {
    if (channel === 'sidSpecial') {
        let level = 0;
        for (let v = 0; v < SID_VOICES; ++v) {
            if (sidNoise[v]) {
                level = Math.max(level, sidLevels[v] ?? 0);
            }
        }
        return level;
    }
    return typeof channel === 'number' ? sidLevels[channel] ?? 0 : 0;
}

/** Level of a track of the playing song, 0..1 */
export function channelLevel(channel: VolumeChannel, sid: boolean) {
    if (sid) {
        return sidLevel(channel);
    }
    return typeof channel === 'number' ? midiLevel(channel) : 0;
}
