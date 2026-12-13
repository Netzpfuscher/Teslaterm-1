import {useSyncExternalStore} from "react";
import {CoilID} from "../../../common/constants";
import {getToRenderIPCPerCoil, ScopeTraceConfig, ScopeValues} from "../../../common/IPCConstantsToRenderer";
import {NumericTelemetryMetadata, TelemetryState} from "../../../common/TelemetryTypes";
import {processIPC} from "../../ipc/IPCProvider";
import {OscilloscopeTrace, TraceConfig} from "./Trace";

/*
 * The scope's samples of one coil, kept outside the scope component: they survive popping the scope out (or back in),
 * switching tabs and anything else that remounts it, and recording goes on while no scope is shown. The store starts
 * listening the first time a scope of the coil is shown and then keeps listening.
 *
 * Two sources, as before: the UD3's registered telemetry (newer firmware; the user picks which value each of the four
 * channels shows) and the old scope channels the UD3 configures itself.
 */

export const NUM_TRACES = 7;
export const SCOPE_CHANNELS = 4;
const DEFAULT_SCOPE_SOURCES = ['Voltage', 'Temp1', 'Primary', 'Power'];
const SOURCE_STORAGE_PREFIX = 'tt-scope-sources-';

function loadSelectedSources(coil: CoilID): string[] {
    try {
        const saved = JSON.parse(localStorage.getItem(SOURCE_STORAGE_PREFIX + coil) || 'null');
        if (Array.isArray(saved) && saved.every((name) => typeof name === 'string')) {
            return saved.slice(0, SCOPE_CHANNELS);
        }
    } catch (_) {
        // Ignore invalid local settings.
    }
    return DEFAULT_SCOPE_SOURCES.slice();
}

export class ScopeStore {
    public readonly coil: CoilID;
    // Value picked for each of the four channels (registered telemetry)
    public selected: string[];
    // Newest registered telemetry: its metadata are the values the channels can show
    public telemetry?: TelemetryState;
    private telemetryTraces: Array<OscilloscopeTrace | undefined> = new Array(NUM_TRACES).fill(undefined);
    private legacyTraces: Array<OscilloscopeTrace | undefined> = new Array(NUM_TRACES).fill(undefined);
    private telemetryTicks = 0;
    private legacyTicks = 0;
    // State of the scope screen (view, cursors, run/stop, trigger ...), kept here so it survives a remount too
    public readonly ui = new Map<string, any>();
    // Changes with every change, for useSyncExternalStore
    private version = 0;
    private readonly listeners = new Set<() => void>();

    constructor(coil: CoilID) {
        this.coil = coil;
        this.selected = loadSelectedSources(coil);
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

    public selectSource(channel: number, name: string) {
        const next = [...this.selected];
        next[channel] = name;
        this.selected = next;
        localStorage.setItem(SOURCE_STORAGE_PREFIX + this.coil, JSON.stringify(next));
        this.configureTelemetryChannels();
        this.changed();
    }

    public clearStats() {
        this.traces.forEach((trace) => trace?.memory.resetStats());
        this.changed();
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

    // Channels as the source picker says: a channel that now shows another value starts with an empty memory
    private configureTelemetryChannels() {
        const next: Array<OscilloscopeTrace | undefined> = new Array(NUM_TRACES).fill(undefined);
        if (this.usesTelemetry) {
            for (let channel = 0; channel < SCOPE_CHANNELS; ++channel) {
                const meta = this.telemetry.metadata.find((item) => item.name === this.selected[channel]);
                if (!meta) {
                    continue;
                }
                const cfg = new TraceConfig({
                    div: meta.divider, id: channel, max: meta.max, min: meta.min, name: meta.name, offset: 0,
                    unit: meta.unit,
                });
                const old = this.telemetryTraces[channel];
                next[channel] = old ? old.withCfg(cfg) : new OscilloscopeTrace(cfg);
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
            this.telemetryTraces.forEach((trace) => {
                if (!trace) {
                    return;
                }
                const meta = state.metadata.find((item) => item.name === trace.config.name);
                const value = meta ? state.values[meta.id] : undefined;
                if (value === undefined) {
                    trace.repeatLast();
                } else {
                    trace.addSample(value);
                }
            });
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

/** Like useState, but kept in the coil's scope store (survives popping the scope out or back in) */
export function useStoredState<T>(store: ScopeStore, key: string, initial: T): [T, (next: T | ((old: T) => T)) => void] {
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
