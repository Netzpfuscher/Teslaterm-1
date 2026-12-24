import {BlockId, BlockMap} from "./VMS";

/*
 * Automatic layout of a map's block graph (the positions stored in .mcf / .vms.json files are ignored):
 * - The normal path runs from left to right, starting with the start block; a block's column is the number of steps
 *   from the start block.
 * - Each path (a chain of blocks) stays in one row. Where a path splits (a block with several next blocks), each branch
 *   gets its own rows and the block is centred on them; the rows below are pushed down.
 * - Branches are ordered so the one with the most off blocks is at the bottom (closest to the off chains below).
 * - The off chains (an off block and what follows it) go below the normal path, laid out the same way, all starting
 *   half a column right of the first block (column 0.5).
 * - Blocks nothing leads to go below everything else.
 *
 * Used when a legacy file is opened (its positions are ignored) and by the editor's "Arrange" button. The positions are
 * stored in the blocks afterwards, so blocks can be moved by hand.
 */

export interface LayoutSizes {
    blockWidth: number;
    blockHeight: number;
}

export interface Point {
    x: number;
    y: number;
}

// Size of a block in the editor
export const BLOCK_WIDTH = 190;
export const BLOCK_HEIGHT = 66;
const GAP_X = 70;
const GAP_Y = 28;
// From one column of blocks to the next
export const COLUMN_STEP = BLOCK_WIDTH + GAP_X;
// Extra space between the normal path and the off chains below it (in rows)
const OFF_GAP_ROWS = 0.8;

export function layoutMap(map: BlockMap, sizes: LayoutSizes): Map<BlockId, Point> {
    const byId = new Map(map.blocks.map((b) => [b.uid, b]));
    const columnWidth = sizes.blockWidth + GAP_X;
    const rowHeight = sizes.blockHeight + GAP_Y;
    const positions = new Map<BlockId, Point>();

    // Number of off connections in the branch starting at a block (incl. the block itself)
    const offWeights = new Map<BlockId, number>();
    const offWeight = (id: BlockId, visiting = new Set<BlockId>()): number => {
        if (offWeights.has(id)) {
            return offWeights.get(id);
        }
        const block = byId.get(id);
        if (!block || visiting.has(id)) {
            return 0;
        }
        visiting.add(id);
        const own = block.offBlock !== undefined ? 1 : 0;
        const result = own + block.outputBlocks.reduce((sum, next) => sum + offWeight(next, visiting), 0);
        visiting.delete(id);
        offWeights.set(id, result);
        return result;
    };
    const orderedOutputs = (id: BlockId) => [...byId.get(id).outputBlocks]
        .filter((o) => o !== undefined && byId.has(o))
        .map((o, index) => ({index, o, weight: offWeight(o)}))
        .sort((a, b) => a.weight - b.weight || a.index - b.index)
        .map((e) => e.o);

    // Next free row; rows can be fractional for blocks centred between branches
    let nextRow = 0;
    const claimed = new Set<BlockId>();
    /** Places the tree starting at `id` in `column`; returns the block's row (undefined if placed before) */
    const placeTree = (id: BlockId, column: number): number | undefined => {
        if (claimed.has(id)) {
            return undefined;
        }
        claimed.add(id);
        const childRows = orderedOutputs(id)
            .map((child) => placeTree(child, column + 1))
            .filter((row) => row !== undefined);
        const row = childRows.length > 0 ? (childRows[0] + childRows[childRows.length - 1]) / 2 : nextRow++;
        positions.set(id, {x: column * columnWidth, y: row * rowHeight});
        return row;
    };
    const placeTreeAt = (id: BlockId, column: number) => {
        const placed = positions.size;
        placeTree(id, column);
        return positions.size > placed;
    };

    const owners: BlockId[] = [];
    if (byId.has(map.startBlock)) {
        placeTreeAt(map.startBlock, 0);
        owners.push(...positions.keys());
    }
    // Off chains (also off chains of blocks in off chains), below the normal path, starting at column 0.5
    const placeOffChains = () => {
        let first = true;
        for (let i = 0; i < owners.length; ++i) {
            const off = byId.get(owners[i])?.offBlock;
            if (off === undefined || claimed.has(off) || !byId.has(off)) {
                continue;
            }
            // Extra space between the normal path and the off chains (not between the off chains)
            if (first && nextRow > 0) {
                nextRow += OFF_GAP_ROWS;
            }
            first = false;
            const before = new Set(positions.keys());
            placeTreeAt(off, 0.5);
            owners.push(...[...positions.keys()].filter((id) => !before.has(id)));
        }
    };
    placeOffChains();
    // Everything else (not reachable from the start block), below
    for (const block of map.blocks) {
        if (claimed.has(block.uid)) {
            continue;
        }
        if (nextRow > 0) {
            nextRow += OFF_GAP_ROWS;
        }
        const before = new Set(positions.keys());
        placeTreeAt(block.uid, 0);
        owners.push(...[...positions.keys()].filter((id) => !before.has(id)));
        placeOffChains();
    }
    return positions;
}

/** Arranges the blocks of a map (writes their positions) */
export function applyLayout(map: BlockMap) {
    const positions = layoutMap(map, {blockHeight: BLOCK_HEIGHT, blockWidth: BLOCK_WIDTH});
    for (const block of map.blocks) {
        const p = positions.get(block.uid);
        if (p) {
            block.visualX = p.x;
            block.visualY = p.y;
        }
    }
}
