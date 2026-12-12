import {CoilID} from "../../common/constants";
import {getToRenderIPCPerCoil} from "../../common/IPCConstantsToRenderer";
import {NumericTelemetryMetadata, TelemetryState} from "../../common/TelemetryTypes";
import {getOptionalUD3Connection} from "../connection/connection";
import {MinConnection, NewTelemetryMetadata, NewTelemetryState} from "../connection/types/MinConnection";
import {ipcs, processIPC} from "./IPCProvider";

interface ActiveTelemetry {
    unsubscribe: () => void;
}

const active = new Map<CoilID, ActiveTelemetry>();
const configuredRevision = new Map<CoilID, number>();

const KNOWN_RANGES: {[name: string]: [number, number]} = {
    Current: [0, 100],
    Driver_Voltage: [0, 30],
    Power: [0, 50],
    Primary: [0, 909],
    Temp1: [0, 40],
    Temp2: [0, 40],
    Voltage: [0, 500],
    Voltage2: [0, 500],
};

function rangeFor(meta: NewTelemetryMetadata, coil: CoilID): {min: number, max: number} {
    if (meta.max > meta.min) {
        return {max: meta.max, min: meta.min};
    }
    const existing = ipcs.meters(coil).getCurrentConfigs().find((cfg) => cfg && cfg.name === meta.name);
    if (existing && Number.isFinite(existing.min) && Number.isFinite(existing.max) && existing.max > existing.min) {
        return {max: existing.max, min: existing.min};
    }
    const known = KNOWN_RANGES[meta.name];
    if (known) {
        return {max: known[1], min: known[0]};
    }
    return {max: 100, min: 0};
}

function publish(coil: CoilID, state: NewTelemetryState) {
    const metadata: NumericTelemetryMetadata[] = [];
    const values: {[id: number]: number} = {};
    for (const meta of state.metadata) {
        if (meta.type > 6) continue;
        const range = rangeFor(meta, coil);
        metadata.push({...meta, ...range});
        if (state.values.has(meta.id)) {
            const value = state.values.get(meta.id);
            values[meta.id] = value;
            ipcs.meters(coil).setValue(meta.id, value);
        }
    }
    if (configuredRevision.get(coil) !== state.revision) {
        configuredRevision.set(coil, state.revision);
        for (const meta of metadata) {
            ipcs.meters(coil).configure(meta.id, meta.min, meta.max, meta.divider, meta.name, meta.unit);
        }
    }
    const payload: TelemetryState = {coil, metadata, revision: state.revision, values};
    processIPC.send(getToRenderIPCPerCoil(coil).telemetry.state, payload);
}

export function startTelemetryStream(coil: CoilID) {
    stopTelemetryStream(coil);
    const connection = getOptionalUD3Connection(coil);
    if (!(connection instanceof MinConnection)) return;
    const unsubscribe = connection.onNewTelemetry((state) => publish(coil, state));
    active.set(coil, {unsubscribe});
    connection.startNewTelemetryStream().catch((error) => {
        console.info("New telemetry is not available, keeping legacy telemetry:", String(error));
    });
}

export function stopTelemetryStream(coil: CoilID) {
    const current = active.get(coil);
    if (current) {
        current.unsubscribe();
        active.delete(coil);
    }
    configuredRevision.delete(coil);
}
