import {ScopeTraceConfig} from "../../../common/IPCConstantsToRenderer";
import {ChannelMemory, SpanStats} from "./ScopeMemory";

/** Reads a colour token of the colour scheme (styles/schemes/), for drawing on canvases */
export function cssColor(token: string, fallback: string) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    return value || fallback;
}

// Colour per channel slot, as on a bench scope (CH1 yellow, CH2 cyan, CH3 magenta, CH4 blue in the default scheme).
// The token names come from the UD3's default channels in these slots: Voltage, Temp1, Primary, Power.
// After the twelfth channel the colours repeat (the channel numbers still tell them apart).
const CHANNEL_TOKENS = ['--tt-scope-v', '--tt-scope-t', '--tt-scope-i', '--tt-scope-p', '--tt-scope-5', '--tt-scope-6',
    '--tt-scope-7', '--tt-scope-8', '--tt-scope-9', '--tt-scope-10', '--tt-scope-11', '--tt-scope-12'];

export function traceColor(id: number) {
    return cssColor(CHANNEL_TOKENS[((id % CHANNEL_TOKENS.length) + CHANNEL_TOKENS.length) % CHANNEL_TOKENS.length],
        '#e8e8e8');
}

/** Channel number shown in the tags (1 = first channel), so channels can be told apart without colour */
export function channelLabel(config: {id: number}) {
    return String(config.id + 1);
}

// The default scale of a channel spreads its range over this many divisions (the screen itself has as many divisions
// as fit, ScopeView.divisionsFor)
export const BASE_DIVISIONS = 8;

export class TraceConfig {
    public readonly wavecolor: string;
    // Channel number the UD3 (or the telemetry source picker) gave this trace
    public readonly id: number;
    public readonly name: string;
    public readonly unit: string;
    // Shown scale: units per division, and the value at the bottom edge of the screen
    public readonly perDiv: number;
    public readonly visualOffset: number;
    // The default scale (the channel's full range over BASE_DIVISIONS), for the memory strip and "reset"
    public readonly basePerDiv: number;
    public readonly baseOffset: number;
    public readonly divider: number;

    public constructor(cfg: ScopeTraceConfig) {
        const perDiv = (cfg.max - cfg.min) / BASE_DIVISIONS;
        this.wavecolor = traceColor(cfg.id);
        this.id = cfg.id;
        this.name = cfg.name;
        this.unit = cfg.unit;
        this.perDiv = perDiv;
        this.visualOffset = cfg.offset;
        this.basePerDiv = perDiv;
        this.baseOffset = cfg.offset;
        this.divider = cfg.div;
    }

    /** The same channel shown with another scale and offset */
    public withScale(perDiv: number, offset: number): TraceConfig {
        return Object.assign(Object.create(TraceConfig.prototype), this, {perDiv, visualOffset: offset});
    }

    public get isDefaultScale() {
        return this.perDiv === this.basePerDiv && this.visualOffset === this.baseOffset;
    }
}

export interface Measured {
    mean: number;
    min: number;
    max: number;
    pp: number;
    rms: number;
    // false: (part of) the samples are older than the full-resolution memory and were measured from min/max blocks
    exact: boolean;
}

export function measuredFrom(stats: SpanStats | undefined): Measured | undefined {
    return stats ? {
        exact: stats.exact,
        max: stats.max,
        mean: stats.sum / stats.count,
        min: stats.min,
        pp: stats.max - stats.min,
        rms: Math.sqrt(stats.squares / stats.count),
    } : undefined;
}

/**
 * One channel: its settings and its sample memory. The memory is filled in place (one sample per telemetry tick), the
 * components re-render on the tick counter. Positions on the screen are counted in samples back from the newest one
 * ("from right").
 */
export class OscilloscopeTrace {
    public readonly config: TraceConfig;
    public readonly memory: ChannelMemory;

    constructor(config: TraceConfig, memory: ChannelMemory = new ChannelMemory()) {
        this.config = config;
        this.memory = memory;
    }

    /** The same channel (same memory) shown with another scale and offset */
    public withScale(perDiv: number, offset: number) {
        return new OscilloscopeTrace(this.config.withScale(perDiv, offset), this.memory);
    }

    public static fromSamples(config: TraceConfig, samples: ArrayLike<number>) {
        return new OscilloscopeTrace(config, ChannelMemory.fromSamples(samples));
    }

    /** Adds a sample as the UD3 sends it (scaled by the channel's divider) */
    public addSample(ud3value: number) {
        this.memory.push(ud3value / this.config.divider);
    }

    public repeatLast() {
        this.memory.repeatLast();
    }

    /** Same channel with new settings: keeps the samples unless it now shows something else */
    public withCfg(newCfg: TraceConfig): OscilloscopeTrace {
        if (newCfg.name !== this.config.name || newCfg.unit !== this.config.unit) {
            return new OscilloscopeTrace(newCfg);
        }
        return new OscilloscopeTrace(newCfg, this.memory);
    }

    /** Samples that can be shown, back from the newest one */
    public get history() {
        return this.memory.length;
    }

    public positionFromRight(fromRight: number) {
        return this.memory.total - 1 - Math.round(fromRight);
    }

    public valueFromRight(fromRight: number) {
        return this.memory.value(this.positionFromRight(fromRight));
    }

    public isExactFromRight(fromRight: number) {
        return this.memory.isExact(this.positionFromRight(fromRight));
    }

    /** Statistics between two positions (samples back from the newest one, both included) */
    public spanFromRight(a: number, b: number) {
        const newer = Math.round(Math.min(a, b));
        const older = Math.round(Math.max(a, b));
        return this.memory.span(this.memory.total - 1 - older, this.memory.total - newer);
    }

    public get latest() {
        return this.memory.value(this.memory.total - 1);
    }
}
