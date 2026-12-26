import {
    Block,
    BlockId,
    BlockIO,
    BlockMap,
    BlockOutput,
    ConstantOrValue,
    FullVMSData,
    KnownValue,
    Modulation,
    ModulationType,
    NoteOffBehavior, Program,
} from "./VMS";
import {INSTANT_JUMP_PERIOD_MS, isDelay, usesPeriod} from "./VMSDelays";
import {sineSwingRuns} from "./VMSUnits";

export function findBlockIndex(blocks: Block[], block: BlockId) {
    return blocks.findIndex((b) => b.uid === block);
}

export function findBlock(blocks: Block[], block: BlockId) {
    return blocks[findBlockIndex(blocks, block)];
}

export function removeConnectionAt(from: Block, to: BlockOutput) {
    if (to === 'off') {
        from.offBlock = undefined;
    } else {
        from.outputBlocks = from.outputBlocks.filter((_, i) => i !== to);
    }
}

export function removeConnectionTo(from: Block, to: BlockId) {
    if (from.offBlock === to) {
        from.offBlock = undefined;
    }
    from.outputBlocks = from.outputBlocks.filter((b) => b !== to);
}

export function removeConnectionsTo(blocks: Block[], to: BlockId) {
    blocks.forEach((b) => removeConnectionTo(b, to));
}

export function deleteBlock(blocks: Block[], toRemove: BlockId) {
    removeConnectionsTo(blocks, toRemove);
    blocks[findBlockIndex(blocks, toRemove)] = blocks[blocks.length - 1];
    blocks.pop();
}

export function makeDefaultBlock(id: BlockId): Block {
    return {
        modulation: {type: ModulationType.step},
        offBehavior: NoteOffBehavior.NORMAL,
        outputBlocks: [],
        periodMS: 1,
        target: KnownValue.frequency,
        targetFactor: {type: 'constant', value: 1},
        uid: id,
        visualX: 0,
        visualY: 0,
    };
}

export function makeDefaultMap(startId: BlockId): BlockMap {
    return {
        blocks: [makeDefaultBlock(startId)],
        options: {
            // TODO (Thorben) good defaults
            enableDamper: true,
            enablePitchbend: true,
            enablePortamento: false,
            enableStereo: true,
            enableVolume: true,
            endNote: 127,
            noteFrequency: {type: 'offset', midiNotes: 0},
            startNote: 0,
            volumeScale: 1,
        },
        startBlock: startId,
    };
}

export function makeDefaultProgram(startId: BlockId): Program {
    return {maps: [makeDefaultMap(startId)], name: 'New Program'};
}

export function findFreeId(programs: FullVMSData): BlockId {
    const usedIds = programs.flatMap((p) => p.maps).flatMap((m) => m.blocks).map((b) => b.uid);
    if (usedIds.length === 0) {
        return 0;
    } else {
        return Math.max(...usedIds) + 1;
    }
}

export function addConnection(blocks: Block[], blockA: BlockId, connA: BlockIO, blockB: BlockId, connB: BlockIO) {
    if ((connA === 'in') === (connB === 'in') || blockA === blockB) {
        // Input to input or output to output, both not valid
        return;
    }
    const [fromBlock, fromIO, toBlock] = (() => {
        if (connA === 'in') {
            return [findBlock(blocks, blockB), connB as BlockOutput, findBlock(blocks, blockA)];
        } else {
            return [findBlock(blocks, blockA), connA, findBlock(blocks, blockB)];
        }
    })();
    // TODO what about "complex" decay chains? Shouldn't all children of off-blocks also be off-blocks?
    const correctOffBehavior = fromIO === 'off' ? NoteOffBehavior.INVERTED : NoteOffBehavior.NORMAL;
    if (toBlock.offBehavior !== correctOffBehavior) {
        removeConnectionsTo(blocks, toBlock.uid);
        toBlock.offBehavior = correctOffBehavior;
    }
    if (fromIO === 'off') {
        fromBlock.offBlock = toBlock.uid;
    } else if (!fromBlock.outputBlocks.includes(toBlock.uid)) {
        fromBlock.outputBlocks.push(toBlock.uid);
    }
}

export function makeInitialModulation(type: ModulationType, existing: Modulation): Modulation {
    if (type === existing.type) { return existing; }
    const constant = (v: number): ConstantOrValue => ({type: 'constant', value: v});
    switch (type) {
        case ModulationType.step:
        case ModulationType.delay:
            return {type};
        case ModulationType.exp:
            return {type, growthFactor: constant(1.1)};
        case ModulationType.exp_inverse:
            // Above 1 the firmware jumps straight to the target (VMS.c, VMS_EXP_INV)
            return {type, growthFactor: constant(0.9)};
        case ModulationType.linear:
            return {type, slope: constant(0.05)};
        case ModulationType.sine:
            // ±5 % around 100 % (a centre of 0 would leave the value at 0 for half of every swing)
            return {type, scale: constant(0.05), offset: constant(1), timeIncrement: constant(20)};
    }
}

/** Time of a new Delay block */
export const DEFAULT_DELAY_MS = 100;

/**
 * A block changed to another type, with a period that fits: a new Delay waits DEFAULT_DELAY_MS, a Jump that runs once
 * gets INSTANT_JUMP_PERIOD_MS (its period isn't used), and a block whose period wasn't a rate before (a Delay's wait, a
 * Jump's unused period) runs every STANDARD_PERIOD_MS.
 */
export function changeBlockType(block: Block, type: ModulationType): Partial<Block> {
    if (type === block.modulation.type) {
        return {};
    }
    const modulation = makeInitialModulation(type, block.modulation);
    if (type === ModulationType.delay) {
        // A Delay changes nothing: no target value (a variable left there would count as used)
        return {modulation, periodMS: DEFAULT_DELAY_MS, persistent: false, targetFactor: {type: 'constant', value: 0}};
    } else if (type === ModulationType.step && !block.persistent) {
        return {modulation, periodMS: INSTANT_JUMP_PERIOD_MS};
    } else if (isDelay(block) || !usesPeriod(block)) {
        return {modulation, periodMS: STANDARD_PERIOD_MS};
    }
    return {modulation, periodMS: Math.max(STANDARD_PERIOD_MS, block.periodMS)};
}

/** Sustain on or off; a Jump's period only counts while it sustains (how often it sets its value again) */
export function setSustain(block: Block, on: boolean): Partial<Block> {
    if (block.modulation.type === ModulationType.step) {
        return {periodMS: on ? Math.max(STANDARD_PERIOD_MS, block.periodMS) : INSTANT_JUMP_PERIOD_MS, persistent: on};
    }
    return {persistent: on};
}

function cleanVMSMap(map: BlockMap, firstBlock: BlockId): BlockId {
    let nextBlock = firstBlock;
    const blockMap = new Map<BlockId, BlockId>();
    for (const block of map.blocks) {
        blockMap.set(block.uid, nextBlock);
        ++nextBlock;
    }
    const getNewId = (oldId: BlockId) => {
        if (oldId === undefined) { return undefined; }
        if (!blockMap.has(oldId)) { throw new Error(`Unknown block ID ${oldId}`); }
        return blockMap.get(oldId);
    };
    map.startBlock = getNewId(map.startBlock);
    for (const block of map.blocks) {
        block.outputBlocks = block.outputBlocks.map(getNewId);
        block.offBlock = getNewId(block.offBlock);
    }
    return nextBlock;
}

export function cleanVMSConfig(programs: FullVMSData) {
    const newPrograms = structuredClone(programs);
    // Avoid using block ID 0 for now, it looks like the VMS code sometimes uses this as the invalid block ID, e.g. for
    // the off-block. TODO (Thorben) is this intended?
    let nextBlock = 1;
    for (const program of newPrograms) {
        for (const map of program.maps) {
            nextBlock = cleanVMSMap(map, nextBlock);
        }
    }
    return newPrograms;
}

/** Teslaterm keeps block periods at this or more (the UD3's VMS task calls VMS_run every 1 ms) */
export const MIN_PERIOD_MS = 5;
/** Period of new blocks that run again and again (and of the templates): the same as the minimum */
export const STANDARD_PERIOD_MS = MIN_PERIOD_MS;

/** The sine step per period that comes closest to the swing length (in ms) of `steps` at `fromMS` when run at `toMS` */
function sineStepFor(steps: number, fromMS: number, toMS: number) {
    const swingMS = sineSwingRuns(Math.trunc(steps)) * fromMS;
    const guess = steps * toMS / fromMS;
    let best = Math.max(1, Math.round(guess));
    for (let candidate = 1; candidate <= 510; ++candidate) {
        const error = Math.abs(sineSwingRuns(candidate) * toMS - swingMS);
        const bestError = Math.abs(sineSwingRuns(best) * toMS - swingMS);
        if (error < bestError || (error === bestError && Math.abs(candidate - guess) < Math.abs(best - guess))) {
            best = candidate;
        }
    }
    return best;
}

/**
 * The block run at another period, with its rate per period recalculated so the curve stays the same (exponential:
 * factor^(new / old period), to the UD3's 3 decimals; linear: step × new / old; sine: the step whose swing takes the
 * same time, as far as whole periods allow). A rate taken from a variable can't be recalculated (`variable`).
 */
export function retimeBlock(block: Block, periodMS: number): {block: Block, variable: boolean} {
    const ratio = periodMS / Math.max(block.periodMS, 0.001);
    let variable = false;
    const scale = (value: ConstantOrValue, apply: (v: number) => number): ConstantOrValue => {
        if (value.type !== 'constant') {
            variable = true;
            return value;
        }
        return {type: 'constant', value: apply(value.value)};
    };
    const m = block.modulation;
    let modulation: Modulation = m;
    switch (m.type) {
        case ModulationType.exp:
        case ModulationType.exp_inverse:
            modulation = {...m, growthFactor: scale(m.growthFactor, (g) => +Math.pow(Math.max(0, g), ratio).toFixed(3))};
            break;
        case ModulationType.linear:
            modulation = {...m, slope: scale(m.slope, (s) => s * ratio)};
            break;
        case ModulationType.sine:
            modulation = {...m, timeIncrement: scale(m.timeIncrement, (t) => sineStepFor(t, block.periodMS, periodMS))};
            break;
        case ModulationType.step:
        case ModulationType.delay:
            break;
    }
    return {block: {...block, modulation, periodMS}, variable};
}

/**
 * Blocks that run every period (not Delays and Jumps that run once: they run only once) with a period below
 * MIN_PERIOD_MS get MIN_PERIOD_MS, with their rate recalculated so the curve stays the same (retimeBlock). Returns a
 * description of each changed block.
 */
export function enforceMinPeriod(programs: FullVMSData): string[] {
    const changes: string[] = [];
    programs.forEach((program) => program.maps.forEach((map) => map.blocks.forEach((block) => {
        if (!(block.periodMS < MIN_PERIOD_MS) || isDelay(block) || !usesPeriod(block)) {
            return;
        }
        const old = block.periodMS;
        const retimed = retimeBlock(block, MIN_PERIOD_MS);
        Object.assign(block, retimed.block);
        changes.push(`"${program.name}" block #${block.uid}: ${old} ms → ${MIN_PERIOD_MS} ms` +
            (retimed.variable ? ' (its rate comes from a variable and was not recalculated)' : ''));
    })));
    return changes;
}
