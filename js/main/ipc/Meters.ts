import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {
    CentralTelemetryValue,
    getToRenderIPCPerCoil, IPC_CONSTANTS_TO_RENDERER,
    MeterConfig,
    PerCoilRenderIPCs,
} from "../../common/IPCConstantsToRenderer";
import {getUIConfig} from "../UIConfigHandler";
import {TemporaryIPC} from "./TemporaryIPC";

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

    private clear() {
        this.rawValues = [];
        this.lastScaledValues = [];
        this.configs = [];
        this.processIPC.send(this.renderIPCs.meters.reset, undefined);
        this.sendCentralTelemetry();
    }
}

/** The divider of a meter. 0 or a missing one means the raw value (the UD3 sends 0 for its data rates). */
function scaleOf(config: MeterConfig | undefined) {
    return config && Number.isFinite(config.scale) && config.scale !== 0 ? config.scale : 1;
}
