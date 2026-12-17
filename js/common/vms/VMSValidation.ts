import {Block, BlockId, BlockMap, ConstantOrValue, KnownValue, ModulationType, NoteOffBehavior, Program} from "./VMS";
import {MODULATION_INFO, targetInfo} from "./VMSUnits";

/**
 * start: first block of the range. normal: runs while the key is held. inverted: release chain, starts when the key is
 * released (reached through an "off" output). both: reached both ways, which is not allowed.
 */
export type BlockRole = 'start' | 'normal' | 'inverted' | 'unconnected' | 'both';

export function findIn(map: BlockMap, id: BlockId | undefined): Block | undefined {
    return id === undefined ? undefined : map.blocks.find((b) => b.uid === id);
}

function walk(map: BlockMap, starts: BlockId[]): Set<BlockId> {
    const seen = new Set<BlockId>();
    const todo = [...starts];
    while (todo.length > 0) {
        const id = todo.pop();
        const block = findIn(map, id);
        if (!block || seen.has(id)) {
            continue;
        }
        seen.add(id);
        if (!block.persistent) {
            todo.push(...block.outputBlocks);
        }
    }
    return seen;
}

export function computeRoles(map: BlockMap): Map<BlockId, BlockRole> {
    const normal = walk(map, [map.startBlock]);
    const offStarts: BlockId[] = [];
    for (const id of normal) {
        const offBlock = findIn(map, id)?.offBlock;
        if (offBlock !== undefined) {
            offStarts.push(offBlock);
        }
    }
    const inverted = walk(map, offStarts);
    const roles = new Map<BlockId, BlockRole>();
    for (const block of map.blocks) {
        const n = normal.has(block.uid);
        const i = inverted.has(block.uid);
        roles.set(block.uid, n && i ? 'both' : block.uid === map.startBlock ? 'start' : n ? 'normal' :
            i ? 'inverted' : 'unconnected');
    }
    return roles;
}

/**
 * Keeps the firmware's note-off behaviour in line with the graph (release-chain blocks are INVERTED), and drops the
 * next blocks of sustain blocks (the firmware never starts them).
 */
export function normalizeMap(map: BlockMap) {
    for (const block of map.blocks) {
        if (block.persistent && block.outputBlocks.length > 0) {
            block.outputBlocks = [];
        }
    }
    const roles = computeRoles(map);
    for (const block of map.blocks) {
        const inverted = roles.get(block.uid) === 'inverted';
        block.offBehavior = inverted ? NoteOffBehavior.INVERTED : NoteOffBehavior.NORMAL;
        if (inverted && block.persistent) {
            // A release block can't be held: nothing releases it (sustain is only for blocks while the key is held)
            block.persistent = false;
        }
    }
}

export interface Issue {
    // info: not a problem, just worth knowing
    level: 'error' | 'warning' | 'info';
    message: string;
    mapIndex?: number;
    blockId?: BlockId;
}

/** Ranges of a program whose notes overlap (each pair once, by index) */
export function rangeCollisions(program: Program): Array<[number, number]> {
    const result: Array<[number, number]> = [];
    program.maps.forEach((map, a) => {
        for (let b = a + 1; b < program.maps.length; ++b) {
            const x = map.options;
            const y = program.maps[b].options;
            if (x.startNote <= y.endNote && y.startNote <= x.endNote) {
                result.push([a, b]);
            }
        }
    });
    return result;
}

/*
 * Stuck-note check: a small simulation of the firmware's VMS (VMS.c) over the sets of blocks that can run at the same
 * time.
 * - A block that reaches its target starts its next blocks and ends. A sustain block keeps running instead (and never
 *   starts next blocks). A sine never reaches its target, so it runs until the key is released.
 * - Releasing the key ends every running (normal) block and starts its off block. A block without an off block sets
 *   the voice to 0 for a moment, but the release blocks of the other running blocks keep going.
 * - The note ends when the volume (or the ontime) is 0. If no block is left running while the volume is up, nothing
 *   ever changes it again: the note is stuck until its voice is reused.
 * Values are tracked as "zero / not zero" from the targets of the blocks that finished, which is enough for envelopes.
 */

interface SimState {
    // Running blocks, sorted; "<id>" = still moving towards its target, "<id>!" = settled (sustain block at its
    // target, or a sine)
    running: string[];
    volumeZero: boolean;
    ontimeZero: boolean;
    // The block that finished last (for the messages)
    last?: BlockId;
}

const MAX_STATES = 3000;

function isZero(factor: ConstantOrValue) {
    // A value taken from a controller etc. may be 0: give it the benefit of the doubt
    return factor.type === 'constant' ? factor.value === 0 : factor.rangeStart <= 0;
}

function stateKey(state: SimState) {
    return state.running.join(',') + (state.volumeZero ? 'V' : 'v') + (state.ontimeZero ? 'O' : 'o');
}

function silent(state: SimState) {
    return state.volumeZero || state.ontimeZero;
}

interface Simulation {
    stuck?: SimState;
    // All states that were reached (without the stuck one)
    states: SimState[];
    incomplete: boolean;
}

function entryFor(map: BlockMap, id: BlockId) {
    const block = findIn(map, id);
    return block?.modulation.type === ModulationType.sine ? `${id}!` : `${id}`;
}

function addEntries(map: BlockMap, running: string[], ids: BlockId[]) {
    const result = [...running];
    for (const id of ids) {
        const entry = entryFor(map, id);
        // The firmware starts a block twice if two blocks lead to it; more copies don't change the outcome
        if (findIn(map, id) && result.filter((e) => e === entry).length < 2) {
            result.push(entry);
        }
    }
    return result.sort();
}

function applyTarget(state: SimState, block: Block): SimState {
    const result = {...state, last: block.uid};
    if (block.target === KnownValue.volume) {
        result.volumeZero = isZero(block.targetFactor);
    } else if (block.target === KnownValue.onTime) {
        result.ontimeZero = isZero(block.targetFactor);
    }
    return result;
}

/** Runs the blocks until nothing changes any more, in every possible order */
function simulate(map: BlockMap, start: SimState, budget: {left: number}): Simulation {
    const seen = new Set<string>();
    const states: SimState[] = [];
    const todo = [start];
    let incomplete = false;
    while (todo.length > 0) {
        const state = todo.pop();
        const key = stateKey(state);
        if (seen.has(key)) {
            continue;
        }
        if (--budget.left < 0) {
            incomplete = true;
            break;
        }
        seen.add(key);
        states.push(state);
        const moving = [...new Set(state.running.filter((e) => !e.endsWith('!')))];
        if (moving.length === 0) {
            // Nothing changes any more. Without running blocks, the note ends only if it is silent already.
            if (state.running.length === 0 && !silent(state)) {
                return {incomplete, states, stuck: state};
            }
            continue;
        }
        for (const entry of moving) {
            const block = findIn(map, Number(entry));
            const index = state.running.indexOf(entry);
            const rest = [...state.running.slice(0, index), ...state.running.slice(index + 1)];
            const after = applyTarget(state, block);
            if (block.persistent) {
                todo.push({...after, running: [...rest, `${block.uid}!`].sort()});
            } else {
                todo.push({...after, running: addEntries(map, rest, block.outputBlocks)});
            }
        }
    }
    return {incomplete, states};
}

/**
 * Blocks that can run at the same time and change the same value (e.g. two paths that both change the volume): they
 * overwrite each other every period. Returns each pair once.
 */
function writeConflicts(map: BlockMap, states: SimState[]): Array<[Block, Block]> {
    const result = new Map<string, [Block, Block]>();
    for (const state of states) {
        const blocks = state.running.map((e) => findIn(map, Number(e.replace('!', '')))).filter((b) => b);
        for (let i = 0; i < blocks.length; ++i) {
            for (let j = i + 1; j < blocks.length; ++j) {
                const [a, b] = blocks[i].uid <= blocks[j].uid ? [blocks[i], blocks[j]] : [blocks[j], blocks[i]];
                if (a.target === b.target && (a.uid !== b.uid || a.modulation.type !== ModulationType.step)) {
                    result.set(`${a.uid}/${b.uid}`, [a, b]);
                }
            }
        }
    }
    return [...result.values()];
}

function list(ids: BlockId[]) {
    const unique = [...new Set(ids)].map((id) => `#${id}`);
    return unique.length <= 1 ? unique.join('') : unique.slice(0, -1).join(', ') + ' and ' + unique[unique.length - 1];
}

function checkStuckNotes(map: BlockMap, label: string, mapIndex: number): Issue[] {
    const issues: Issue[] = [];
    const budget = {left: MAX_STATES};
    // VMSW_startNote: volume starts at 0, ontime at 100 %
    const held = simulate(map, {
        ontimeZero: false, running: addEntries(map, [], [map.startBlock]), volumeZero: true,
    }, budget);
    if (held.stuck) {
        const last = held.stuck.last;
        issues.push({
            blockId: last,
            level: 'error',
            mapIndex,
            message: `${label}: while the key is held, all blocks can finish${last !== undefined ? ` (the last one is ` +
                `#${last})` : ''} with the volume still up. Nothing ends the note then: it gets stuck. Make the last ` +
                'block a sustain block, or bring the volume to 0 at the end.',
        });
    }
    const allStates = [...held.states];
    // Releasing the key at any point of the held part
    const checkedReleases = new Set<string>();
    for (const state of held.states) {
        if (state.running.length === 0) {
            continue;
        }
        const ids = state.running.map((e) => Number(e.replace('!', '')));
        const offBlocks = ids.map((id) => findIn(map, id)?.offBlock).filter((id) => id !== undefined);
        if (offBlocks.length === 0) {
            // Every running block sets the voice to 0: the note stops at once
            continue;
        }
        const releaseStart: SimState = {...state, last: undefined, running: addEntries(map, [], offBlocks)};
        const key = stateKey(releaseStart);
        if (checkedReleases.has(key)) {
            continue;
        }
        checkedReleases.add(key);
        const release = simulate(map, releaseStart, budget);
        allStates.push(...release.states);
        held.incomplete ||= release.incomplete;
        const settledLoud = release.states.find((s) =>
            s.running.length > 0 && s.running.every((e) => e.endsWith('!')) && !silent(s));
        const stuck = release.stuck || settledLoud;
        if (stuck) {
            issues.push({
                blockId: offBlocks[0],
                level: 'error',
                mapIndex,
                message: `${label}: if the key is released while ${list(ids)} ${ids.length > 1 ? 'run' : 'runs'}, ` +
                    `the release blocks (starting with ${list(offBlocks)}) ${stuck === settledLoud ?
                        'keep running' : 'end'} with the volume still up. The note gets stuck. Let the release end ` +
                    'with the volume at 0.',
            });
            break;
        }
    }
    for (const [a, b] of writeConflicts(map, allStates)) {
        const what = targetInfo(a.target).name.toLowerCase();
        issues.push({
            blockId: b.uid,
            level: 'warning',
            mapIndex,
            message: a.uid === b.uid ?
                `${label}: block #${a.uid} can run twice at the same time (two blocks lead to it), both changing the ` +
                `${what}` :
                `${label}: blocks #${a.uid} and #${b.uid} can run at the same time and both change the ${what}. ` +
                'They overwrite each other every period.',
        });
    }
    if (held.incomplete) {
        issues.push({
            level: 'warning',
            mapIndex,
            message: `${label} has too many possible block orders to check for stuck notes completely`,
        });
    }
    return issues;
}

export function validateProgram(program: Program): Issue[] {
    const issues: Issue[] = [];
    if (program.maps.length === 0) {
        // NoteMapper.c loadNewProgramm: a map header without entries ends the search, so later programs aren't found
        issues.push({
            level: 'error',
            message: 'No note ranges: on the UD3 this program, and every program after it in the list, plays the ' +
                'built-in plain sound. Add a range or delete the program.',
        });
    }
    for (const [a, b] of rangeCollisions(program)) {
        issues.push({
            level: 'info',
            mapIndex: a,
            message: `Range ${a + 1} and range ${b + 1} overlap: notes in both play two voices at once`,
        });
    }
    program.maps.forEach((map, mapIndex) => {
        const label = `Range ${mapIndex + 1}`;
        if (!findIn(map, map.startBlock)) {
            issues.push({level: 'error', mapIndex, message: `${label} has no start block`});
            return;
        }
        let broken = false;
        const roles = computeRoles(map);
        // VMSW_startNote clears the voice: volume and noise start at 0 %, ontime and frequency at 100 %
        const raisesVolume = map.blocks.some((b) => (roles.get(b.uid) === 'start' || roles.get(b.uid) === 'normal') &&
            b.target === KnownValue.volume && !(b.targetFactor.type === 'constant' && b.targetFactor.value === 0));
        if (!raisesVolume) {
            issues.push({
                level: 'warning',
                mapIndex,
                message: `${label}: no block turns the volume up. Notes start at 0 % volume, so they stay silent.`,
            });
        }
        for (const block of map.blocks) {
            const where = {blockId: block.uid, mapIndex};
            const role = roles.get(block.uid);
            for (const next of block.outputBlocks) {
                if (!findIn(map, next)) {
                    broken = true;
                    issues.push({...where, level: 'error', message: `Block #${block.uid} links to missing block #${next}`});
                }
            }
            if (block.offBlock !== undefined && !findIn(map, block.offBlock)) {
                broken = true;
                issues.push({...where, level: 'error', message: `Block #${block.uid}: off output links to missing block`});
            }
            if (role === 'both') {
                issues.push({
                    ...where,
                    level: 'error',
                    message: `Block #${block.uid} runs both while the key is held and after release. Split it into ` +
                        'two blocks.',
                });
            } else if (role === 'unconnected') {
                issues.push({...where, level: 'warning', message: `Block #${block.uid} is not connected and never runs`});
            }
            const growth = block.modulation.type === ModulationType.exp ? block.modulation.growthFactor : undefined;
            if (growth?.type === 'constant' && growth.value > 1 && growth.value < 5) {
                // VMS.c, VMS_EXP: with a factor below 5, values below 5000 (0.5 %) are set to 0
                issues.push({
                    ...where,
                    level: 'warning',
                    message: `Block #${block.uid} rises exponentially with a factor below 5: if the value starts below ` +
                        '0.5 % (like the volume at note start), the UD3 keeps setting it back to 0 and it never ' +
                        'rises. Use a linear block or a jump first.',
                });
            }
            if (block.target === KnownValue.freqCurrent && (block.modulation.type === ModulationType.exp ||
                block.modulation.type === ModulationType.exp_inverse || block.modulation.type === ModulationType.linear)) {
                // VMSWrapper.c: VMSW_getCurrentFactor has no case for freqCurrent, it reads 0
                issues.push({
                    ...where,
                    level: 'warning',
                    message: `Block #${block.uid} changes the absolute frequency with a ` +
                        `${MODULATION_INFO[block.modulation.type].name.toLowerCase()} block: the UD3 starts it from 0 ` +
                        'every period. Use a Jump.',
                });
            }
            if (block.modulation.type === ModulationType.sine && block.outputBlocks.length > 0 && !block.persistent) {
                issues.push({
                    ...where,
                    level: 'warning',
                    message: `Block #${block.uid} is a sine: it never reaches a target, so its next blocks never start`,
                });
            }
        }
        if (!broken) {
            issues.push(...checkStuckNotes(map, label, mapIndex));
        }
    });
    return issues;
}
