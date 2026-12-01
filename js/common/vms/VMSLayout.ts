import {BlockId, BlockMap} from "./VMS";

/*
 * Automatic layout of a map's block graph (the positions stored in .mcf / .vms.json files are ignored):
 * - The normal path runs from left to right, starting with the start block. A block's column is the number of steps
 *   from the start block; blocks started together (the next blocks of one block) stack in one column.
 * - The off chain of a block (its off block and what follows that) goes below the normal path, half a column to the
 *   right of the block it belongs to, and also runs from left to right.
 * - Blocks started together are ordered so the branch with the most off blocks is at the bottom (closest to the off
 *   chains below).
 * - Blocks nothing leads to go in a row at the bottom.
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
// Extra space between the normal path and the off chains below it
const OFF_GAP_Y = 100;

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
        .filter((o) => o !== undefined)
        .map((o, index) => ({index, o, weight: offWeight(o)}))
        .sort((a, b) => a.weight - b.weight || a.index - b.index)
        .map((e) => e.o);

    /**
     * Lays out the chain starting at `start` (following the next outputs) in columns from x0, rows from y0.
     * Returns the blocks in it (in visiting order) and the height it used.
     */
    const placeChain = (start: BlockId, x0: number, y0: number) => {
        const columns: BlockId[][] = [];
        const visited: BlockId[] = [];
        let level = [start];
        while (level.length > 0) {
            const column: BlockId[] = [];
            const next: BlockId[] = [];
            for (const id of level) {
                if (positions.has(id) || column.includes(id) || !byId.has(id)) {
                    continue;
                }
                column.push(id);
                for (const output of orderedOutputs(id)) {
                    if (!positions.has(output) && !next.includes(output)) {
                        next.push(output);
                    }
                }
            }
            if (column.length === 0) {
                break;
            }
            column.forEach((id, row) => positions.set(id, {x: x0 + columns.length * columnWidth, y: y0 + row * rowHeight}));
            visited.push(...column);
            columns.push(column);
            level = next.filter((id) => !positions.has(id));
        }
        const rows = Math.max(0, ...columns.map((c) => c.length));
        return {height: rows * rowHeight, visited};
    };

    let bottom = 0;
    let normal: BlockId[] = [];
    if (byId.has(map.startBlock)) {
        const chain = placeChain(map.startBlock, 0, 0);
        normal = chain.visited;
        bottom = chain.height;
    }

    // Off chains, below the normal path; each starts half a column right of the first block that leads to it
    let offY = bottom > 0 ? bottom - GAP_Y + OFF_GAP_Y : 0;
    const placeOffChains = (owners: BlockId[]) => {
        for (const owner of owners) {
            const off = byId.get(owner)?.offBlock;
            if (off === undefined || positions.has(off) || !byId.has(off)) {
                continue;
            }
            const ownerPos = positions.get(owner);
            const chain = placeChain(off, ownerPos.x + columnWidth / 2, offY);
            offY += chain.height;
        }
    };
    placeOffChains(normal);

    // Everything else (not reachable from the start block): side by side in a row at the bottom, their off chains
    // below that row
    let restX = 0;
    let restHeight = 0;
    const restY = offY > 0 ? offY + OFF_GAP_Y - GAP_Y : 0;
    const rest: BlockId[] = [];
    for (const block of map.blocks) {
        if (positions.has(block.uid)) {
            continue;
        }
        const chain = placeChain(block.uid, restX, restY);
        restX = Math.max(...chain.visited.map((id) => positions.get(id).x)) + columnWidth;
        restHeight = Math.max(restHeight, chain.height);
        rest.push(...chain.visited);
    }
    offY = restY + restHeight + OFF_GAP_Y - GAP_Y;
    placeOffChains(rest);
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
