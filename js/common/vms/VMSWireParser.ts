import {AmbiguousValue, getConstantScale, VARIABLE_VALUE_DATA} from "./LegacyVMSParser";
import {applyLayout} from "./VMSLayout";
import {
    AffectedValue,
    Block,
    BlockMap,
    ConstantOrValue,
    FullVMSData,
    MapOptions,
    Modulation,
    ModulationType,
    NoteOffBehavior,
    Program,
} from "./VMS";

/*
 * Inverse of VMSWireFormat.buildVMSMessages(), used by "Load from the UD3".
 * The coil streams the same block/map/flush frames that an upload uses.
 */

const PACKET_BLOCK = 1;
const PACKET_MAP_HEADER = 2;
const PACKET_MAP_DATA = 3;
const PACKET_FLUSH = 4;

const MAP_NAME_LENGTH = 18;
const FLAG_PITCHBEND = 0x80;
const FLAG_STEREO = 0x40;
const FLAG_VOLUME = 0x20;
const FLAG_DAMPER = 0x10;
const FLAG_PORTAMENTO = 0x08;
const FLAG_FREQ_MODE = 0x01;

interface WireBlock {
    block: Block;
}

interface WireMap {
    programIndex: number;
    programName: string;
    entries: Array<{options: MapOptions, startBlock: number}>;
}

function readU16(data: Buffer, offset: number) {
    return data.readUInt16LE(offset);
}

function readI16(data: Buffer, offset: number) {
    return data.readInt16LE(offset);
}

function readU32(data: Buffer, offset: number) {
    return data.readUInt32LE(offset);
}

function readI32(data: Buffer, offset: number) {
    return data.readInt32LE(offset);
}

function readName(data: Buffer, offset: number, length: number) {
    const end = data.indexOf(0, offset);
    return data.slice(offset, end >= 0 && end < offset + length ? end : offset + length)
        .toString('utf8')
        .trimEnd();
}

function signExtend12(value: number) {
    value &= 0x0fff;
    return value & 0x0800 ? value - 0x1000 : value;
}

function parseConstOrValue(
    raw: number, flags: number, position: AmbiguousValue, modulation: ModulationType,
): ConstantOrValue {
    const variableFlag = VARIABLE_VALUE_DATA.get(position).flagMask;
    if ((flags & variableFlag) !== 0) {
        // VMS.h RangeParameters: 6 bits value, 2 bits range scale (3 is reserved, the firmware reads it as ×1)
        const scale = (raw >>> 6) & 0x3;
        const result: ConstantOrValue = {
            type: 'value',
            value: raw & 0x3f,
            rangeStart: signExtend12(raw >>> 8),
            rangeEnd: signExtend12(raw >>> 20),
        };
        if (scale === 1 || scale === 2) {
            result.rangeScale = scale;
        }
        return result;
    }
    return {type: 'constant', value: raw / getConstantScale(position, modulation)};
}

function parseBlock(data: Buffer): Block | undefined {
    if (data.length < 45 || data[0] !== PACKET_BLOCK) {
        throw new Error('Invalid VMS block frame');
    }
    const uid = readU32(data, 1);
    const nextBlocks: number[] = [];
    for (let i = 0; i < 4; i++) {
        const id = readU16(data, 5 + 2 * i);
        if (id !== 0xffff) {
            nextBlocks.push(id);
        }
    }
    const offBlockId = readU16(data, 13);
    const offBehavior = data[15] as NoteOffBehavior;
    if (data[16] === 0) {
        // The upload stream ends with a null block that has only a UID.
        return undefined;
    }
    const modulationType = data[16] as ModulationType;
    const target = readU16(data, 17) as AffectedValue;
    const targetFactorRaw = readI32(data, 19);
    const p1 = readI32(data, 23);
    const p2 = readI32(data, 27);
    const p3 = readI32(data, 31);
    const periodMS = readU32(data, 35);
    const flags = readU32(data, 39);

    const targetFactor = parseConstOrValue(targetFactorRaw, flags, AmbiguousValue.targetFactor, modulationType);
    const param1 = parseConstOrValue(p1, flags, AmbiguousValue.param1, modulationType);
    const param2 = parseConstOrValue(p2, flags, AmbiguousValue.param2, modulationType);
    const param3 = parseConstOrValue(p3, flags, AmbiguousValue.param3, modulationType);
    let modulation: Modulation;
    switch (modulationType) {
        case ModulationType.exp:
            modulation = {type: ModulationType.exp, growthFactor: param1};
            break;
        case ModulationType.exp_inverse:
            modulation = {type: ModulationType.exp_inverse, growthFactor: param1};
            break;
        case ModulationType.linear:
            modulation = {type: ModulationType.linear, slope: param1};
            break;
        case ModulationType.sine:
            modulation = {type: ModulationType.sine, scale: param1, offset: param2, timeIncrement: param3};
            break;
        case ModulationType.step:
            modulation = {type: ModulationType.step};
            break;
        case ModulationType.delay:
            modulation = {type: ModulationType.delay};
            break;
        default:
            throw new Error(`Unknown VMS modulation type ${modulationType}`);
    }
    return {
        modulation,
        offBehavior,
        offBlock: offBlockId === 0xffff ? undefined : offBlockId,
        outputBlocks: nextBlocks,
        periodMS,
        persistent: (flags & 0x80000000) !== 0,
        target,
        targetFactor,
        uid,
        visualX: 0,
        visualY: 0,
    };
}

function parseMapEntry(data: Buffer): {options: MapOptions, startBlock: number} {
    if (data.length < 9 || data[0] !== PACKET_MAP_DATA) {
        throw new Error('Invalid VMS map entry frame');
    }
    const startNote = data[1];
    const endNote = data[2];
    const frequencyRaw = readI16(data, 3);
    const flags = data[6];
    return {
        options: {
            enableDamper: (flags & FLAG_DAMPER) !== 0,
            enablePitchbend: (flags & FLAG_PITCHBEND) !== 0,
            enablePortamento: (flags & FLAG_PORTAMENTO) !== 0,
            enableStereo: (flags & FLAG_STEREO) !== 0,
            enableVolume: (flags & FLAG_VOLUME) !== 0,
            endNote,
            noteFrequency: (flags & FLAG_FREQ_MODE) !== 0
                ? {type: 'offset', midiNotes: frequencyRaw}
                : {type: 'fixed', frequencyHz: frequencyRaw},
            startNote,
            volumeScale: data[5] / 255,
        },
        startBlock: readU16(data, 7),
    };
}

function parseMapHeader(data: Buffer): WireMap {
    if (data.length < 29 || data[0] !== PACKET_MAP_HEADER) {
        throw new Error('Invalid VMS map header frame');
    }
    const programIndex = data[6];
    return {
        entries: [],
        programIndex,
        programName: readName(data, 8, MAP_NAME_LENGTH) || `Program ${programIndex + 1}`,
    };
}

function collectBlocks(start: number, blocks: Map<number, Block>): Block[] {
    const result: Block[] = [];
    const seen = new Set<number>();
    const visit = (id: number) => {
        if (seen.has(id)) {
            return;
        }
        const block = blocks.get(id);
        if (!block) {
            return;
        }
        seen.add(id);
        result.push({...block});
        for (const next of block.outputBlocks) {
            visit(next);
        }
        if (block.offBlock !== undefined) {
            visit(block.offBlock);
        }
    };
    visit(start);
    return result;
}

/** Parse a complete readback stream into editor presets. */
/** Number of blocks in a readback (0: the coil's VMS memory is empty) */
export function countVMSBlockFrames(frames: Buffer[]) {
    return frames.filter((frame) => frame.length > 0 && frame[0] === PACKET_BLOCK).length;
}

export function parseVMSFrames(frames: Buffer[]): FullVMSData {
    const blocks = new Map<number, Block>();
    const maps: WireMap[] = [];
    let current: WireMap | undefined;
    for (const frame of frames) {
        if (frame.length === 0) {
            continue;
        }
        switch (frame[0]) {
            case PACKET_BLOCK: {
                const block = parseBlock(frame);
                if (block) {
                    blocks.set(block.uid, block);
                }
                break;
            }
            case PACKET_MAP_HEADER:
                current = parseMapHeader(frame);
                maps.push(current);
                break;
            case PACKET_MAP_DATA:
                if (!current) {
                    throw new Error('VMS map entry without a header');
                }
                current.entries.push(parseMapEntry(frame));
                break;
            case PACKET_FLUSH:
                break;
            default:
                throw new Error(`Unknown VMS readback packet ${frame[0]}`);
        }
    }
    const programs: Program[] = [];
    const programByName = new Map<number, Program>();
    for (const wireMap of maps) {
        for (const entry of wireMap.entries) {
            if (!blocks.has(entry.startBlock)) {
                throw new Error(`VMS map references unknown block ${entry.startBlock}`);
            }
            let program = programByName.get(wireMap.programIndex);
            if (!program) {
                program = {maps: [], name: wireMap.programName};
                programByName.set(wireMap.programIndex, program);
                programs[wireMap.programIndex] = program;
            }
            const map: BlockMap = {
                blocks: collectBlocks(entry.startBlock, blocks),
                options: entry.options,
                startBlock: entry.startBlock,
            };
            applyLayout(map);
            program.maps.push(map);
        }
    }
    return programs.filter((program) => program !== undefined);
}
