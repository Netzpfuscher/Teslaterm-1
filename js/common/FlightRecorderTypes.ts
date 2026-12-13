import {MeterConfig, ScopeTraceConfig, UD3Alarm} from "./IPCConstantsToRenderer";
import {NumericTelemetryMetadata, TelemetryFrame} from "./TelemetryTypes";

export enum FlightEventType {
    data_from_ud3,
    data_to_ud3,
    transmit_error,
    connection_state_change,
}

/**
 * This type is only used at runtime, using the fact that we can quickly "copy" a SharedArrayBuffer to a worker thread
 * (unlike "standard" objects). Therefore, the binary event format can be changed without any concern of breaking
 * existing flight recording files.
 * For some vague thread-safety guarantee, note that we never write to any bytes before the writeIndex (and never
 * decrease the writeIndex), while the export worker only ever reads bytes before the writeIndex.
 */
export interface FlightRecordingBuffer {
    // Event format:
    // type: 1 byte/FlightEventType
    // time: 4 bytes/u32
    // dataLength: 4 bytes/u32
    // data: dataLength bytes/u8[]
    buffer: SharedArrayBuffer;
    initialScopeConfig: FRScopeConfigs;
    initialMeterConfig: FRMeterConfigs;
    writeIndex: number;
}
export const FR_HEADER_BYTES = 1 + 4 + 4;

export enum FRDisplayEventType {
    terminal_data,
    terminal_start_stop,
    telemetry,
    feature_sync,
    set_synth,
    event_info,
    alarm,
    unknown,
}

export function getEventTypeDesc(ev: FRDisplayEventType) {
    switch (ev) {
        case FRDisplayEventType.terminal_data:
            return 'Terminal data';
        case FRDisplayEventType.terminal_start_stop:
            return 'Terminal start/stop';
        case FRDisplayEventType.telemetry:
            return 'Telemetry';
        case FRDisplayEventType.feature_sync:
            return 'Feature sync';
        case FRDisplayEventType.set_synth:
            return 'Synth change';
        case FRDisplayEventType.event_info:
            return 'Event/info';
        case FRDisplayEventType.unknown:
            return 'Unknown';
        case FRDisplayEventType.alarm:
            return 'Alarm';
        default:
            ev satisfies never;
    }
}

interface ParsedEventBase {
    time: number;
    toUD3: boolean;
    desc: string;
}

type ParsedEventExtra = {type: FRDisplayEventType.terminal_data, printed: string} |
    {type: FRDisplayEventType.telemetry, frame: TelemetryFrame} |
    {type: FRDisplayEventType.event_info, infoObject?: any} |
    {type: FRDisplayEventType.alarm, data: UD3Alarm} |
    {
        type: FRDisplayEventType.feature_sync |
            FRDisplayEventType.terminal_start_stop |
            FRDisplayEventType.set_synth |
            FRDisplayEventType.unknown,
    };

export type ParsedEvent = ParsedEventBase & ParsedEventExtra;

export type FREventSet = {
    [K in FRDisplayEventType]: boolean;
};

export function makeEmptyEventSet(): FREventSet {
    return {
        [FRDisplayEventType.terminal_data]: false,
        [FRDisplayEventType.terminal_start_stop]: false,
        [FRDisplayEventType.telemetry]: false,
        [FRDisplayEventType.feature_sync]: false,
        [FRDisplayEventType.set_synth]: false,
        [FRDisplayEventType.event_info]: false,
        [FRDisplayEventType.alarm]: false,
        [FRDisplayEventType.unknown]: false,
    };
}

export const allFREvents = (() => {
    const values: FRDisplayEventType[] = [];
    for (const candidate of Object.values(FRDisplayEventType)) {
        if (typeof(candidate) !== 'string') {
            values.push(candidate);
        }
    }
    return values;
})();

export type FRMeterConfigs = MeterConfig[];
export type FRScopeConfigs = ScopeTraceConfig[];

export interface InitialFRState {
    meterConfigs: FRMeterConfigs;
    traceConfigs: FRScopeConfigs;
}

/**
 * One scope value's memory as saved in the black box: the blocks older than the full-resolution samples, then those
 * samples. Nothing is in both. See ChannelMemory (render/control/scope/ScopeMemory.ts). In the file (and on the way
 * to the viewer) the arrays are base64 of their bytes: StoredMemorySnapshot.
 */
export interface MemorySnapshot {
    // Samples recorded in all (also those no longer kept)
    total: number;
    // Number of the first block in the block arrays
    firstBlock: number;
    // Position of the first full-resolution sample: a block boundary, where the blocks end
    rawFrom: number;
    raw: Float32Array;
    blockMin: Float32Array;
    blockMax: Float32Array;
    blockSum: Float64Array;
    blockSquares: Float64Array;
    // Statistics since the last "Reset stats"
    sinceReset: {min: number, max: number, sum: number, squares: number, count: number};
}

const MEMORY_ARRAYS = ['raw', 'blockMin', 'blockMax', 'blockSum', 'blockSquares'] as const;
type MemoryArray = typeof MEMORY_ARRAYS[number];

export type StoredMemorySnapshot = Omit<MemorySnapshot, MemoryArray> & {[key in MemoryArray]: string};

/** The arrays of a memory snapshot as base64 of their bytes; toBase64 gets the bytes of one array */
export function encodeMemory(memory: MemorySnapshot, toBase64: (bytes: Uint8Array) => string): StoredMemorySnapshot {
    const result: any = {...memory};
    for (const key of MEMORY_ARRAYS) {
        // A typed array, or (sent through socket.io in the browser version) a Buffer of its bytes
        const array: ArrayBufferView = memory[key];
        result[key] = toBase64(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    }
    return result;
}

/** A memory snapshot from its stored form; fromBase64 gives the bytes */
export function decodeMemory(stored: StoredMemorySnapshot, fromBase64: (text: string) => Uint8Array): MemorySnapshot {
    const result: any = {...stored};
    for (const key of MEMORY_ARRAYS) {
        const bytes = fromBase64(stored[key]);
        // Copied, so the array starts on a multiple of its element size
        const buffer = bytes.slice().buffer;
        result[key] = key === 'blockSum' || key === 'blockSquares' ? new Float64Array(buffer) : new Float32Array(buffer);
    }
    return result;
}

/**
 * The scope's memory of one coil, saved with the black box: every recorded value (an hour at full resolution, then
 * hours as blocks), so the viewer shows the same as the scope did when the black box was saved.
 */
export interface ScopeSnapshotOf<Memory> {
    // When it was saved (ms since 1970): the newest sample
    savedAt: number;
    // Samples per second
    rate: number;
    // Registered telemetry (newer firmware)
    telemetry?: {
        metadata: NumericTelemetryMetadata[];
        // Value shown on each scope channel (null: a free slot)
        selected: Array<string | null | undefined>;
        ticks: number;
        values: Array<{name: string, key: string, memory: Memory}>;
    };
    // The old scope channels the UD3 configures itself
    legacy?: {
        ticks: number;
        traces: Array<{config: ScopeTraceConfig, memory: Memory}>;
    };
}

export type ScopeSnapshot = ScopeSnapshotOf<MemorySnapshot>;
export type StoredScopeSnapshot = ScopeSnapshotOf<StoredMemorySnapshot>;

/** The same snapshot with each memory converted */
export function mapScopeMemories<A, B>(snapshot: ScopeSnapshotOf<A>, convert: (memory: A) => B): ScopeSnapshotOf<B> {
    return {
        ...snapshot,
        legacy: snapshot.legacy && {
            ...snapshot.legacy,
            traces: snapshot.legacy.traces.map((trace) => ({...trace, memory: convert(trace.memory)})),
        },
        telemetry: snapshot.telemetry && {
            ...snapshot.telemetry,
            values: snapshot.telemetry.values.map((value) => ({...value, memory: convert(value.memory)})),
        },
    };
}
