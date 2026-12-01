export interface MidiConfig {
    readonly runMidiServer: boolean;
    readonly port: number;
    readonly localName: string;
    readonly bonjourName: string;
}

export interface NetSidConfig {
    readonly enabled: boolean;
    readonly port: number;
}

export enum PhysicalMixerType {
    none,
    behringer_x_touch,
}

export const PHYSICAL_MIXER_TYPES = [PhysicalMixerType.none, PhysicalMixerType.behringer_x_touch];

export function getMixerTypeName(type: PhysicalMixerType) {
    switch (type) {
        case PhysicalMixerType.none:
            return 'None';
        case PhysicalMixerType.behringer_x_touch:
            return 'Behringer X-Touch';
    }
}

export interface PhysicalMixerConfig {
    type: PhysicalMixerType;
    ip: string;
    port: number;
}

export interface AdvancedOptions {
    midiOptions: MidiConfig;
    netSidOptions: NetSidConfig;
    mixerOptions: PhysicalMixerConfig;
    enableMIDIInput: boolean;
    // VMS presets loaded at startup (.tcf, .vms.json or .mcf); none = the built-in default
    vmsFile?: string;
    // HVSC song length database (Songlengths.md5) for the length of .sid tunes
    sidSongLengthsFile?: string;
}

