import {AffectedValue, Block, BlockId, BlockMap, FullVMSData, KnownValue, MapOptions, Modulation, ModulationType,
    NoteOffBehavior} from "./VMS";
import {retimeBlock, STANDARD_PERIOD_MS} from "./VMSOperations";

const constant = (value: number) => ({type: 'constant' as const, value});

function block(uid: BlockId, x: number, y: number, target: AffectedValue, modulation: Modulation, to: number,
               periodMS: number, extra: Partial<Block> = {}): Block {
    return {
        modulation,
        offBehavior: NoteOffBehavior.NORMAL,
        outputBlocks: [],
        periodMS,
        target,
        targetFactor: constant(to),
        uid,
        visualX: x,
        visualY: y,
        ...extra,
    };
}

const JUMP: Modulation = {type: ModulationType.step};

/**
 * A block that runs again and again, at the standard period: designed at another period, its rate is recalculated so
 * it changes the value the same way over time (VMSOperations.retimeBlock)
 */
function standard(designed: Block): Block {
    return retimeBlock(designed, STANDARD_PERIOD_MS).block;
}

export function makeDefaultOptions(startNote = 0, endNote = 127): MapOptions {
    return {
        enableDamper: false,
        enablePitchbend: true,
        enablePortamento: false,
        enableStereo: true,
        enableVolume: true,
        endNote,
        noteFrequency: {type: 'offset', midiNotes: 0},
        startNote,
        volumeScale: 1,
    };
}

/**
 * The envelope the UD3 uses when a program has no map (VMSDefaults.c): volume jumps to 100 %, stays there while the key
 * is held, and jumps to 0 when it is released. A plain square wave.
 */
export function plainEnvelope(firstId: BlockId, x = 0, y = 0): Block[] {
    return [
        block(firstId, x, y, KnownValue.volume, JUMP, 1, 1, {outputBlocks: [firstId + 1], offBlock: firstId + 2}),
        // Sustain: sets the volume again every 5 ms (the standard period, like the UD3's own default)
        block(firstId + 1, x + 240, y, KnownValue.volume, JUMP, 1, STANDARD_PERIOD_MS,
            {offBlock: firstId + 2, persistent: true}),
        block(firstId + 2, x + 240, y + 150, KnownValue.volume, JUMP, 0, 1,
            {offBehavior: NoteOffBehavior.INVERTED}),
    ];
}

/** Read-only map that ships with Teslaterm */
export function builtInDefaultMap(): FullVMSData {
    return [{
        maps: [{blocks: plainEnvelope(1), options: makeDefaultOptions(), startBlock: 1}],
        name: 'Plain (UD3 built-in)',
    }];
}

export interface Template {
    name: string;
    help: string;
    // Blocks with IDs from firstId on, the first one is the entry
    make: (firstId: BlockId, x: number, y: number) => Block[];
}

export const TEMPLATES: Template[] = [
    {
        help: 'A single block that jumps the volume to 100 %',
        make: (id, x, y) => [block(id, x, y, KnownValue.volume, JUMP, 1, 1)],
        name: 'Empty block',
    },
    {
        help: 'Waits 100 ms, then starts the blocks connected to it. Changes nothing itself: put it in front of a ' +
            'block to start that one later',
        make: (id, x, y) => [block(id, x, y, KnownValue.volume, {type: ModulationType.delay}, 0, 100)],
        name: 'Delay',
    },
    {
        help: 'Volume rises, falls to a sustain level and fades out after the key is released',
        // A linear attack (0 to 100 % in 40 ms; designed as +5 % every 2 ms)
        make: (id, x, y) => [
            standard(block(id, x, y, KnownValue.volume, {slope: constant(0.05), type: ModulationType.linear}, 1, 2,
                {offBlock: id + 3, outputBlocks: [id + 1]})),
            standard(block(id + 1, x + 240, y, KnownValue.volume,
                {growthFactor: constant(0.95), type: ModulationType.exp}, 0.6, 5,
                {offBlock: id + 3, outputBlocks: [id + 2]})),
            block(id + 2, x + 480, y, KnownValue.volume, JUMP, 0.6, STANDARD_PERIOD_MS,
                {offBlock: id + 3, persistent: true}),
            standard(block(id + 3, x + 240, y + 150, KnownValue.volume,
                {growthFactor: constant(0.85), type: ModulationType.exp}, 0, 5,
                {offBehavior: NoteOffBehavior.INVERTED})),
        ],
        name: 'Attack · decay · release',
    },
    {
        help: 'Full volume, frequency wobbles by ±2 % at about 6 Hz while the key is held',
        // Notes start at 0 % volume, so the first block turns the volume on
        make: (id, x, y) => [
            block(id, x, y, KnownValue.volume, JUMP, 1, 1, {offBlock: id + 2, outputBlocks: [id + 1]}),
            // Designed as 31 steps every 10 ms
            standard(block(id + 1, x + 240, y, KnownValue.frequency, {
                offset: constant(1), scale: constant(0.02), timeIncrement: constant(31), type: ModulationType.sine,
            }, 1, 10, {offBlock: id + 2})),
            block(id + 2, x + 240, y + 150, KnownValue.volume, JUMP, 0, 1, {offBehavior: NoteOffBehavior.INVERTED}),
        ],
        name: 'Vibrato',
    },
    {
        help: 'Starts loud and decays like a plucked string',
        make: (id, x, y) => [
            block(id, x, y, KnownValue.volume, JUMP, 1, 1, {offBlock: id + 2, outputBlocks: [id + 1]}),
            // Designed as ×0.93 every 10 ms
            standard(block(id + 1, x + 240, y, KnownValue.volume,
                {growthFactor: constant(0.93), type: ModulationType.exp}, 0, 10, {offBlock: id + 2})),
            block(id + 2, x + 240, y + 150, KnownValue.volume, JUMP, 0, 1, {offBehavior: NoteOffBehavior.INVERTED}),
        ],
        name: 'Pluck',
    },
];

export function makeRange(firstId: BlockId, startNote: number, endNote: number): BlockMap {
    return {blocks: plainEnvelope(firstId), options: makeDefaultOptions(startNote, endNote), startBlock: firstId};
}
