import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {
    CentralTelemetryValue,
    getToRenderIPCPerCoil, IPC_CONSTANTS_TO_RENDERER,
    MeterConfig,
    PerCoilRenderIPCs,
} from "../../common/IPCConstantsToRenderer";
import {PRIMARY_RMS_DEFAULT_TIME_S} from "../../common/UIConfig";
import {getUIConfig} from "../UIConfigHandler";
import {TemporaryIPC} from "./TemporaryIPC";

/** Meter ID of the calculated primary RMS current (above every ID the UD3 can use: gauge slots, value IDs 0-254) */
export const PRIMARY_RMS_METER_ID = 1000;
export const PRIMARY_RMS_METER_NAME = 'Primary_RMS';
// Shown with one decimal (stored in 0.1 A)
const PRIMARY_RMS_SCALE = 10;

/**
 * The meters (gauges) of one coil. They come from one of two sources, never both:
 * - the old telemetry (gauge frames in the terminal stream): meter IDs are the UD3's gauge slots 0-6
 * - the registered telemetry stream (MIN, newer firmware): meter IDs are the value IDs from its metadata
 * The two use overlapping IDs, so once the registered stream is in use, old gauge frames are ignored.
 */
export class MetersIPC {
    private rawValues: number[] = [];
    private lastScaledValues: number[] = [];
    private configs: MeterConfig[] = [];
    private registered = false;
    // Mean of the squared primary RMS current (exponential average) and when it was last updated
    private primaryMeanSquare = 0;
    private primaryRmsUpdatedAt: number | undefined;
    private readonly processIPC: TemporaryIPC;
    private readonly coil: CoilID;
    private readonly renderIPCs: PerCoilRenderIPCs;

    constructor(processIPC: TemporaryIPC, coil: CoilID) {
        this.processIPC = processIPC;
        this.coil = coil;
        this.renderIPCs = getToRenderIPCPerCoil(this.coil);
        this.processIPC.on(IPC_CONSTANTS_TO_MAIN.centralTab.requestTelemetryNames, () => this.processIPC.send(
            IPC_CONSTANTS_TO_RENDERER.centralTab.informTelemetryNames,
            this.configs.filter((cfg) => cfg).map((cfg) => cfg.name),
        ));
    }

    /** A value from the old telemetry (gauge slot), ignored while the registered stream is in use */
    public setLegacyValue(slot: number, value: number) {
        if (!this.registered) {
            this.rawValues[slot] = value;
        }
    }

    /** A gauge configuration from the old telemetry, ignored while the registered stream is in use */
    public configureLegacy(slot: number, min: number, max: number, scale: number, name: string) {
        if (!this.registered) {
            this.configure(slot, min, max, scale, name);
        }
    }

    /**
     * Replace all meters with the values of the registered telemetry stream (its metadata arrived or changed).
     * From now on old gauge frames are ignored.
     */
    public useRegistered(configs: MeterConfig[]) {
        this.registered = true;
        this.clear();
        for (const config of configs) {
            this.configure(config.meterId, config.min, config.max, config.scale, config.name, config.unit);
        }
    }

    /** A value of the registered telemetry stream (raw, before the divider) */
    public setRegisteredValue(id: number, value: number) {
        if (this.registered) {
            this.rawValues[id] = value;
        }
    }

    /** The registered stream stopped (disconnect): its meters go, the old telemetry is accepted again */
    public stopRegistered() {
        if (this.registered) {
            this.registered = false;
            this.clear();
        }
    }

    public sendConfig() {
        this.processIPC.send(this.renderIPCs.meters.reset, undefined);
        for (const cfg of this.configs) {
            if (cfg) {
                this.processIPC.send(this.renderIPCs.meters.configure, cfg);
            }
        }
        this.sendCentralTelemetry();
        this.processIPC.send(this.renderIPCs.meters.setValue, {values: {...this.lastScaledValues}});
    }

    /**
     * The current value of the first telemetry gauge with one of these names (case ignored), with its range. received:
     * false while the gauge is configured but has no value yet (value is 0 then)
     */
    public findValue(...names: string[]): {value: number, min: number, max: number, received: boolean} | undefined {
        for (const name of names) {
            const config = this.configs.find((cfg) => cfg && cfg.name.toLowerCase() === name.toLowerCase());
            if (config) {
                const last = this.lastScaledValues[config.meterId];
                return {max: config.max, min: config.min, received: last !== undefined, value: last ?? 0};
            }
        }
        return undefined;
    }

    public getCurrentConfigs() {
        return this.configs;
    }

    public tick() {
        this.updatePrimaryRms();
        const update: { [id: number]: number } = {};
        this.rawValues.forEach((value, id) => {
            const scaled = value / scaleOf(this.configs[id]);
            if (this.lastScaledValues[id] !== scaled) {
                this.lastScaledValues[id] = scaled;
                update[id] = scaled;
            }
        });
        if (Object.keys(update).length > 0) {
            this.processIPC.send(this.renderIPCs.meters.setValue, {values: update});
            this.sendCentralTelemetry();
        }
    }

    public sendCentralTelemetry() {
        const values: CentralTelemetryValue[] = [];
        for (const nameToSend of getUIConfig().syncedConfig.centralTelemetry) {
            const config = this.configs.find((cfg) => cfg && cfg.name === nameToSend);
            if (config) {
                const value = this.lastScaledValues[config.meterId];
                values.push({max: config.max, min: config.min, value, valueName: config.name});
            } else {
                values.push(undefined);
            }
        }
        this.processIPC.send(IPC_CONSTANTS_TO_RENDERER.centralTab.setCentralTelemetry, [this.coil, values]);
    }

    private configure(meterId: number, min: number, max: number, scale: number, name: string, unit?: string) {
        const config: MeterConfig = {meterId, min, max, scale, name, unit};
        this.processIPC.send(this.renderIPCs.meters.configure, config);
        this.configs[meterId] = config;
    }

    /**
     * The primary RMS current, calculated: the UD3 only measures the peak current of the pulses. Each pulse is taken as
     * a pure sine with that peak (RMS during the pulse = peak / sqrt 2); the measured duty cycle (the UD3's own count
     * of the gate on-time) gives the fraction of time that current flows, so RMS = peak / sqrt 2 * sqrt(duty). The
     * square of it is averaged exponentially with the time set in the playback options.
     */
    private updatePrimaryRms() {
        const primary = this.configs.find((cfg) => cfg && cfg.name === 'Primary');
        const duty = this.configs.find((cfg) => cfg && cfg.name === 'Dutycycle');
        if (!primary || !duty || primary.meterId === PRIMARY_RMS_METER_ID) {
            this.primaryRmsUpdatedAt = undefined;
            return;
        }
        const max = rmsCurrent(primary.max, duty.max > 0 ? duty.max : 100);
        const current = this.configs[PRIMARY_RMS_METER_ID];
        if (!current || current.max !== max) {
            this.configure(PRIMARY_RMS_METER_ID, 0, max, PRIMARY_RMS_SCALE, PRIMARY_RMS_METER_NAME, 'A');
        }
        const peakRaw = this.rawValues[primary.meterId];
        const dutyRaw = this.rawValues[duty.meterId];
        if (peakRaw === undefined || dutyRaw === undefined) {
            return;
        }
        const instant = rmsCurrent(peakRaw / scaleOf(primary), dutyRaw / scaleOf(duty));
        const now = Date.now();
        if (this.primaryRmsUpdatedAt === undefined) {
            this.primaryMeanSquare = instant * instant;
        } else {
            const timeS = getUIConfig().syncedConfig.showmodeOptions.primaryRmsTimeS ?? PRIMARY_RMS_DEFAULT_TIME_S;
            const dtS = Math.max(0, now - this.primaryRmsUpdatedAt) / 1000;
            const alpha = timeS > 0 ? 1 - Math.exp(-dtS / timeS) : 1;
            this.primaryMeanSquare += alpha * (instant * instant - this.primaryMeanSquare);
        }
        this.primaryRmsUpdatedAt = now;
        this.rawValues[PRIMARY_RMS_METER_ID] = Math.sqrt(this.primaryMeanSquare) * PRIMARY_RMS_SCALE;
    }

    private clear() {
        this.primaryRmsUpdatedAt = undefined;
        this.rawValues = [];
        this.lastScaledValues = [];
        this.configs = [];
        this.processIPC.send(this.renderIPCs.meters.reset, undefined);
        this.sendCentralTelemetry();
    }
}

/** RMS of a sine with this peak that flows dutyPercent of the time */
function rmsCurrent(peak: number, dutyPercent: number) {
    return Math.abs(peak) / Math.SQRT2 * Math.sqrt(Math.max(0, Math.min(100, dutyPercent)) / 100);
}

/** The divider of a meter. 0 or a missing one means the raw value (the UD3 sends 0 for its data rates). */
function scaleOf(config: MeterConfig | undefined) {
    return config && Number.isFinite(config.scale) && config.scale !== 0 ? config.scale : 1;
}
