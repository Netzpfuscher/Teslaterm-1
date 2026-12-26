import {AffectedValue, ConstantOrValue, KnownValue, Modulation, ModulationType} from "./VMS";

/*
 * Meaning, unit and scaling of VMS values, taken from the UD3 firmware (common/vms/VMS.c, VMSWrapper.c) and the wire
 * format (js/main/vms/VMSWireSerializer.ts, getConstantScale). In the Teslaterm model, a target value of 1 is
 * VMS_UNITY_FACTOR (1,000,000) in the firmware.
 */

export interface UnitInfo {
    // Display name of the value
    name: string;
    // Short explanation for tooltips
    help: string;
    unit: string;
    // Model value -> displayed number
    toDisplay: (model: number) => number;
    fromDisplay: (display: number) => number;
    decimals: number;
}

const percent = (name: string, help: string): UnitInfo => ({
    decimals: 1,
    fromDisplay: (d) => d / 100,
    help,
    name,
    toDisplay: (m) => m * 100,
    unit: '%',
});

// HyperVoice phase: firmware value / 977 = 0..1024, 1024 = one full period (SignalGenerator.c, hpvOffset = phase ×
// period >> 10), so a model value of 1 is about 360°
const PHASE_SCALE = 1e6 / 977 / 1024 * 360;

const TARGETS: {[value: number]: UnitInfo} = {
    [KnownValue.onTime]: percent('Ontime', 'Pulse length of the note. 100 % = what the ontime slider gives. The UD3 ' +
        'keeps the duty cycle the same at every pitch, so higher notes get shorter pulses, never longer than the ' +
        'coil\'s max ontime.'),
    [KnownValue.volume]: percent('Volume', 'Loudness: sets the current of each pulse, between the coil\'s min and max ' +
        'current. 100 % = the note\'s full volume (range volume × MIDI volume × velocity × pan). 0 % stops the ' +
        'pulses. Notes start at 0 %.'),
    [KnownValue.noise]: percent('Noise', 'Random jitter of the pulse timing (a rough, hissing sound). 100 % = up to ' +
        '±17 ms, but never more than a quarter of the note\'s period, so a few % already give the full effect on ' +
        'most notes (A4: about 3 %). Any noise makes the pulses 1.5× longer and turns HyperVoice off.'),
    [KnownValue.HyperVoice_Volume]: percent('HyperVoice volume', 'Volume of the extra HyperVoice pulses, in % of ' +
        'the note volume. Needs a HyperVoice count of 1 or more.'),
    [KnownValue.frequency]: {
        decimals: 3,
        fromDisplay: (d) => d,
        help: 'Pitch as a factor of the note: ×1 = the note, ×2 = one octave up, ×0.5 = one octave down, ×1.0595 = ' +
            'one semitone up. Pitch bend is added. The UD3 plays at most 10 kHz.',
        name: 'Frequency',
        toDisplay: (m) => m,
        unit: '×',
    },
    [KnownValue.freqCurrent]: {
        decimals: 0,
        fromDisplay: (d) => d / 1e5,
        help: 'A fixed frequency instead of the note\'s (e.g. for drums). At most 10 kHz.',
        name: 'Frequency (absolute)',
        toDisplay: (m) => m * 1e5,
        unit: 'Hz',
    },
    [KnownValue.portamento]: {
        ...percent('Portamento (glide)', 'Where the pitch is between the previous note and this one: 100 % = the ' +
            'previous note\'s pitch, 0 % = this note\'s pitch. A block that falls from 100 % to 0 % glides into the ' +
            'note (e.g. Linear with a period of 5 ms and the step "from Glide speed", which follows MIDI CC 5). ' +
            'Only works in note ranges with "Glide" ticked. Without such a block the UD3 glides by itself.'),
        // Glide steps can be small (CC 5 = 127 with a max glide time of 2000 ms: -0.25 % per 5 ms)
        decimals: 3,
    },
    [KnownValue.HyperVoice_Count]: {
        decimals: 0,
        // The UD3 drops the decimals (count / 1,000,000)
        fromDisplay: (d) => Math.max(0, Math.round(d)),
        help: 'Adds one extra pulse after every Nth note pulse: 1 = after every pulse, 2 = after every second one ' +
            '(a sub-octave), 0 = off. Whole numbers only.',
        name: 'HyperVoice count',
        toDisplay: (m) => Math.floor(m + 1e-9),
        unit: '',
    },
    [KnownValue.HyperVoice_Phase]: {
        decimals: 0,
        fromDisplay: (d) => d / PHASE_SCALE,
        help: 'Where the extra HyperVoice pulse sits between two note pulses: 0° right after the note pulse, 180° ' +
            'halfway (with count 1 this sounds one octave higher)',
        name: 'HyperVoice phase',
        toDisplay: (m) => m * PHASE_SCALE,
        unit: '°',
    },
};

for (const [i, value] of [KnownValue.circ1, KnownValue.circ2, KnownValue.circ3, KnownValue.circ4].entries()) {
    TARGETS[value] = {
        decimals: 3,
        fromDisplay: (d) => d,
        help: 'Free value that blocks can use to pass a value to other blocks. Not heard by itself.',
        name: `Helper value ${i + 1}`,
        toDisplay: (m) => m,
        unit: '',
    };
}

/**
 * A value of the note read as a variable "as it is" (VMS.c VMS_getParameter, VMSWrapper.c VMSW_getKnownValue): its
 * name, and an example in its own unit with the raw firmware number it is.
 */
export interface SourceInfo {
    name: string;
    exampleText: string;
    exampleRaw: number;
}

const factorSource = (name: string, exampleText: string): SourceInfo => ({exampleRaw: 1e6, exampleText, name});
const ALWAYS_ZERO: SourceInfo = {exampleRaw: 0, exampleText: '0', name: ''};

const SOURCES: {[value: number]: SourceInfo} = {
    [KnownValue.maxOnTime]: {exampleRaw: 400, exampleText: '400 µs', name: 'Coil max ontime (µs)'},
    [KnownValue.otTarget]: {exampleRaw: 100, exampleText: '100 µs', name: 'Ontime slider (µs)'},
    [KnownValue.otCurrent]: {exampleRaw: 100, exampleText: '100 µs', name: 'Ontime now (µs)'},
    [KnownValue.otFactor]: factorSource('Ontime now (%)', '100 %'),
    [KnownValue.freqTarget]: {exampleRaw: 4400, exampleText: '440 Hz (4400)', name: 'Note frequency (0.1 Hz)'},
    [KnownValue.freqFactor]: factorSource('Frequency factor now', '×1'),
    [KnownValue.volumeTarget]: {exampleRaw: 32767, exampleText: '32767 (full)', name: 'Note volume (0…32767)'},
    [KnownValue.volumeCurrent]: {exampleRaw: 32767, exampleText: '32767 (full)', name: 'Volume now (0…32767)'},
    [KnownValue.volumeFactor]: factorSource('Volume now (%)', '100 %'),
    [KnownValue.HyperVoice_Count]: factorSource('HyperVoice count now', '1'),
    [KnownValue.HyperVoice_Phase]: factorSource('HyperVoice phase now', '360°'),
    [KnownValue.HyperVoice_Volume]: factorSource('HyperVoice volume now', '100 %'),
    // The values blocks change read as their factor now (the same as otFactor, volumeFactor, freqFactor)
    [KnownValue.onTime]: factorSource('Ontime (%)', '100 %'),
    [KnownValue.volume]: factorSource('Volume (%)', '100 %'),
    [KnownValue.frequency]: factorSource('Frequency factor', '×1'),
    [KnownValue.noise]: factorSource('Noise (%)', '100 %'),
    // max ontime × the coil's min duty offset (%): the shortest pulse the UD3 sends
    [KnownValue.minOnTime]: {exampleRaw: 40, exampleText: '40 µs', name: 'Coil min ontime (µs)'},
    // Legacy value, never set by the UD3 (portamento uses the values below)
    [KnownValue.pTime]: {...ALWAYS_ZERO, name: 'Old portamento time (unused, always 0)'},
    [KnownValue.portamento]: factorSource('Glide now (%)', '100 % (the previous note\'s pitch)'),
    // Change per 5 ms (the period of the UD3's own glide block): -(1,000,000 × 5) / glide time in ms, truncated; the glide
    // time is CC 5 × porta_max / 127 ms (porta_max: the coil's max glide time, a UD3 setting, 300 ms unless changed)
    [KnownValue.portamentoSpeed]: {
        exampleRaw: -33112,
        exampleText: '-33112 per 5 ms (CC 5 = 64: a 151 ms glide with the default max glide time of 300 ms)',
        name: 'Glide speed (per 5 ms, from CC 5)',
    },
};

/** MIDI CCs a block can read: CC 5 (portamento time) and CC 102…119 */
export function isMidiCC(value: KnownValue) {
    return value === KnownValue.CC_5 || (value >= KnownValue.CC_102 && value <= KnownValue.CC_119);
}

/** Name of a value used as a variable (helper values, MIDI CCs, values of the note) */
export function sourceName(value: KnownValue): string {
    if (value === KnownValue.CC_5) {
        return 'MIDI CC 5 (portamento time)';
    } else if (value >= KnownValue.CC_102 && value <= KnownValue.CC_119) {
        return 'MIDI CC ' + KnownValue[value].replace('CC_', '');
    } else if (value === KnownValue.freqCurrent) {
        return 'Current frequency';
    } else if (value >= KnownValue.circ1 && value <= KnownValue.circ4) {
        return targetInfo(value).name;
    }
    return SOURCES[value]?.name ?? targetInfo(value).name;
}

/** How a value of the note is read "as it is"; undefined for helper values, CCs and the current frequency */
export function sourceInfo(value: KnownValue): SourceInfo | undefined {
    return SOURCES[value];
}

export function targetInfo(target: AffectedValue | KnownValue): UnitInfo {
    return TARGETS[target] || {
        decimals: 3,
        fromDisplay: (d) => d,
        help: KnownValue[target],
        name: KnownValue[target],
        toDisplay: (m) => m,
        unit: '',
    };
}

export function formatDisplay(info: UnitInfo, model: number) {
    const shown = info.toDisplay(model);
    const text = Number.isInteger(shown) ? shown.toString() : shown.toFixed(info.decimals);
    if (info.unit === '×') {
        return '×' + text;
    } else if (info.unit === '°') {
        return text + '°';
    }
    return info.unit ? `${text} ${info.unit}` : text;
}

export function valueText(value: ConstantOrValue, info: UnitInfo) {
    if (value.type === 'value') {
        const name = sourceName(value.value);
        const helper = value.value >= KnownValue.circ1 && value.value <= KnownValue.circ4;
        return helper && value.rangeStart === value.rangeEnd ? `= ${name}` : `from ${name}`;
    }
    return formatDisplay(info, value.value);
}

/** The value a block shows: its target, or for a sine (which ignores the target) its centre ± amplitude */
export function blockValueText(modulation: Modulation, targetFactor: ConstantOrValue, info: UnitInfo,
                               periodMS?: number) {
    if (modulation.type === ModulationType.delay) {
        return periodMS === undefined ? '' : `${periodMS} ms`;
    }
    if (modulation.type === ModulationType.sine) {
        return `${valueText(modulation.offset, info)} ±${valueText(modulation.scale, info)}`;
    }
    return valueText(targetFactor, info);
}

export const MODULATION_INFO: {[type in ModulationType]: {name: string, icon: string, help: string}} = {
    [ModulationType.exp]: {
        help: 'Multiplies the value by a factor every period until it reaches the target: above 1 it rises ' +
            '(starting from at least 0.1 %), below 1 it falls',
        icon: 'graph-up-arrow',
        name: 'Exponential',
    },
    [ModulationType.exp_inverse]: {
        help: 'Approaches the target from below, shrinking the remaining difference by a factor every period ' +
            '(use a factor below 1). For falling values use Exponential with a factor below 1.',
        icon: 'graph-down-arrow',
        name: 'Exponential (towards target)',
    },
    [ModulationType.linear]: {
        help: 'Adds a fixed step every period until it reaches the target',
        icon: 'slash-lg',
        name: 'Linear',
    },
    [ModulationType.sine]: {
        help: 'Oscillates around an offset (e.g. vibrato or tremolo). Never reaches a target, so it runs until the key ' +
            'is released',
        icon: 'activity',
        name: 'Sine',
    },
    [ModulationType.step]: {
        help: 'Jumps to the target at once. As a sustain block it sets the value again every period (for a value ' +
            'from a variable, e.g. a MIDI controller). To wait before a jump, put a Delay in front of it.',
        icon: 'arrow-bar-right',
        name: 'Jump',
    },
    [ModulationType.delay]: {
        help: 'Waits, then starts the next blocks. Changes nothing itself. Releasing the key during the wait starts ' +
            'its off block, like any other block.',
        icon: 'hourglass-split',
        name: 'Delay',
    },
};

export type Direction = 'rising' | 'falling' | 'any' | 'none';

/** The firmware derives the threshold direction from the type (VMS_getThresholdDirection in VMS.c) */
export function thresholdDirection(modulation: Modulation): Direction {
    const constant = (v: ConstantOrValue) => v.type === 'constant' ? v.value : undefined;
    switch (modulation.type) {
        case ModulationType.exp: {
            const g = constant(modulation.growthFactor);
            return g === undefined ? 'any' : g > 1 ? 'rising' : 'falling';
        }
        case ModulationType.exp_inverse: {
            const g = constant(modulation.growthFactor);
            return g === undefined ? 'any' : g > 1 ? 'falling' : 'rising';
        }
        case ModulationType.linear: {
            const s = constant(modulation.slope);
            return s === undefined ? 'any' : s > 0 ? 'rising' : 'falling';
        }
        case ModulationType.sine:
        case ModulationType.delay:
            return 'none';
        case ModulationType.step:
            return 'any';
    }
}

export const DIRECTION_SYMBOL: {[d in Direction]: string} = {any: '↕', falling: '↓', none: '∞', rising: '↑'};

/** Full sentence describing a block, e.g. "Volume rises to 100 % (exponential, ×1.1 every 5 ms)" */
export function describeBlock(target: AffectedValue, modulation: Modulation, targetFactor: ConstantOrValue,
                              periodMS: number): string {
    const info = targetInfo(target);
    const to = valueText(targetFactor, info);
    const direction = thresholdDirection(modulation);
    const verb = direction === 'rising' ? 'rises to' : direction === 'falling' ? 'falls to' : 'goes to';
    const constant = (v: ConstantOrValue, f: (n: number) => string) => v.type === 'constant' ? f(v.value) :
        `from ${sourceName(v.value)}`;
    switch (modulation.type) {
        case ModulationType.step:
            return `${info.name} jumps to ${to}`;
        case ModulationType.delay:
            return `Waits ${periodMS} ms, then starts the next blocks`;
        case ModulationType.exp:
            return `${info.name} ${verb} ${to}, ×${constant(modulation.growthFactor, (n) => n.toFixed(3))} every ` +
                `${periodMS} ms`;
        case ModulationType.exp_inverse:
            return `${info.name} ${verb} ${to}, the remaining difference shrinks by ×` +
                `${constant(modulation.growthFactor, (n) => n.toFixed(3))} every ${periodMS} ms`;
        case ModulationType.linear:
            return `${info.name} ${verb} ${to}, ${constant(modulation.slope, (n) => formatDisplay(info, n))} every ` +
                `${periodMS} ms`;
        case ModulationType.sine:
            return `${info.name} oscillates around ${constant(modulation.offset, (n) => formatDisplay(info, n))} by ` +
                `±${constant(modulation.scale, (n) => formatDisplay(info, n))} at ${sineFrequencyText(modulation, periodMS)}`;
    }
}

/**
 * VMS.c: the sine's counter starts a cycle at -0xff, adds timeIncrement every period and goes back to -0xff once it is
 * above 0xff, so a full cycle takes floor(510 / steps) + 1 periods
 */
/** Periods a full sine swing takes with this step (VMS.c VMS_SIN: the count runs from -255 to 255, then wraps) */
export function sineSwingRuns(steps: number) {
    return Math.floor(510 / steps) + 1;
}

export function sineFrequencyText(modulation: Modulation, periodMS: number) {
    if (modulation.type !== ModulationType.sine || modulation.timeIncrement.type !== 'constant') {
        return 'a variable rate';
    }
    const steps = Math.trunc(modulation.timeIncrement.value);
    if (steps <= 0 || periodMS <= 0) {
        return '0 Hz';
    }
    const runs = sineSwingRuns(steps);
    const hz = 1000 / (runs * periodMS);
    return `${hz < 10 ? hz.toFixed(2) : hz.toFixed(1)} Hz`;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(note: number) {
    return NOTE_NAMES[note % 12] + (Math.floor(note / 12) - 1);
}
