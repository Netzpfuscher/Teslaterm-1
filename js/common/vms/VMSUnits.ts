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

// HyperVoice phase: firmware value / 977 = 0..255 (one full period)
const PHASE_SCALE = 1e6 / 977 / 256 * 360;

const TARGETS: {[value: number]: UnitInfo} = {
    [KnownValue.onTime]: percent('Ontime', 'Ontime of the note, in % of the ontime the coil is set to'),
    [KnownValue.volume]: percent('Volume', 'Volume (current) of the note, in % of its MIDI volume'),
    [KnownValue.noise]: percent('Noise', 'Amount of noise added to the note'),
    [KnownValue.HyperVoice_Volume]: percent('HyperVoice volume', 'Volume of the extra HyperVoice pulses, in % of ' +
        'the note volume'),
    [KnownValue.frequency]: {
        decimals: 3,
        fromDisplay: (d) => d,
        help: 'Frequency of the note as a factor: 1 = the note itself, 2 = one octave up',
        name: 'Frequency',
        toDisplay: (m) => m,
        unit: '×',
    },
    [KnownValue.freqCurrent]: {
        decimals: 0,
        fromDisplay: (d) => d / 1e5,
        help: 'Absolute frequency, independent of the note',
        name: 'Frequency (absolute)',
        toDisplay: (m) => m * 1e5,
        unit: 'Hz',
    },
    [KnownValue.HyperVoice_Count]: {
        decimals: 0,
        fromDisplay: (d) => d,
        help: 'Number of extra pulses per period (HyperVoice)',
        name: 'HyperVoice count',
        toDisplay: (m) => m,
        unit: '',
    },
    [KnownValue.HyperVoice_Phase]: {
        decimals: 0,
        fromDisplay: (d) => d / PHASE_SCALE,
        help: 'Position of the HyperVoice pulses within one period',
        name: 'HyperVoice phase',
        toDisplay: (m) => m * PHASE_SCALE,
        unit: '°',
    },
};

for (const [i, value] of [KnownValue.circ1, KnownValue.circ2, KnownValue.circ3, KnownValue.circ4].entries()) {
    TARGETS[value] = {
        decimals: 3,
        fromDisplay: (d) => d,
        help: 'Free value that blocks can use to pass a value to other blocks',
        name: `Helper value ${i + 1}`,
        toDisplay: (m) => m,
        unit: '',
    };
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
        const name = targetInfo(value.value).name;
        const helper = value.value >= KnownValue.circ1 && value.value <= KnownValue.circ4;
        return helper && value.rangeStart === value.rangeEnd ? `= ${name}` : `from ${name}`;
    }
    return formatDisplay(info, value.value);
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
        help: 'Jumps to the target immediately',
        icon: 'arrow-bar-right',
        name: 'Jump',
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
        `from ${KnownValue[v.value]}`;
    switch (modulation.type) {
        case ModulationType.step:
            return `${info.name} jumps to ${to}`;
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

/** A full sine cycle is 510 steps (VMS.c: currCount runs from -0xff to 0xff), timeIncrement steps per period */
export function sineFrequencyText(modulation: Modulation, periodMS: number) {
    if (modulation.type !== ModulationType.sine || modulation.timeIncrement.type !== 'constant') {
        return 'a variable rate';
    }
    const steps = modulation.timeIncrement.value;
    if (steps <= 0 || periodMS <= 0) {
        return '0 Hz';
    }
    const hz = 1000 / (510 / steps * periodMS);
    return `${hz < 10 ? hz.toFixed(2) : hz.toFixed(1)} Hz`;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(note: number) {
    return NOTE_NAMES[note % 12] + (Math.floor(note / 12) - 1);
}
