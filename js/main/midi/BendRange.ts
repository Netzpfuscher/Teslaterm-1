import {MidiEvent} from "midi-file";

/*
 * Pitch bend range: the UD3 always bends by ±2 semitones (MidiProcessor.c stores the range a song sets with RPN 0 but
 * doesn't use it, firmware request in docs 07). So Teslaterm keeps track of each channel's range and scales the bend
 * values to it: up to ±2 semitones exact, larger bends are capped at ±2 (instead of all bends being too small).
 */

const UD3_BEND_RANGE = 2;
const CHANNELS = 16;
const CC_DATA_COARSE = 6;
const CC_DATA_FINE = 38;
const CC_RPN_LSB = 100;
const CC_RPN_MSB = 101;
const CC_NRPN_LSB = 98;
const CC_NRPN_MSB = 99;
const BEND_MAX = 8191;
const BEND_MIN = -8192;

interface ChannelRPN {
    msb: number;
    lsb: number;
    // Range in semitones
    range: number;
}

function freshState(): ChannelRPN[] {
    return [...Array(CHANNELS)].map(() => ({lsb: 127, msb: 127, range: UD3_BEND_RANGE}));
}

let state = freshState();

/** Follows RPN 0 (pitch bend range) messages; returns nothing, the messages still go to the coils */
function track(channels: ChannelRPN[], event: MidiEvent) {
    if (event.type !== 'controller') {
        return;
    }
    const channel = channels[event.channel];
    switch (event.controllerType) {
        case CC_RPN_MSB:
            channel.msb = event.value;
            break;
        case CC_RPN_LSB:
            channel.lsb = event.value;
            break;
        case CC_NRPN_MSB:
        case CC_NRPN_LSB:
            // An NRPN deselects the RPN
            channel.msb = 127;
            channel.lsb = 127;
            break;
        case CC_DATA_COARSE:
            if (channel.msb === 0 && channel.lsb === 0) {
                channel.range = event.value;
            }
            break;
        case CC_DATA_FINE:
            if (channel.msb === 0 && channel.lsb === 0) {
                channel.range = Math.floor(channel.range) + event.value / 100;
            }
            break;
    }
}

/** A MIDI event on its way to the coils: notes the bend range, and scales pitch bends to the UD3's fixed range */
export function adaptForUD3(event: MidiEvent): MidiEvent {
    if (event.type === 'controller') {
        track(state, event);
        return event;
    } else if (event.type === 'pitchBend') {
        const range = state[event.channel].range;
        if (range === UD3_BEND_RANGE) {
            return event;
        }
        const value = Math.max(BEND_MIN, Math.min(BEND_MAX, Math.round(event.value * range / UD3_BEND_RANGE)));
        return {...event, value};
    }
    return event;
}

/** Jumping in a song: the bend ranges as the events before the position set them */
export function setBendRangesFrom(events: Iterable<MidiEvent>) {
    const channels = freshState();
    for (const event of events) {
        track(channels, event);
    }
    state = channels;
}

/** A new song (or live input): every channel back to the UD3's range */
export function resetBendRanges() {
    state = freshState();
}
