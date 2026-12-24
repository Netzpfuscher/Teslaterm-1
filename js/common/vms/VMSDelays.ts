import {Block, BlockId, BlockMap, FullVMSData, KnownValue, ModulationType} from "./VMS";
import {COLUMN_STEP} from "./VMSLayout";

/*
 * Jump and Delay blocks. UD3 firmware with the feature vms_delay_block runs a Jump at once when it starts and has the
 * Delay block (VMS_DELAY), which changes nothing: it waits its period once and then starts its next blocks. Older
 * firmware has no Delay, and its Jump first waits one period before it sets its value; presets made for it use that
 * wait as a delay.
 */

/** Jumps of old presets that wait longer than this get a Delay block in front; shorter waits are dropped */
export const OLD_JUMP_WAIT_MS = 10;

/** Period of a Jump that runs once: unused by current firmware, older firmware waits it (1 ms: the least it can) */
export const INSTANT_JUMP_PERIOD_MS = 1;

export function isDelay(block: Block) {
    return block.modulation.type === ModulationType.delay;
}

/** A Jump that runs once (not sustain): sets its value and starts its next blocks */
export function isInstantJump(block: Block) {
    return block.modulation.type === ModulationType.step && !block.persistent;
}

/** Does the block's period matter on current firmware (not for a Jump that runs once) */
export function usesPeriod(block: Block) {
    return !isInstantJump(block);
}

/** Does the block change its target (a Delay changes nothing) */
export function changesValue(block: Block) {
    return !isDelay(block);
}

function isHelper(value: KnownValue) {
    return value >= KnownValue.circ1 && value <= KnownValue.circ4;
}

/**
 * A Jump that sets a helper value to itself (helper "as it is"): it changes nothing. On old firmware this is a wait of
 * its period (what Teslaterm sends such firmware for a Delay that can't be merged into a Jump).
 */
function isNoOpJump(block: Block) {
    const factor = block.targetFactor;
    return isInstantJump(block) && isHelper(block.target) && factor.type === 'value' && factor.value === block.target &&
        factor.rangeStart === factor.rangeEnd;
}

function replaceReferences(map: BlockMap, from: BlockId, to: BlockId) {
    if (map.startBlock === from) {
        map.startBlock = to;
    }
    for (const block of map.blocks) {
        block.outputBlocks = block.outputBlocks.map((id) => id === from ? to : id);
        if (block.offBlock === from) {
            block.offBlock = to;
        }
    }
}

function nextFreeId(programs: FullVMSData) {
    let max = 0;
    programs.forEach((p) => p.maps.forEach((m) => m.blocks.forEach((b) => max = Math.max(max, b.uid))));
    return max + 1;
}

export interface JumpConversion {
    programIndex: number;
    programName: string;
    // The Jump that waited
    jumpId: BlockId;
    // The Delay block that waits now (the Jump itself if it changed nothing and became the Delay)
    delayId: BlockId;
    waitMS: number;
}

/**
 * Presets of the time when a Jump first waited its period (.tcf before version 2, .vms.json, .mcf, a readback from
 * firmware without vms_delay_block), changed in place to do the same with Delay blocks:
 * - A Jump that runs once and waits more than OLD_JUMP_WAIT_MS gets a Delay of that time in front of it. What led to
 *   the Jump (incl. the start of the range and off outputs) leads to the Delay, the Delay's next block is the Jump, and
 *   the Delay has the Jump's off block, so releasing the key during the wait does what it did. The Delay takes the
 *   Jump's place in the graph, the blocks from there on move one column to the right.
 * - A Jump that only sets a helper value to itself becomes a Delay (Teslaterm sends that to old firmware for a Delay).
 * - Shorter waits are dropped (the Jump just happens at once now), as are those of sustain Jumps (they set their
 *   value at once now, then every period as before).
 */
export function convertOldJumps(programs: FullVMSData): JumpConversion[] {
    const result: JumpConversion[] = [];
    let nextId = nextFreeId(programs);
    programs.forEach((program, programIndex) => program.maps.forEach((map) => {
        // From right to left, so the column put in for one Delay doesn't move the place of the next one
        const waiting = map.blocks.filter((b) => isInstantJump(b) && b.periodMS > OLD_JUMP_WAIT_MS)
            .sort((a, b) => b.visualX - a.visualX || a.uid - b.uid);
        for (const jump of waiting) {
            const entry = {jumpId: jump.uid, programIndex, programName: program.name, waitMS: jump.periodMS};
            if (isNoOpJump(jump)) {
                jump.modulation = {type: ModulationType.delay};
                jump.targetFactor = {type: 'constant', value: 0};
                result.push({...entry, delayId: jump.uid});
                continue;
            }
            const delay: Block = {
                modulation: {type: ModulationType.delay},
                offBehavior: jump.offBehavior,
                offBlock: jump.offBlock,
                outputBlocks: [jump.uid],
                periodMS: jump.periodMS,
                target: jump.target,
                targetFactor: {type: 'constant', value: 0},
                uid: nextId++,
                visualX: jump.visualX,
                visualY: jump.visualY,
            };
            replaceReferences(map, jump.uid, delay.uid);
            const column = jump.visualX;
            for (const block of map.blocks) {
                if (block.visualX >= column) {
                    block.visualX += COLUMN_STEP;
                }
            }
            map.blocks.push(delay);
            jump.periodMS = INSTANT_JUMP_PERIOD_MS;
            result.push({...entry, delayId: delay.uid});
        }
    }));
    return result;
}

/** Do these presets have Delay blocks (which firmware without vms_delay_block doesn't know) */
export function usesDelayBlocks(programs: FullVMSData) {
    return programs.some((p) => p.maps.some((m) => m.blocks.some(isDelay)));
}

/**
 * The presets as firmware without vms_delay_block needs them (a copy), with the same timing:
 * - A Delay whose only next block is a Jump that runs once, and nothing else leads to that Jump: the Jump takes the
 *   Delay's place, with the Delay's time and off block (old firmware's Jump waits its period, then jumps).
 * - Any other Delay becomes a Jump that sets helper value 1 to itself, with the Delay's time: on old firmware it waits,
 *   changes nothing and starts the next blocks. Exact, whether the program uses helper value 1 or not (it's read and
 *   written in the same step).
 * A Jump without a Delay keeps its short period, which old firmware waits before it jumps.
 */
export function withoutDelayBlocks(programs: FullVMSData): FullVMSData {
    return programs.map((program) => ({
        ...program,
        maps: program.maps.map((map) => {
            if (!map.blocks.some(isDelay)) {
                return map;
            }
            const copy: BlockMap = {...map, blocks: map.blocks.map((b) => ({...b, outputBlocks: [...b.outputBlocks]}))};
            const merged = new Set<BlockId>();
            for (const delay of copy.blocks.filter(isDelay)) {
                const next = delay.outputBlocks.length === 1 ?
                    copy.blocks.find((b) => b.uid === delay.outputBlocks[0]) : undefined;
                const onlyFromDelay = next !== undefined && copy.startBlock !== next.uid && copy.blocks.every((b) =>
                    b.offBlock !== next.uid && (b === delay || !b.outputBlocks.includes(next.uid)));
                if (next && next !== delay && isInstantJump(next) && !merged.has(next.uid) && onlyFromDelay) {
                    next.periodMS = delay.periodMS;
                    next.offBlock = delay.offBlock;
                    next.offBehavior = delay.offBehavior;
                    copy.blocks = copy.blocks.filter((b) => b !== delay);
                    replaceReferences(copy, delay.uid, next.uid);
                    merged.add(next.uid);
                } else {
                    delay.modulation = {type: ModulationType.step};
                    delay.persistent = false;
                    delay.target = KnownValue.circ1;
                    delay.targetFactor = {rangeEnd: 0, rangeStart: 0, type: 'value', value: KnownValue.circ1};
                }
            }
            return copy;
        }),
    }));
}
