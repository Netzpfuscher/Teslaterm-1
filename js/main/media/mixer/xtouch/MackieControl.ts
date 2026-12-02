import {SurfaceColor} from "../../../../common/SurfaceTypes";
import {MidiMessage} from "./AppleMidiSession";

/*
 * Mackie Control (MC) protocol as spoken by the Behringer X-Touch in "MC" mode, plus Behringer's scribble strip
 * backlight colours (not part of the Mackie protocol). Tested on an X-Touch (firmware in MC mode over the network).
 */

export const STRIPS = 8;
export const MASTER_FADER = 8;

// Buttons (note on, velocity 0x7f pressed / 0 released; LEDs: 0 off, 1 flashing, 0x7f on)
export const Note = {
    REC: 0,
    SOLO: 8,
    MUTE: 16,
    SELECT: 24,
    VPOT_PUSH: 32,
    ASSIGN_TRACK: 40,
    ASSIGN_SEND: 41,
    ASSIGN_PAN: 42,
    ASSIGN_PLUGIN: 43,
    ASSIGN_EQ: 44,
    ASSIGN_INST: 45,
    BANK_LEFT: 46,
    BANK_RIGHT: 47,
    CHANNEL_LEFT: 48,
    CHANNEL_RIGHT: 49,
    FLIP: 50,
    GLOBAL_VIEW: 51,
    NAME_VALUE: 52,
    SMPTE_BEATS: 53,
    F1: 54,
    MARKER: 84,
    NUDGE: 85,
    CYCLE: 86,
    DROP: 87,
    REPLACE: 88,
    CLICK: 89,
    SOLO_KEY: 90,
    REWIND: 91,
    FAST_FORWARD: 92,
    STOP: 93,
    PLAY: 94,
    RECORD: 95,
    UP: 96,
    DOWN: 97,
    LEFT: 98,
    RIGHT: 99,
    ZOOM: 100,
    SCRUB: 101,
    // Fader touch: 104 + fader (master: 112)
    FADER_TOUCH: 104,
} as const;

export const enum LED {
    off = 0,
    flash = 1,
    on = 0x7f,
}

// Control changes from the device
export const CC_VPOT = 0x10;
export const CC_JOG = 0x3c;
// Control changes to the device
export const CC_VPOT_RING = 0x30;
const CC_TIMECODE_RIGHTMOST = 0x40;
const CC_ASSIGNMENT_LEFT = 0x4b;

export const FADER_MAX = 16383;
export const LCD_WIDTH = 7;

const SYSEX_HEADER = [0xf0, 0x00, 0x00, 0x66, 0x14];
const SYSEX_LCD = 0x12;
const SYSEX_COLORS = 0x72;

const COLOR_CODES: {[color in SurfaceColor]: number} = {
    blue: 4,
    cyan: 6,
    green: 2,
    magenta: 5,
    off: 0,
    red: 1,
    white: 7,
    yellow: 3,
};

export const enum RingMode {
    // One LED at the position (1..11)
    dot = 0,
    // From the centre to the position (6 = centre)
    boostCut = 1,
    // From the left up to the position
    fill = 2,
    // Spread from the centre
    spread = 3,
}

/** Relative encoder value (V-Pots, jog wheel): bit 6 = counter-clockwise, bits 0..5 = steps */
export function relativeTicks(value: number) {
    return value & 0x40 ? -(value & 0x3f) : value & 0x3f;
}

export function buttonMessage(note: number, led: LED): MidiMessage {
    return [0x90, note, led];
}

// Channel level meters: 0 (off) to 12 (full); the device lets them fall on its own unless they are sent again
export const METER_MAX = 12;

export function meterMessage(strip: number, level: number): MidiMessage {
    return [0xd0, (strip << 4) | Math.max(0, Math.min(METER_MAX, Math.round(level)))];
}

export function faderMessage(fader: number, value: number): MidiMessage {
    const v = Math.max(0, Math.min(FADER_MAX, Math.round(value)));
    return [0xe0 | fader, v & 0x7f, v >> 7];
}

export function ringMessage(strip: number, mode: RingMode, position: number, centreLED = false): MidiMessage {
    const pos = Math.max(0, Math.min(11, Math.round(position)));
    return [0xb0, CC_VPOT_RING + strip, (centreLED ? 0x40 : 0) | (mode << 4) | pos];
}

/** Text for the LCDs: ASCII only, diacritics stripped */
export function asciiText(text: string) {
    return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace('µ', 'u').replace(/[^\x20-\x7e]/g, '?');
}

/** One line (0 top, 1 bottom) of a strip's LCD, padded / cut to 7 characters */
export function lcdMessage(strip: number, line: number, text: string): MidiMessage {
    const padded = asciiText(text).padEnd(LCD_WIDTH).slice(0, LCD_WIDTH);
    return [...SYSEX_HEADER, SYSEX_LCD, line * 56 + strip * LCD_WIDTH, ...Buffer.from(padded, 'ascii'), 0xf7];
}

/** Behringer extension: backlight colours of all eight LCDs at once */
export function colorMessage(colors: SurfaceColor[]): MidiMessage {
    const codes = [];
    for (let i = 0; i < STRIPS; ++i) {
        codes.push(COLOR_CODES[colors[i] || 'off']);
    }
    return [...SYSEX_HEADER, SYSEX_COLORS, ...codes, 0xf7];
}

/** Code of a character on the seven-segment displays (upper case, digits and some symbols), plus the dot */
function segmentCode(char: string, dot: boolean) {
    const upper = asciiText(char).toUpperCase();
    const code = upper.charCodeAt(0);
    const base = code >= 0x40 && code <= 0x5f ? code - 0x40 : code >= 0x20 && code <= 0x3f ? code : 0x20;
    return (dot ? 0x40 : 0) | base;
}

/** Timecode display, digit 0 = leftmost of the ten */
export function timecodeDigitMessage(digit: number, char: string, dot = false): MidiMessage {
    return [0xb0, CC_TIMECODE_RIGHTMOST + 9 - digit, segmentCode(char, dot)];
}

/** The two-character assignment display, digit 0 = left */
export function assignmentDigitMessage(digit: number, char: string, dot = false): MidiMessage {
    return [0xb0, CC_ASSIGNMENT_LEFT - digit, segmentCode(char, dot)];
}
