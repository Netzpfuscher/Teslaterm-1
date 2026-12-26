export enum TelemetryEvent {
    GAUGE = 1,
    GAUGE_CONF = 2,
    CHART = 3,
    CHART_DRAW = 4,
    CHART_CONF = 5,
    CHART_CLEAR = 6,
    CHART_LINE = 7,
    CHART_TEXT = 8,
    CHART_TEXT_CENTER = 9,
    STATE_SYNC = 10,
    CONFIG_GET = 11,
    EVENT = 12,
    GAUGE32 = 13,
    GAUGE32_CONF = 14,
    CHART32 = 16,
    CHART32_CONF = 17,
    // Tuning sweep as data (UD3 feature "tune_data", common/TuneTypes.ts)
    TUNE_START = 18,
    TUNE_POINT = 19,
    TUNE_END = 20,
    // "Synthetic" type for any unknown events
    UNKNOWN,
}

// The UD3's TT_UNIT_* codes (helper/teslaterm.h)
export const UNITS: string[] = ['', 'V', 'A', 'W', 'Hz', '°C', 'kW', 'RPM', '%', 'mV', 'kHz'];

export const DATA_TYPE = 0;
export const DATA_NUM = 1;

export const FEATURE_TIMEBASE = "timebase";
export const FEATURE_TIMECOUNT = "time_count";
export const FEATURE_NOTELEMETRY = "notelemetry_supported";
export const FEATURE_MINSID = "min_sid_support";
export const FEATURE_PROTOCOL_VERSION = "protocol";
// UD3 firmware with VMS range scales (RangeParameters bits 6-7: ×1, ×1000, ×10000). Missing = older firmware
export const FEATURE_VMS_RANGE_SCALE = "vms_range_scale";
// UD3 firmware with VMS portamento (Glide, the portamento values and CC 5). Missing = older firmware
export const FEATURE_VMS_PORTAMENTO = "vms_portamento";
// UD3 firmware whose Jump block sets its value at once and that has the Delay block. Missing = older firmware (a Jump
// first waits one period, no Delay)
export const FEATURE_VMS_DELAY_BLOCK = "vms_delay_block";
// UD3 firmware that sends the tuning sweep as data ("tune sweep" / "tune stop", TT_TUNE_* frames). Missing = older
// firmware (only "tune", which draws a picture)
export const FEATURE_TUNE_DATA = "tune_data";
export const LAST_SUPPORTED_PROTOCOL = 3.0;
export const MIN_MULTICOIL_PROTOCOL = 3.0;

// Connection types
export enum UD3ConnectionType {
    udp_min,
    serial_min,
    serial_plain,
    // A UD3 simulator Teslaterm starts in the background (main/connection/simulator/Simulator.ts), connected by UDP
    sim_min,
    // The same, behaving like a UD3 behind a Fibernet (the simulator limits the link to the fiber's speed)
    sim_fibernet,
}

export function isSimulatorType(type: UD3ConnectionType): type is UD3ConnectionType.sim_min | UD3ConnectionType.sim_fibernet {
    return type === UD3ConnectionType.sim_min || type === UD3ConnectionType.sim_fibernet;
}

export const CONNECTION_TYPES_BY_NAME = new Map<string, UD3ConnectionType>();
CONNECTION_TYPES_BY_NAME.set('udpmin', UD3ConnectionType.udp_min);
CONNECTION_TYPES_BY_NAME.set('min', UD3ConnectionType.serial_min);
CONNECTION_TYPES_BY_NAME.set('serial', UD3ConnectionType.serial_plain);

export const CONNECTION_TYPE_DESCS = new Map<UD3ConnectionType, string>();
CONNECTION_TYPE_DESCS.set(UD3ConnectionType.udp_min, "MIN over UDP");
CONNECTION_TYPE_DESCS.set(UD3ConnectionType.serial_min, "Serial (MIN)");
CONNECTION_TYPE_DESCS.set(UD3ConnectionType.serial_plain, "Serial (Plain)");
CONNECTION_TYPE_DESCS.set(UD3ConnectionType.sim_min, "Simulated Coil");
CONNECTION_TYPE_DESCS.set(UD3ConnectionType.sim_fibernet, "Simulated Coil behind a Fibernet");
// connection_types.set(dummy, "Dummy connection (debug only!)");

//export interface CoilID {
//    id: number;
//}
export type CoilID = number;

export function coilSuffix(coil: CoilID) {
    return coil.toString();
}

export enum UD3AlarmLevel {
    info = 0,
    warn = 1,
    alarm = 2,
    critical = 3,
}

