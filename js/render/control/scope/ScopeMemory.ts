/*
 * Sample memory of one scope channel, like the long memory of a real scope. The newest RAW_CAPACITY samples are kept
 * at full resolution; behind them, for a much longer time, blocks of BLOCK samples with their lowest and highest value,
 * sum and sum of squares, so older data has a lower time resolution but no peak is lost. Drawing and measuring long
 * spans use the blocks, so they stay fast however much is kept.
 *
 * Every value is kept at full resolution for an hour (RAW_SECONDS); the blocks reach about 7 hours back. A value takes
 * about 0.15 MB at full resolution and 0.4 MB of blocks, so even all of them together are only a few MB. Positions are
 * absolute sample numbers: 0 is the first sample this memory got.
 */

import {MemorySnapshot} from "../../../common/FlightRecorderTypes";

// The UD3 streams its telemetry every 100 ms (TELEM_STREAM_INTERVAL_MS in tsk_min_telemetry.c)
export const TELEMETRY_RATE = 10;
/** Time kept at full resolution in whole seconds */
export const RAW_SECONDS = 60 * 60;
export const RAW_CAPACITY = RAW_SECONDS * TELEMETRY_RATE;
export const BLOCK = 16;
export const BLOCK_CAPACITY = 1 << 14;

export interface SpanStats {
    min: number;
    max: number;
    sum: number;
    squares: number;
    count: number;
    // false: part of the span is older than the full-resolution memory and was measured from blocks
    exact: boolean;
}

class Accumulator {
    public min = Number.POSITIVE_INFINITY;
    public max = Number.NEGATIVE_INFINITY;
    public sum = 0;
    public squares = 0;
    public count = 0;

    public add(value: number) {
        if (value < this.min) {
            this.min = value;
        }
        if (value > this.max) {
            this.max = value;
        }
        this.sum += value;
        this.squares += value * value;
        this.count++;
    }

    public reset() {
        this.min = Number.POSITIVE_INFINITY;
        this.max = Number.NEGATIVE_INFINITY;
        this.sum = 0;
        this.squares = 0;
        this.count = 0;
    }
}

export class ChannelMemory {
    private readonly rawCapacity: number;
    private readonly blockCapacity: number;
    private readonly raw: Float32Array;
    private readonly blockMin: Float32Array;
    private readonly blockMax: Float32Array;
    private readonly blockSum: Float64Array;
    private readonly blockSquares: Float64Array;
    // The block being filled (its samples are still in the full-resolution memory)
    private readonly partial = new Accumulator();
    private readonly sinceReset = new Accumulator();
    private count = 0;
    // Nothing before these is kept (a memory restored from a black box file starts with its oldest data)
    private rawStart = 0;
    private blockStart = 0;

    /** Capacities in samples (full resolution) and blocks; the defaults are the scope's long memory */
    constructor(rawCapacity: number = RAW_CAPACITY, blockCapacity: number = BLOCK_CAPACITY) {
        this.rawCapacity = Math.max(BLOCK, Math.ceil(rawCapacity));
        this.blockCapacity = Math.max(1, Math.ceil(blockCapacity));
        this.raw = new Float32Array(this.rawCapacity);
        this.blockMin = new Float32Array(this.blockCapacity);
        this.blockMax = new Float32Array(this.blockCapacity);
        this.blockSum = new Float64Array(this.blockCapacity);
        this.blockSquares = new Float64Array(this.blockCapacity);
    }

    /** A memory just large enough for these samples (all at full resolution) */
    public static fromSamples(samples: ArrayLike<number>) {
        const memory = new ChannelMemory(samples.length, samples.length / BLOCK + 1);
        for (let i = 0; i < samples.length; ++i) {
            memory.push(samples[i]);
        }
        return memory;
    }

    /** Number of samples received so far (the next sample gets this position) */
    public get total() {
        return this.count;
    }

    /** Oldest sample kept at full resolution */
    public get oldestExact() {
        return Math.max(this.rawStart, this.count - this.rawCapacity);
    }

    /** Oldest sample kept at all (at least as part of a block) */
    public get oldest() {
        return Math.min(this.oldestExact, this.firstKeptBlock * BLOCK);
    }

    /** Samples that can be shown: from the oldest kept one to the newest */
    public get length() {
        return this.count - this.oldest;
    }

    private get completeBlocks() {
        return Math.floor(this.count / BLOCK);
    }

    private get firstKeptBlock() {
        return Math.max(this.blockStart, this.completeBlocks - this.blockCapacity);
    }

    /** Everything kept, for the black box file: the blocks older than the full-resolution samples, then those */
    public snapshot(): MemorySnapshot {
        const rawFrom = Math.min(this.count, Math.ceil(this.oldestExact / BLOCK) * BLOCK);
        const firstBlock = Math.min(this.firstKeptBlock, rawFrom / BLOCK);
        const blocks = rawFrom / BLOCK - firstBlock;
        const result: MemorySnapshot = {
            blockMax: new Float32Array(blocks),
            blockMin: new Float32Array(blocks),
            blockSquares: new Float64Array(blocks),
            blockSum: new Float64Array(blocks),
            firstBlock,
            raw: new Float32Array(this.count - rawFrom),
            rawFrom,
            sinceReset: {
                count: this.sinceReset.count, max: this.sinceReset.max, min: this.sinceReset.min,
                squares: this.sinceReset.squares, sum: this.sinceReset.sum,
            },
            total: this.count,
        };
        for (let i = 0; i < blocks; ++i) {
            const slot = (firstBlock + i) % this.blockCapacity;
            result.blockMin[i] = this.blockMin[slot];
            result.blockMax[i] = this.blockMax[slot];
            result.blockSum[i] = this.blockSum[slot];
            result.blockSquares[i] = this.blockSquares[slot];
        }
        for (let i = 0; i < result.raw.length; ++i) {
            result.raw[i] = this.raw[(rawFrom + i) % this.rawCapacity];
        }
        return result;
    }

    /** A memory as a snapshot saved it (same positions and statistics) */
    public static fromSnapshot(snapshot: MemorySnapshot) {
        const blocks = snapshot.blockMin.length;
        const memory = new ChannelMemory(
            Math.max(RAW_CAPACITY, snapshot.raw.length), Math.max(BLOCK_CAPACITY, blocks + snapshot.raw.length / BLOCK + 1),
        );
        for (let i = 0; i < blocks; ++i) {
            const slot = (snapshot.firstBlock + i) % memory.blockCapacity;
            memory.blockMin[slot] = snapshot.blockMin[i];
            memory.blockMax[slot] = snapshot.blockMax[i];
            memory.blockSum[slot] = snapshot.blockSum[i];
            memory.blockSquares[slot] = snapshot.blockSquares[i];
        }
        memory.blockStart = blocks > 0 ? snapshot.firstBlock : Math.floor(snapshot.rawFrom / BLOCK);
        memory.rawStart = snapshot.rawFrom;
        memory.count = snapshot.rawFrom;
        // The full-resolution samples make their own blocks again
        for (let i = 0; i < snapshot.raw.length; ++i) {
            memory.push(snapshot.raw[i]);
        }
        const since = snapshot.sinceReset;
        Object.assign(memory.sinceReset, {
            count: since.count, max: since.max ?? Number.NEGATIVE_INFINITY, min: since.min ?? Number.POSITIVE_INFINITY,
            squares: since.squares, sum: since.sum,
        });
        return memory;
    }

    public push(value: number) {
        this.raw[this.count % this.rawCapacity] = value;
        this.partial.add(value);
        this.sinceReset.add(value);
        this.count++;
        if (this.partial.count === BLOCK) {
            const slot = (this.completeBlocks - 1) % this.blockCapacity;
            this.blockMin[slot] = this.partial.min;
            this.blockMax[slot] = this.partial.max;
            this.blockSum[slot] = this.partial.sum;
            this.blockSquares[slot] = this.partial.squares;
            this.partial.reset();
        }
    }

    /** Repeats the newest sample (a tick without a value for this channel) */
    public repeatLast() {
        if (this.count > 0) {
            this.push(this.raw[(this.count - 1) % this.rawCapacity]);
        }
    }

    public isExact(position: number) {
        return position >= this.oldestExact && position < this.count;
    }

    /**
     * The sample at a position; older than the full-resolution memory: the mean of its block. undefined if it is not
     * kept (or not received yet).
     */
    public value(position: number): number | undefined {
        position = Math.floor(position);
        if (position < this.oldest || position >= this.count) {
            return undefined;
        }
        if (position >= this.oldestExact) {
            return this.raw[position % this.rawCapacity];
        }
        return this.blockSum[Math.floor(position / BLOCK) % this.blockCapacity] / BLOCK;
    }

    /** Statistics of the samples in [from, to) (positions), undefined if none of them is kept */
    public span(from: number, to: number): SpanStats | undefined {
        let i = Math.max(this.oldest, Math.floor(from));
        const end = Math.min(this.count, Math.floor(to));
        if (end <= i) {
            return undefined;
        }
        const oldestExact = this.oldestExact;
        const completeBlocks = this.completeBlocks;
        const firstKeptBlock = this.firstKeptBlock;
        const result: SpanStats = {
            count: 0,
            exact: true,
            max: Number.NEGATIVE_INFINITY,
            min: Number.POSITIVE_INFINITY,
            squares: 0,
            sum: 0,
        };
        while (i < end) {
            const block = Math.floor(i / BLOCK);
            const blockStart = block * BLOCK;
            const blockEnd = blockStart + BLOCK;
            const haveBlock = block < completeBlocks && block >= firstKeptBlock;
            const slot = block % this.blockCapacity;
            if (haveBlock && i === blockStart && blockEnd <= end) {
                // A whole block: its statistics are exact
                result.min = Math.min(result.min, this.blockMin[slot]);
                result.max = Math.max(result.max, this.blockMax[slot]);
                result.sum += this.blockSum[slot];
                result.squares += this.blockSquares[slot];
                result.count += BLOCK;
                i = blockEnd;
            } else if (i >= oldestExact) {
                const v = this.raw[i % this.rawCapacity];
                result.min = Math.min(result.min, v);
                result.max = Math.max(result.max, v);
                result.sum += v;
                result.squares += v * v;
                result.count++;
                i++;
            } else if (haveBlock) {
                // Part of a block that is only kept as a block: its peaks, and its mean for the samples in the span
                const part = Math.min(end, blockEnd) - i;
                result.min = Math.min(result.min, this.blockMin[slot]);
                result.max = Math.max(result.max, this.blockMax[slot]);
                result.sum += this.blockSum[slot] / BLOCK * part;
                result.squares += this.blockSquares[slot] / BLOCK * part;
                result.count += part;
                result.exact = false;
                i += part;
            } else {
                i++;
            }
        }
        return result.count > 0 ? result : undefined;
    }

    /** Statistics of every sample since the last reset (also of those no longer kept) */
    public statsSinceReset(): SpanStats | undefined {
        const s = this.sinceReset;
        return s.count > 0 ? {count: s.count, exact: true, max: s.max, min: s.min, squares: s.squares, sum: s.sum} :
            undefined;
    }

    public resetStats() {
        this.sinceReset.reset();
    }
}
