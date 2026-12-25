import {useSyncExternalStore} from "react";
import {CoilID} from "../../../common/constants";
import {ScopeSnapshot} from "../../../common/FlightRecorderTypes";
import {getToRenderIPCPerCoil, ScopeTraceConfig, ScopeValues} from "../../../common/IPCConstantsToRenderer";
import {NumericTelemetryMetadata, TelemetryState} from "../../../common/TelemetryTypes";
import {processIPC} from "../../ipc/IPCProvider";
import {ChannelMemory, TELEMETRY_RATE} from "./ScopeMemory";
import {OscilloscopeTrace, TraceConfig} from "./Trace";

/*
 * The scope's samples of one coil, kept outside the scope component: they survive popping the scope out (or back in),
 * switching tabs and anything else that remounts it, and recording goes on while no scope is shown. The store starts
 * listening the first time a scope of the coil is shown and then keeps listening.
 *
 * Two sources, as before: the UD3's registered telemetry (newer firmware; the user ticks which values the scope shows,
 * as many as wanted, each gets its own channel) and the old scope channels the UD3 configures itself. Every registered
 * value is recorded, shown or not: a value added after an event comes with its past.
 *
 * All of it is saved with the black box (snapshot); the black box viewer shows it in a store made from that snapshot
 * (fromSnapshot), which records nothing new.
 */

// Channels of the old scope protocol (the UD3 configures them itself)
export const NUM_TRACES = 7;
const DEFAULT_SCOPE_SOURCES = ['Voltage', 'Temp1', 'Primary', 'Power'];
const SOURCE_STORAGE_PREFIX = 'tt-scope-sources-';

/**
 * Values shown, by channel slot: a removed value leaves its slot free (undefined), so the other channels keep their
 * numbers and colours; a new value takes the first free slot
 */
export type ShownSources = Array<string | undefined>;

/** Free slots at the end are dropped; null (from JSON) is a free slot */
function cleanSources(sources: Array<string | null | undefined>): ShownSources {
    const result = sources.map((name) => typeof name === 'string' ? name : undefined);
    while (result.length > 0 && result[result.length - 1] === undefined) {
        result.pop();
    }
    return result;
}

function loadSelectedSources(coil: CoilID): ShownSources {
    try {
        const saved = JSON.parse(localStorage.getItem(SOURCE_STORAGE_PREFIX + coil) || 'null');
        if (Array.isArray(saved) && saved.every((name) => typeof name === 'string' || name === null)) {
            return cleanSources(saved);
        }
    } catch (_) {
        // Ignore invalid local settings.
    }
    return DEFAULT_SCOPE_SOURCES.slice();
}

export class ScopeStore {
    public readonly coil: CoilID;
    // Values shown on the scope, by channel slot (registered telemetry)
    public selected: ShownSources;
    // Newest registered telemetry: its metadata are the values the channels can show
    public telemetry?: TelemetryState;
    private telemetryTraces: Array<OscilloscopeTrace | undefined> = new Array(NUM_TRACES).fill(undefined);
    // Memory of every registered value (by name), with what its samples mean: a value whose unit or scale changes
    // starts a new memory
    private readonly recorded = new Map<string, {key: string, memory: ChannelMemory}>();
    private legacyTraces: Array<OscilloscopeTrace | undefined> = new Array(NUM_TRACES).fill(undefined);
    // What the UD3 configured for each old scope channel (for the black box)
    private legacyConfigs: Array<ScopeTraceConfig | undefined> = new Array(NUM_TRACES).fill(undefined);
    private telemetryTicks = 0;
    private legacyTicks = 0;
    // State of the scope screen (view, cursors, run/stop, trigger ...), kept here so it survives a remount too
    public readonly ui = new Map<string, any>();
    // Changes with every change, for useSyncExternalStore
    private version = 0;
    private readonly listeners = new Set<() => void>();

    // false: a store shown by the black box viewer (no recording, the picked values are not remembered)
    private readonly live: boolean;

    constructor(coil: CoilID, live = true) {
        this.coil = coil;
        this.live = live;
        this.selected = live ? loadSelectedSources(coil) : DEFAULT_SCOPE_SOURCES.slice();
        if (!live) {
            return;
        }
        const channels = getToRenderIPCPerCoil(coil);
        processIPC.on(channels.telemetry.state, (state: TelemetryState) => this.onTelemetry(state));
        processIPC.on(channels.scope.configure, (cfg: ScopeTraceConfig) => this.onConfigure(cfg));
        processIPC.on(channels.scope.addValues, (values: ScopeValues) => this.onValues(values));
    }

    /** Registered telemetry is used when the UD3 has any (newer firmware), else the old scope channels */
    public get usesTelemetry() {
        return !!this.telemetry && this.telemetry.metadata.length > 0;
    }

    public get traces(): Array<OscilloscopeTrace | undefined> {
        return this.usesTelemetry ? this.telemetryTraces : this.legacyTraces;
    }

    /** Samples received so far (for the timebase readout and the trigger) */
    public get totalTicks() {
        return this.usesTelemetry ? this.telemetryTicks : this.legacyTicks;
    }

    public get sources(): NumericTelemetryMetadata[] | undefined {
        return this.usesTelemetry ? this.telemetry.metadata : undefined;
    }

    /** Shows a value on the scope (in a new channel) or removes it */
    public toggleSource(name: string) {
        const next = [...this.selected];
        const slot = next.indexOf(name);
        if (slot >= 0) {
            next[slot] = undefined;
        } else {
            const free = next.indexOf(undefined);
            next[free >= 0 ? free : next.length] = name;
        }
        this.selected = cleanSources(next);
        if (this.live) {
            localStorage.setItem(SOURCE_STORAGE_PREFIX + this.coil, JSON.stringify(next));
        }
        this.configureTelemetryChannels();
        this.changed();
    }

    public clearStats() {
        this.traces.forEach((trace) => trace?.memory.resetStats());
        this.recorded.forEach(({memory}) => memory.resetStats());
        this.changed();
    }

    /** Newest recorded value of a registered value (for the source picker) */
    public latestOf(name: string): number | undefined {
        const memory = this.recorded.get(name)?.memory;
        return memory && memory.total > 0 ? memory.value(memory.total - 1) : undefined;
    }

    /** Everything recorded, for the black box file */
    public snapshot(): ScopeSnapshot {
        const result: ScopeSnapshot = {rate: TELEMETRY_RATE, savedAt: Date.now()};
        if (this.telemetry) {
            result.telemetry = {
                metadata: this.telemetry.metadata,
                selected: this.selected,
                ticks: this.telemetryTicks,
                values: [...this.recorded].map(([name, {key, memory}]) => ({key, memory: memory.snapshot(), name})),
            };
        }
        const legacy = this.legacyTraces
            .map((trace, i) => trace && this.legacyConfigs[i] && {config: this.legacyConfigs[i], memory: trace.memory.snapshot()})
            .filter((trace) => trace);
        if (legacy.length > 0) {
            result.legacy = {ticks: this.legacyTicks, traces: legacy};
        }
        return result;
    }

    /** A store showing what a black box file saved */
    public static fromSnapshot(snapshot: ScopeSnapshot) {
        const store = new ScopeStore(-1, false);
        if (snapshot.telemetry) {
            const saved = snapshot.telemetry;
            for (const value of saved.values) {
                store.recorded.set(value.name, {key: value.key, memory: ChannelMemory.fromSnapshot(value.memory)});
            }
            store.selected = cleanSources(saved.selected);
            store.telemetry = {coil: -1, metadata: saved.metadata, revision: 0, values: {}};
            store.telemetryTicks = saved.ticks;
            store.configureTelemetryChannels();
        }
        for (const trace of snapshot.legacy?.traces ?? []) {
            store.legacyConfigs[trace.config.id] = trace.config;
            store.legacyTraces[trace.config.id] =
                new OscilloscopeTrace(new TraceConfig(trace.config), ChannelMemory.fromSnapshot(trace.memory));
        }
        store.legacyTicks = snapshot.legacy?.ticks ?? 0;
        return store;
    }

    private memoryOf(meta: NumericTelemetryMetadata) {
        const key = `${meta.unit}|${meta.divider}`;
        let entry = this.recorded.get(meta.name);
        if (!entry || entry.key !== key) {
            entry = {key, memory: new ChannelMemory()};
            this.recorded.set(meta.name, entry);
        }
        return entry.memory;
    }

    public subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    public getVersion = () => this.version;

    public changed() {
        this.version++;
        this.listeners.forEach((listener) => listener());
    }

    // A channel per shown value: each shows the recorded memory of its value
    private configureTelemetryChannels() {
        const next: Array<OscilloscopeTrace | undefined> = new Array(this.selected.length).fill(undefined);
        if (this.usesTelemetry) {
            for (let channel = 0; channel < this.selected.length; ++channel) {
                const meta = this.telemetry.metadata.find((item) => item.name === this.selected[channel]);
                if (!meta) {
                    continue;
                }
                const cfg = new TraceConfig({
                    div: meta.divider, id: channel, max: meta.max, min: meta.min, name: meta.name, offset: 0,
                    unit: meta.unit,
                });
                next[channel] = new OscilloscopeTrace(cfg, this.memoryOf(meta));
            }
        }
        this.telemetryTraces = next;
    }

    private onTelemetry(state: TelemetryState) {
        const metadataChanged = !this.telemetry || this.telemetry.revision !== state.revision ||
            this.telemetry.metadata.length !== state.metadata.length;
        this.telemetry = state;
        if (metadataChanged) {
            this.configureTelemetryChannels();
        }
        if (Object.keys(state.values).length > 0) {
            for (const meta of state.metadata) {
                const memory = this.memoryOf(meta);
                const value = state.values[meta.id];
                if (value === undefined) {
                    memory.repeatLast();
                } else {
                    memory.push(value / meta.divider);
                }
            }
            this.telemetryTicks++;
        }
        this.changed();
    }

    private onConfigure(cfg: ScopeTraceConfig) {
        const next = [...this.legacyTraces];
        const oldTrace = next[cfg.id];
        const newTraceCfg = new TraceConfig(cfg);
        next[cfg.id] = oldTrace ? oldTrace.withCfg(newTraceCfg) : new OscilloscopeTrace(newTraceCfg);
        this.legacyTraces = next;
        this.legacyConfigs[cfg.id] = cfg;
        this.changed();
    }

    private onValues(values: ScopeValues) {
        for (const tickData of values.values) {
            for (let i = 0; i < NUM_TRACES; ++i) {
                const trace = this.legacyTraces[i];
                if (!trace) {
                    continue;
                }
                if (tickData[i] !== undefined) {
                    trace.addSample(tickData[i]);
                } else {
                    trace.repeatLast();
                }
            }
        }
        this.legacyTicks += values.values.length;
        this.changed();
    }
}

const stores = new Map<CoilID, ScopeStore>();

export function getScopeStore(coil: CoilID) {
    let store = stores.get(coil);
    if (!store) {
        store = new ScopeStore(coil);
        stores.set(coil, store);
    }
    return store;
}

/** The coil's scope store; the component re-renders on every new sample or change */
export function useScopeStore(coil: CoilID) {
    const store = getScopeStore(coil);
    useSyncExternalStore(store.subscribe, store.getVersion);
    return store;
}

/** A store that keeps screen state outside the components (the scope's, the Tune view's) */
export interface UIStateStore {
    readonly ui: Map<string, any>;
    changed(): void;
}

/** Like useState, but kept in the coil's scope store (survives popping the scope out or back in) */
export function useStoredState<T>(store: UIStateStore, key: string, initial: T): [T, (next: T | ((old: T) => T)) => void] {
    if (!store.ui.has(key)) {
        store.ui.set(key, initial);
    }
    const value = store.ui.get(key) as T;
    const set = (next: T | ((old: T) => T)) => {
        const old = store.ui.get(key) as T;
        const value = typeof next === 'function' ? (next as (old: T) => T)(old) : next;
        if (value !== old) {
            store.ui.set(key, value);
            store.changed();
        }
    };
    return [value, set];
}

/** Like useRef, but kept in the coil's scope store */
export function useStoredRef<T>(store: ScopeStore, key: string, initial: T): {current: T} {
    if (!store.ui.has(key)) {
        store.ui.set(key, {current: initial});
    }
    return store.ui.get(key);
}
