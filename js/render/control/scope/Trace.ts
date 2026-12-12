import {ScopeTraceConfig} from "../../../common/IPCConstantsToRenderer";
/** Reads a colour token of the colour scheme (styles/schemes/), for drawing on canvases */
export function cssColor(token: string, fallback: string) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    return value || fallback;
}

// Channel names as the UD3 sends them (tsk_overlay.c): Voltage, Temp1, Primary, Power
const KNOWN_CHANNELS: Array<{match: RegExp, token: string, letter: string}> = [
    {letter: 'V', match: /^voltage/i, token: '--tt-scope-v'},
    {letter: 'T', match: /^temp/i, token: '--tt-scope-t'},
    {letter: 'I', match: /^primary/i, token: '--tt-scope-i'},
    {letter: 'P', match: /^power/i, token: '--tt-scope-p'},
];
const OTHER_TOKENS = ['--tt-scope-5', '--tt-scope-6', '--tt-scope-7', '--tt-scope-v', '--tt-scope-t', '--tt-scope-i'];

export function traceColor(name: string, id: number) {
    const known = KNOWN_CHANNELS.find((c) => c.match.test(name));
    return cssColor(known ? known.token : OTHER_TOKENS[id % OTHER_TOKENS.length], '#e8e8e8');
}

/** One letter per channel, so it can be told apart without colour */
export function traceLetter(name: string) {
    const known = KNOWN_CHANNELS.find((c) => c.match.test(name));
    return known ? known.letter : (name.charAt(0) || '?').toUpperCase();
}

export const MAX_HORIZONTAL_NUM_SAMPLES = 10000;
export const NUM_VERTICAL_DIVS = 10;

export class TraceConfig {
    public readonly wavecolor: string;
    // Channel number the UD3 (or the telemetry source picker) gave this trace
    public readonly id: number;
    public readonly name: string;
    public readonly unit: string;
    public readonly perDiv: number;
    public readonly visualOffset: number;
    public readonly divider: number;

    // TODO just use STC?
    public constructor(cfg: ScopeTraceConfig) {
        const perDiv = (cfg.max - cfg.min) / NUM_VERTICAL_DIVS;
        this.wavecolor = traceColor(cfg.name, cfg.id);
        this.id = cfg.id;
        this.name = cfg.name;
        this.unit = cfg.unit;
        this.perDiv = perDiv;
        this.visualOffset = cfg.offset;
        this.divider = cfg.div;
    }
}

export class TraceStats {
    public readonly min: number;
    public readonly max: number;
    public readonly samples: number;
    private readonly sum: number;
    private readonly squareSum: number;

    constructor(
        min: number = Number.POSITIVE_INFINITY,
        max: number = Number.NEGATIVE_INFINITY,
        squareSum: number = 0,
        samples: number = 0,
        sum: number = 0,
    ) {
        this.min = min;
        this.max = max;
        this.squareSum = squareSum;
        this.samples = samples;
        this.sum = sum;
    }

    public get rms() {
        return Math.sqrt(this.squareSum / this.samples);
    }

    public get mean() {
        return this.sum / this.samples;
    }

    public withValue(newValue: number): TraceStats {
        return new TraceStats(
            Math.min(this.min, newValue),
            Math.max(this.max, newValue),
            this.squareSum + newValue * newValue,
            this.samples + 1,
            this.sum + newValue,
        );
    }
}

export class OscilloscopeTrace {
    public readonly config: TraceConfig;
    public readonly data: number[];
    public readonly stats: TraceStats;

    constructor(config: TraceConfig, data: number[] = [], stats: TraceStats = new TraceStats()) {
        this.config = config;
        this.data = data;
        this.stats = stats;
    }

    public duplicateLast(): OscilloscopeTrace {
        if (this.data.length > 0) {
            return this.withScaledValue(this.data[this.data.length - 1]);
        } else {
            return this;
        }
    }

    public withSample(ud3value: number): OscilloscopeTrace {
        return this.withScaledValue(ud3value / this.config.divider);
    }

    public withCfg(newCfg: TraceConfig): OscilloscopeTrace {
        if (newCfg.name !== this.config.name || newCfg.unit !== this.config.unit) {
            return new OscilloscopeTrace(newCfg);
        } else {
            return new OscilloscopeTrace(newCfg, this.data, this.stats);
        }
    }

    public withClearedStats(): OscilloscopeTrace {
        return new OscilloscopeTrace(this.config, this.data);
    }

    private withScaledValue(value: number): OscilloscopeTrace {
        const newData = [...this.data];
        newData.push(value);
        if (newData.length > MAX_HORIZONTAL_NUM_SAMPLES) {
            newData.shift();
        }
        const newStats = this.stats.withValue(value);
        return new OscilloscopeTrace(this.config, newData, newStats);
    }
}
