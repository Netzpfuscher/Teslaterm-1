import {getEnumValues} from "../helper";

export type BlockId = number;

export const OUTPUTS = 4;
export type BlockOutput = number | 'off';
export type BlockIO = BlockOutput | 'in';

export enum NoteOffBehavior { INVERTED, NORMAL }
export enum KnownValue {
    maxOnTime, minOnTime, onTime,
    otCurrent, otTarget, otFactor,
    frequency, freqCurrent, freqTarget, freqFactor,
    noise,
    pTime,
    // Only used to pass values between blocks (?)
    circ1, circ2, circ3, circ4,
    // Values of various MIDI CC parameters
    CC_102, CC_103, CC_104, CC_105, CC_106, CC_107,
    CC_108, CC_109, CC_110, CC_111, CC_112, CC_113,
    CC_114, CC_115, CC_116, CC_117, CC_118, CC_119,
    HyperVoice_Count, HyperVoice_Phase, HyperVoice_Volume,
    volume, volumeCurrent, volumeTarget, volumeFactor,
    // Portamento (glide, needs a UD3 firmware that has it; older ones read 0 and ignore it as a target):
    // the glide factor, 1 = the previous note's pitch, 0 = this note's pitch (target and source)
    portamento,
    // Source: how fast the glide factor changes per 10 ms (negative), from MIDI CC 5: -10,000,000 / glide time in ms
    portamentoSpeed,
    // Source: MIDI CC 5 (portamento time), range-mapped like CC_102..119
    CC_5,
}
export type AffectedValue = KnownValue.onTime | KnownValue.volume | KnownValue.frequency | KnownValue.freqCurrent |
    KnownValue.portamento | KnownValue.noise |
    KnownValue.circ1 | KnownValue.circ2 | KnownValue.circ3 | KnownValue.circ4 | KnownValue.HyperVoice_Count |
    KnownValue.HyperVoice_Phase | KnownValue.HyperVoice_Volume;
export const AFFECTED_VALUES: AffectedValue[] = [
    KnownValue.onTime, KnownValue.volume, KnownValue.frequency, KnownValue.freqCurrent, KnownValue.portamento,
    KnownValue.noise, KnownValue.circ1, KnownValue.circ2, KnownValue.circ3, KnownValue.circ4, KnownValue.HyperVoice_Count,
    KnownValue.HyperVoice_Phase, KnownValue.HyperVoice_Volume,
];
export const KNOWN_VALUES = getEnumValues(KnownValue);

export function vmsValueToString(value: KnownValue) {
    return KnownValue[value];
}

export function modulationToString(mType: ModulationType) {
    switch (mType) {
        case ModulationType.step:
            return 'Step';
        case ModulationType.exp:
            return 'Exponential';
        case ModulationType.exp_inverse:
            return 'Reverse Exponential';
        case ModulationType.linear:
            return 'Linear';
        case ModulationType.sine:
            return 'Sine';
        case ModulationType.delay:
            return 'Delay';
    }
    mType satisfies never;
}

interface ConstantRef {
    type: 'constant';
    value: number;
}
/**
 * Multiplier of a range-mapped variable (VMS.h RangeParameters bits 6-7): 0 = ×1 (the only one older UD3 firmware
 * knows), 1 = ×1000, 2 = ×10000. Code 3 is reserved (the firmware reads it as ×1); Teslaterm never writes it.
 */
export type RangeScale = 0 | 1 | 2;
export const RANGE_SCALE_FACTORS: {[code in RangeScale]: number} = {0: 1, 1: 1000, 2: 10000};

interface KnownValueRef {
    type: 'value';
    // On wire, packed from LSB to MSB: 6 bits value, 2 bits rangeScale, 12 bits rangeStart, 12 bits rangeEnd (signed)
    value: KnownValue;
    // Rescale and shift the range of the KnownValue to this range (firmware units / the scale's factor)
    rangeStart: number;
    rangeEnd: number;
    // Multiplier of the mapped result (undefined = 0, ×1). Only for mapped sources: helper values with a range, CCs and
    // the current frequency
    rangeScale?: RangeScale;
}
export type ConstantOrValue = ConstantRef | KnownValueRef;

export enum ModulationType {
    exp = 1,
    exp_inverse,
    linear,
    sine,
    // Jump (VMS_JUMP): sets the target at once (UD3 firmware with vms_delay_block; older firmware first waits one
    // period). A sustain Jump then sets it again every period
    step,
    // Delay (VMS_DELAY, firmware with vms_delay_block): changes nothing, waits its period once, then starts its next
    // blocks. Its target and target value are not used
    delay,
}

export interface ExpModulation {
    type: ModulationType.exp;
    // Multiply absolute value by this every cycle
    growthFactor: ConstantOrValue;
}
export interface InverseExpModulation {
    type: ModulationType.exp_inverse;
    // Decrease difference to target by factor (1 - this) every cycle
    growthFactor: ConstantOrValue;
}
export interface LinearModulation {
    type: ModulationType.linear;
    // Add this value every cycle
    slope: ConstantOrValue;
}
export interface SineModulation {
    type: ModulationType.sine;
    // Set current value as "offset + scale * sin(timeIncrement * t)" (for correctly scaled t)
    scale: ConstantOrValue;
    offset: ConstantOrValue;
    // Scaled by pi/256 (TODO is there any scaling done within the UD3?)
    timeIncrement: ConstantOrValue;
}

export interface StepModulation {
    type: ModulationType.step;
}
export interface DelayModulation {
    type: ModulationType.delay;
}
export type Modulation = ExpModulation | InverseExpModulation | LinearModulation | SineModulation | StepModulation |
    DelayModulation;

export interface Block {
    // Own ID
    uid: BlockId;
    // Blocks to start after this one is done, assuming the note is still playing
    outputBlocks: BlockId[];
    // Block to jump to if the note stops during this block, at least if offBehavior=NORMAL
    offBlock?: BlockId;
    // "INVERTED" means (currently?) that the offBlock is ignored. This is intended for the "decay chain" describing the
    // sound after the key has been released.
    offBehavior: NoteOffBehavior;
    // How fast/with what waveform should the target value be updated
    modulation: Modulation;
    // The value to be updated
    target: AffectedValue;
    targetFactor: ConstantOrValue;
    // Length of the "cycle" referred to in the modulation descriptions
    periodMS: number;
    // Sustain block: keeps running after reaching its target, until the key is released
    // (VMS_FLAG_ISBLOCKPERSISTENT in the firmware)
    persistent?: boolean;
    // Only for editor, not relevant for actual synth
    visualX: number;
    visualY: number;
}

export type MapFrequency = { type: 'offset', midiNotes: number } | { type: 'fixed', frequencyHz: number };

export interface MapOptions {
    // Note range (closed interval) for which this map should be used. It is valid for multiple maps in the same program
    // to include the same note, in this case multiple voices will be added for a single NoteOn event.
    startNote: number;
    endNote: number;
    noteFrequency: MapFrequency;
    // Scale note volume by this while map is active
    volumeScale: number;
    // Should MIDI pitchbend affect notes handled by this block?
    enablePitchbend: boolean;
    enableStereo: boolean;
    enableVolume: boolean;
    enableDamper: boolean;
    // Glide from the previous note's pitch on the same channel (MAP_ENA_PORTAMENTO; glide time from MIDI CC 5)
    enablePortamento: boolean;
}

export interface BlockMap {
    options: MapOptions;
    // ID of the first block of this map
    startBlock: number;
    // Blocks used by this map
    blocks: Block[];
}

export interface Program {
    maps: BlockMap[];
    name: string;
}

export interface MapReference {
    programId: number;
    mapId: number;
}

export type FullVMSData = Program[];
