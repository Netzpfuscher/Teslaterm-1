import {CoilID} from "../../common/constants";
import {getToRenderIPCPerCoil} from "../../common/IPCConstantsToRenderer";
import {NumericTelemetryMetadata, TelemetryState} from "../../common/TelemetryTypes";
import {getOptionalUD3Connection} from "../connection/connection";
import {MinConnection, NewTelemetryMetadata, NewTelemetryState} from "../connection/types/MinConnection";
import {TELEMETRY_TYPE} from "../connection/types/UD3MINConstants";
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

// Display range for a value whose metadata has none (max <= min): the UD3 normally sends one for every value
function rangeFor(meta: NewTelemetryMetadata): {min: number, max: number} {
    if (meta.max > meta.min) {
        return {max: meta.max, min: meta.min};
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
        // Strings and buffers are not numbers to show
        if (meta.type > TELEMETRY_TYPE.FLOAT) continue;
        metadata.push({...meta, ...rangeFor(meta)});
        if (state.values.has(meta.id)) {
            values[meta.id] = state.values.get(meta.id);
        }
    }
    const meters = ipcs.meters(coil);
    if (configuredRevision.get(coil) !== state.revision) {
        // New or changed metadata (value IDs can move when the UD3 unregisters a value): the meters are rebuilt
        configuredRevision.set(coil, state.revision);
        meters.useRegistered(metadata.map((meta) => ({
            max: meta.max,
            meterId: meta.id,
            min: meta.min,
            name: meta.name,
            scale: meta.divider,
            unit: meta.unit,
        })));
    }
    for (const [id, value] of Object.entries(values)) {
        meters.setRegisteredValue(Number(id), value);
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
    ipcs.meters(coil).stopRegistered();
}
