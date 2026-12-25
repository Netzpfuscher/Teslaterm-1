import {CoilID, DATA_NUM, DATA_TYPE, TelemetryEvent, UD3AlarmLevel, UNITS} from "../../../common/constants";
import {UD3Alarm, UD3ConfigOption, UD3ConfigType} from "../../../common/IPCConstantsToRenderer";
import {ChartText, TelemetryFrame} from "../../../common/TelemetryTypes";
import {bytes_to_signed, convertBufferToString, Endianness, from_32_bit_bytes} from "../../../common/helper";
import {ipcs} from "../../ipc/IPCProvider";
import {getCoilCommands} from "../connection";
import {addAlarm} from "./Alarms";
import {glideMaxFromConfig} from "../GlideMax";
import {tuneSweep} from "../TuneSweep";
import {updateStateFromTelemetry} from "./UD3State";

export type UD3ConfigConsumer = (cfg: UD3ConfigOption[]) => any;

// Pending config requests and the options received so far, per coil (several coils can answer at the same time)
const configRequests = new Map<CoilID, {consumers: UD3ConfigConsumer[], sentAt: number}>();
const partialConfigs = new Map<CoilID, UD3ConfigOption[]>();
// A request that got no answer for this long is sent again
const CONFIG_REQUEST_RETRY_MS = 5000;

export function requestConfig(coil: CoilID, out: UD3ConfigConsumer) {
    const now = Date.now();
    const pending = configRequests.get(coil);
    if (pending && now - pending.sentAt < CONFIG_REQUEST_RETRY_MS) {
        pending.consumers.push(out);
        return;
    }
    configRequests.set(coil, {consumers: [...(pending?.consumers || []), out], sentAt: now});
    partialConfigs.delete(coil);
    getCoilCommands(coil).sendCommand("config_get\r").catch((err) => console.error("While getting config:", err));
}

// Requests that must not be answered by a config_get already under way (it may have been sent before a "set")
const freshRequests = new Map<CoilID, UD3ConfigConsumer[]>();

/** Like requestConfig, but the answer is from a config_get sent after this call (to read back what was just set) */
export function requestFreshConfig(coil: CoilID, out: UD3ConfigConsumer) {
    const pending = configRequests.get(coil);
    if (pending && Date.now() - pending.sentAt < CONFIG_REQUEST_RETRY_MS) {
        freshRequests.set(coil, [...(freshRequests.get(coil) || []), out]);
    } else {
        requestConfig(coil, out);
    }
}

export class TelemetryFrameParser {
    private readonly length: number;
    private readonly data: number[];

    constructor(length: number) {
        this.length = length;
        this.data = [];
    }

    public addByte(byte: number): TelemetryFrame | undefined {
        this.data.push(byte);
        if (this.data.length >= this.length) {
            return this.convertFrame();
        } else {
            return undefined;
        }
    }

    private convertFrame(): TelemetryFrame {
        const type = this.data[DATA_TYPE];
        const num = this.data[DATA_NUM];
        switch (type) {
            case TelemetryEvent.GAUGE:
                return {
                    index: num,
                    type,
                    value: bytes_to_signed(this.data[2], this.data[3]),
                };
            case TelemetryEvent.GAUGE32:
                return {
                    index: num,
                    type,
                    value: from_32_bit_bytes(this.data.slice(2), Endianness.LITTLE_ENDIAN),
                };
            case TelemetryEvent.GAUGE_CONF:
                return {
                    max: bytes_to_signed(this.data[4], this.data[5]),
                    meterId: num,
                    min: bytes_to_signed(this.data[2], this.data[3]),
                    name: convertBufferToString(this.data.slice(6)),
                    scale: 1,
                    type,
                };
            case TelemetryEvent.GAUGE32_CONF:
                return {
                    max: from_32_bit_bytes(this.data.slice(6, 10), Endianness.LITTLE_ENDIAN),
                    meterId: num,
                    min: from_32_bit_bytes(this.data.slice(2, 6), Endianness.LITTLE_ENDIAN),
                    name: convertBufferToString(this.data.slice(14)),
                    scale: from_32_bit_bytes(this.data.slice(10, 14), Endianness.LITTLE_ENDIAN),
                    type,
                };
            case TelemetryEvent.CHART32_CONF:
                return {
                    config: {
                        div: from_32_bit_bytes(this.data.slice(14, 18), Endianness.LITTLE_ENDIAN),
                        id: num,
                        max: from_32_bit_bytes(this.data.slice(6, 10), Endianness.LITTLE_ENDIAN),
                        min: from_32_bit_bytes(this.data.slice(2, 6), Endianness.LITTLE_ENDIAN),
                        name: convertBufferToString(this.data.slice(19)),
                        offset: from_32_bit_bytes(this.data.slice(10, 14), Endianness.LITTLE_ENDIAN),
                        unit: UNITS[this.data[18]],
                    },
                    type,
                };
            case TelemetryEvent.CHART_CONF:
                return {
                    config: {
                        div: 1,
                        id: num,
                        max: bytes_to_signed(this.data[4], this.data[5]),
                        min: bytes_to_signed(this.data[2], this.data[3]),
                        name: convertBufferToString(this.data.slice(9)),
                        offset: bytes_to_signed(this.data[6], this.data[7]),
                        unit: UNITS[this.data[8]],
                    },
                    type,
                };
            case TelemetryEvent.CHART:
                return {
                    index: num,
                    type,
                    value: bytes_to_signed(this.data[2], this.data[3]),
                };
            case TelemetryEvent.CHART32:
                return {
                    index: num,
                    type,
                    value: from_32_bit_bytes(this.data.slice(2), Endianness.LITTLE_ENDIAN),
                };
            case TelemetryEvent.CHART_DRAW:
                return {type};
            case TelemetryEvent.CHART_CLEAR:
                return {type, title: convertBufferToString(this.data.slice(1)) || 'Plot'};
            case TelemetryEvent.CHART_LINE:
                return {
                    colorIndex: this.data[9],
                    type,
                    x1: bytes_to_signed(this.data[1], this.data[2]),
                    x2: bytes_to_signed(this.data[5], this.data[6]),
                    y1: bytes_to_signed(this.data[3], this.data[4]),
                    y2: bytes_to_signed(this.data[7], this.data[8]),
                };
            case TelemetryEvent.CHART_TEXT:
            case TelemetryEvent.CHART_TEXT_CENTER:
                return parseStringDraw(this.data, type);
            case TelemetryEvent.STATE_SYNC:
                if (this.data.length >= 6) {
                    return {
                        maxPrf: this.data[4] | (this.data[5] << 8),
                        maxPw: this.data[2] | (this.data[3] << 8),
                        packedState: this.data[1],
                        type,
                    };
                } else {
                    return {type, packedState: this.data[1]};
                }
            case TelemetryEvent.CONFIG_GET:
                return {data: convertBufferToString(this.data.slice(1)), type};
            case TelemetryEvent.TUNE_START:
                return {
                    info: {
                        busVoltage: u16(this.data, 13),
                        delayMs: u16(this.data, 10),
                        endKHz: u16(this.data, 6) / 10,
                        points: u16(this.data, 2),
                        pulseWidthUs: u16(this.data, 8),
                        samples: this.data[12] ?? 1,
                        startKHz: u16(this.data, 4) / 10,
                    },
                    type,
                    version: this.data[1],
                };
            case TelemetryEvent.TUNE_POINT:
                return {
                    point: {amps: u16(this.data, 5) / 10, index: u16(this.data, 1), kHz: u16(this.data, 3) / 10},
                    type,
                };
            case TelemetryEvent.TUNE_END: {
                // A shorter frame than its peak count says: only the peaks that are complete
                const count = Math.min(this.data[3] ?? 0, Math.floor(Math.max(0, this.data.length - 4) / 6));
                return {
                    peaks: new Array(count).fill(0).map((_, i) => ({
                        amps: u16(this.data, 6 + 6 * i) / 10,
                        index: u16(this.data, 8 + 6 * i),
                        kHz: u16(this.data, 4 + 6 * i) / 10,
                    })),
                    reason: this.data[2] ?? 0,
                    status: this.data[1],
                    type,
                };
            }
            case TelemetryEvent.EVENT:
                // UTF-8: newer firmware sends units such as °C (plain ASCII from older firmware reads the same)
                return {data: utf8UntilNull(this.data.slice(1)), type};
            default:
                console.warn(`Unknown telemetry event: ${this.data}`);
                return {type: TelemetryEvent.UNKNOWN, data: this.data};
        }
    }
}

/** Unsigned 16 bit value, low byte first (as the other frames of the UD3) */
function u16(data: number[], at: number) {
    return ((data[at] ?? 0) & 0xff) | (((data[at + 1] ?? 0) & 0xff) << 8);
}

function utf8UntilNull(bytes: number[]): string {
    const end = bytes.indexOf(0);
    return Buffer.from(end < 0 ? bytes : bytes.slice(0, end)).toString('utf8');
}

/**
 * An event from the UD3: "level;timestamp;message;value", value "NULL" if it has none. Newer firmware sends scaled
 * values as decimals ("53.2") and the unit as a fifth field ("°C"); older firmware a whole number and no unit.
 */
export function ud3ToTTAlarm(data: string): UD3Alarm {
    const [levelStr, timestampStr, message, valueStr, unitStr] = data.split(';');
    const level = Number.parseInt(levelStr, 10) as UD3AlarmLevel;
    const timestamp = Number.parseInt(timestampStr, 10);
    const parsed = valueStr === undefined || valueStr === 'NULL' ? NaN : Number.parseFloat(valueStr);
    const value = Number.isFinite(parsed) ? parsed : undefined;
    const unit = unitStr?.trim() || undefined;
    return {level, message, timestamp, unit, value};
}

export function sendTelemetryFrame(frame: TelemetryFrame, coil: CoilID, initializing: boolean) {
    switch (frame.type) {
        case TelemetryEvent.GAUGE32:
        case TelemetryEvent.GAUGE: {
            ipcs.meters(coil).setLegacyValue(frame.index, frame.value);
            break;
        }
        case TelemetryEvent.GAUGE32_CONF:
        case TelemetryEvent.GAUGE_CONF: {
            ipcs.meters(coil).configureLegacy(frame.meterId, frame.min, frame.max, frame.scale, frame.name);
            break;
        }
        case TelemetryEvent.CHART_CONF:
        case TelemetryEvent.CHART32_CONF: {
            const config = frame.config;
            ipcs.scope(coil).configure(
                config.id, config.min, config.max, config.offset, config.div, config.unit, config.name,
            );
            break;
        }
        case TelemetryEvent.CHART32:
        case TelemetryEvent.CHART: {
            ipcs.scope(coil).addValue(frame.index, frame.value);
            break;
        }
        case TelemetryEvent.CHART_DRAW: {
            ipcs.scope(coil).drawChart();
            break;
        }
        case TelemetryEvent.CHART_CLEAR: {
            ipcs.scope(coil).startControlledDraw(frame.title);
            break;
        }
        case TelemetryEvent.CHART_LINE: {
            ipcs.scope(coil).drawLine(frame.x1, frame.y1, frame.x2, frame.y2, frame.colorIndex);
            break;
        }
        case TelemetryEvent.CHART_TEXT_CENTER:
        case TelemetryEvent.CHART_TEXT: {
            const center = frame.type === TelemetryEvent.CHART_TEXT_CENTER;
            ipcs.scope(coil).drawText(frame.x, frame.y, frame.colorIndex, frame.size, frame.text, center);
            break;
        }
        case TelemetryEvent.STATE_SYNC: {
            updateStateFromTelemetry(coil, frame.packedState);
            if (frame.maxPw !== undefined) {
                ipcs.sliders(coil).setSliderRanges(frame.maxPw, frame.maxPrf).catch(
                    (err) => console.log("While updating slider ranges", err),
                );
            }
            break;
        }
        case TelemetryEvent.CONFIG_GET: {
            const str = frame.data;
            if (str === "NULL;NULL") {
                const config = partialConfigs.get(coil) || [];
                const consumers = configRequests.get(coil)?.consumers || [];
                partialConfigs.delete(coil);
                configRequests.delete(coil);
                // The coil's max glide time (track glide fader, X-Touch)
                glideMaxFromConfig(coil, config);
                for (const request of consumers) {
                    request(config);
                }
                const fresh = freshRequests.get(coil);
                freshRequests.delete(coil);
                fresh?.forEach((request) => requestConfig(coil, request));
            } else {
                const substrings = str.split(";");
                const type = getOptionType(substrings[2]);
                if (type !== undefined) {
                    if (!partialConfigs.has(coil)) {
                        partialConfigs.set(coil, []);
                    }
                    partialConfigs.get(coil).push({
                        current: substrings[1],
                        // The help text is the last field and may itself contain a ";"
                        help: substrings.slice(6).join(';'),
                        max: parseOptionMinMax(substrings[5]),
                        min: parseOptionMinMax(substrings[4]),
                        name: substrings[0],
                        type,
                    });
                } else {
                    console.error("Unknown type in option ", str);
                }
            }
            break;
        }
        case TelemetryEvent.TUNE_START:
        case TelemetryEvent.TUNE_POINT:
        case TelemetryEvent.TUNE_END: {
            tuneSweep(coil).onFrame(frame);
            break;
        }
        case TelemetryEvent.EVENT: {
            addAlarm(coil, ud3ToTTAlarm(frame.data), initializing);
            break;
        }
    }
}
function parseOptionMinMax(value: string) {
    if (value === 'NULL') {
        return undefined;
    } else {
        return parseFloat(value);
    }
}

function getOptionType(idStr: string): UD3ConfigType | undefined {
    const id = parseInt(idStr, 10);
    switch (id) {
        case 0:
            return UD3ConfigType.TYPE_UNSIGNED;
        case 1:
            return UD3ConfigType.TYPE_SIGNED;
        case 2:
            return UD3ConfigType.TYPE_FLOAT;
        case 4:
            return UD3ConfigType.TYPE_STRING;
    }
    return undefined;
}

function parseStringDraw(dat: number[], type: TelemetryEvent.CHART_TEXT | TelemetryEvent.CHART_TEXT_CENTER): ChartText {
    return {
        colorIndex: dat[5],
        size: Math.max(dat[6], 6),
        text: convertBufferToString(dat.slice(7)),
        type,
        x: bytes_to_signed(dat[1], dat[2]),
        y: bytes_to_signed(dat[3], dat[4]),
    };
}

