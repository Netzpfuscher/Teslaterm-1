import {useState} from "react";
import {CoilID} from "../../common/constants";
import {
    ConnectionStatus,
    DEFAULT_UD3_STATE,
    getToRenderIPCPerCoil,
    ISliderState,
    MeterConfig,
    SetMeters,
    UD3State,
} from "../../common/IPCConstantsToRenderer";
import {StereoSettings} from "../../common/Stereo";
import {useIPCListeners} from "../TTComponent";

export interface MeterValue {
    config: MeterConfig;
    value: number;
}

/** Everything the main screen knows about one connected coil */
export interface CoilInfo {
    id: CoilID;
    // Position in the coil list, used for the coil's identity colour
    index: number;
    name: string;
    // Name shown in the UI; numbered if several coils report the same name
    label?: string;
    connection: ConnectionStatus;
    ud: UD3State;
    sliders?: ISliderState;
    // Telemetry by meter ID, as configured by the UD3
    meters: MeterValue[];
    // Stereo placement as the UD3 plays it; null: the UD3 has no stereo settings; undefined: not known yet
    stereo?: StereoSettings | null;
    // Max glide time in ms (UD3 setting porta_max: the glide at MIDI CC 5 = 127); null: the UD3 has no such setting
    // (no portamento); undefined: not known yet
    glideMax?: number | null;
}

/** UI-only state of a coil that the UD3 doesn't know about */
export interface CoilUIState {
    keptOff: boolean;
    muted: boolean;
    solo: boolean;
}

export const DEFAULT_COIL_UI: CoilUIState = {keptOff: false, muted: false, solo: false};

export function coilColor(index: number) {
    return `var(--tt-coil-${(index % 8) + 1})`;
}

export function coilName(coil: CoilInfo) {
    return coil.label || coil.name || `Coil ${coil.index + 1}`;
}

/** One or two characters identifying the coil on small chips */
export function coilShort(coil: CoilInfo, all: CoilInfo[]) {
    const letter = coilName(coil).charAt(0).toUpperCase();
    const collides = all.some((other) => other !== coil && coilName(other).charAt(0).toUpperCase() === letter);
    return collides ? String(coil.index + 1) : letter;
}

export function findMeter(coil: CoilInfo, ...names: string[]): MeterValue | undefined {
    for (const name of names) {
        const found = coil.meters.find((m) => m && m.config.name.toLowerCase() === name.toLowerCase());
        if (found) {
            return found;
        }
    }
    return undefined;
}

/**
 * Units of the old telemetry's gauges, which carry no unit (the UD3's telemetry items: the registered telemetry sends
 * the same units with its metadata). Power is sent in W with divider 1000, so it shows in kW.
 */
function legacyUnit(name: string) {
    switch (name) {
        case 'Voltage': case 'Voltage2': case 'Driver_Voltage': return 'V';
        case 'Temp1': case 'Temp2': return '°C';
        case 'Primary': case 'Current': case 'Grid_I': return 'A';
        case 'Power': return 'kW';
        case 'Dutycycle': case 'Grid_scale': case 'Fuse': return '%';
        default: return '';
    }
}

/** The unit a meter's value is in (after its divider) */
export function meterUnit(meter: MeterValue | undefined): string | undefined {
    if (!meter) {
        return undefined;
    }
    return meter.config.unit ?? legacyUnit(meter.config.name);
}

/** Decimal places the UD3 delivers for a meter: its divider (10 = 1 place, 1000 = 3 places) */
export function meterDecimals(meter: MeterValue | undefined): number | undefined {
    const scale = meter ? Math.abs(meter.config.scale) : 0;
    if (!Number.isFinite(scale) || scale <= 1) {
        return meter ? 0 : undefined;
    }
    return Math.min(3, Math.round(Math.log10(scale)));
}

export function busVoltage(coil: CoilInfo) {
    return findMeter(coil, 'Voltage', 'Bus voltage');
}

export function temperature(coil: CoilInfo) {
    return findMeter(coil, 'Temp1', 'Temperature');
}

/** Hot = temperature at 90 % or more of the UD3's limit (temp1_max, which is also the gauge maximum) */
export function isHot(coil: CoilInfo) {
    const temp = temperature(coil);
    return !!temp && temp.config.max > 0 && temp.value >= 0.9 * temp.config.max;
}

export function isConnected(coil: CoilInfo) {
    return coil.connection === ConnectionStatus.CONNECTED;
}

export function isArmed(coil: CoilInfo) {
    return isConnected(coil) && coil.ud.busActive;
}

export type StatusShape = 'x' | 'lock' | 'warn' | 'bolt-filled' | 'bolt' | 'ok' | 'sync' | 'headphones' | 'ring';

export interface CoilStatus {
    // Short label for pills and badges
    label: string;
    // Longer explanation for tooltips
    reason: string;
    shape: StatusShape;
    // CSS colour of the pill/badge background
    color: string;
    ready: boolean;
}

const ICONS: {[shape in StatusShape]: string} = {
    'bolt': 'lightning-charge',
    'bolt-filled': 'lightning-charge-fill',
    'headphones': 'headphones',
    'ring': 'circle',
    'lock': 'lock-fill',
    'ok': 'check-lg',
    'sync': 'arrow-repeat',
    'warn': 'exclamation-triangle-fill',
    'x': 'x-lg',
};

export function statusIcon(shape: StatusShape) {
    return ICONS[shape];
}

/** Preview state of one coil (it plays on the PC instead of firing) */
export interface CoilPreview {
    on: boolean;
    // The simulated twin is playing something right now
    playing: boolean;
    // Simulated from cached settings (docs 01)
    simulated?: boolean;
}

const NO_PREVIEW: CoilPreview = {on: false, playing: false};

/**
 * One combined status per coil; the worst state wins (see docs 01, "Status shapes"). Simulated (offline) coils are
 * not implemented yet.
 */
export function getCoilStatus(
    coil: CoilInfo, ui: CoilUIState, firing: boolean, preview: CoilPreview = NO_PREVIEW,
    // Fault bits set while the kill bit is set (KillReasons.ts; newer firmware)
    killReasons: string[] = [],
    // While connecting: what it waits for (main/connection/ConnectSteps.ts)
    connectStep?: string,
): CoilStatus {
    const make = (label: string, reason: string, shape: StatusShape, color: string, ready = false) =>
        ({label, reason, shape, color, ready});
    if (preview.simulated) {
        // One text whether a note sounds or not (switching texts flickered with short notes)
        return make('Simulated', 'Simulated from the settings cached at the last connect; it plays on the PC and ' +
            'can\'t be armed', 'headphones', 'var(--tt-sim)');
    }
    switch (coil.connection) {
        case ConnectionStatus.CONNECTING:
            return make('Connecting', connectStep ? `Connecting: ${connectStep}…` : 'Connecting to the UD3…', 'sync',
                'var(--tt-off)');
        case ConnectionStatus.RECONNECTING:
            return make('Reconnecting', 'The connection was interrupted, trying to reconnect…', 'sync', 'var(--tt-live)');
        case ConnectionStatus.BOOTLOADING:
            return make('Updating', 'Firmware update in progress', 'sync', 'var(--tt-sim)');
        case ConnectionStatus.IDLE:
            return make('No link', 'Not connected. Open the coil tab to reconnect.', 'x', 'var(--tt-live)');
    }
    const hot = isHot(coil);
    const armed = coil.ud.busActive;
    if (preview.on && !coil.ud.killBitSet) {
        return make('Preview mode', 'Preview mode: plays on the PC, the coil does not fire', 'headphones',
            'var(--tt-warn)');
    } else if (coil.ud.killBitSet) {
        // The UD3's status bit is set for any fault for now (firmware to-do: separate kill bit and fault bits)
        return make(armed ? 'Armed · killed' : 'Killed', 'Kill bit set: the coil will not fire. ' +
            (killReasons.length > 0 ? `Faults: ${killReasons.join(', ')}. ` : '') +
            '"Reset kill" clears it; the Signals tab shows all fault bits.', 'x', 'var(--tt-live)');
    } else if (ui.keptOff) {
        return make('Kept off', 'Excluded from arming (Keep off is switched on)', 'lock', 'var(--tt-off)');
    } else if (armed && hot) {
        return make('Armed · hot', 'Armed, switching inhibited until it cools down', 'warn', 'var(--tt-warn)');
    } else if (armed && firing) {
        return make('Live', 'Armed and firing', 'bolt-filled', 'var(--tt-live)');
    } else if (armed) {
        return make('Armed', 'Bus charged, waiting for a signal', 'bolt', 'var(--tt-armed)');
    } else if (hot) {
        return make('Hot', 'Temperature above the warning level', 'warn', 'var(--tt-warn)', true);
    } else {
        return make('Ready', 'Connected, disarmed, ready to arm', 'ok', 'var(--tt-ok)', true);
    }
}

function updateCoil(
    setCoils: (updater: (old: Map<CoilID, CoilInfo>) => Map<CoilID, CoilInfo>) => any,
    coil: CoilID,
    index: number,
    update: (old: CoilInfo) => Partial<CoilInfo>,
) {
    setCoils((old) => {
        const result = new Map(old);
        const oldInfo: CoilInfo = old.get(coil) || {
            connection: ConnectionStatus.IDLE,
            id: coil,
            index,
            meters: [],
            name: '',
            ud: DEFAULT_UD3_STATE,
        };
        result.set(coil, {...oldInfo, ...update(oldInfo)});
        return result;
    });
}

/** Collects the state of all coils from the main process */
export function useCoilInfos(coilIDs: CoilID[]): CoilInfo[] {
    const [coils, setCoils] = useState(new Map<CoilID, CoilInfo>());
    const index = (coil: CoilID) => coilIDs.indexOf(coil);
    useIPCListeners<CoilID, ConnectionStatus>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).updateConnectionState,
        listener: (connection) => updateCoil(setCoils, coil, index(coil), () => ({connection})),
    }));
    useIPCListeners<CoilID, UD3State>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).udState,
        listener: (ud) => updateCoil(setCoils, coil, index(coil), () => ({ud})),
    }));
    useIPCListeners<CoilID, string>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).udName,
        listener: (name) => updateCoil(setCoils, coil, index(coil), () => ({name})),
    }));
    useIPCListeners<CoilID, StereoSettings | null>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).stereo,
        listener: (stereo) => updateCoil(setCoils, coil, index(coil), () => ({stereo})),
    }));
    useIPCListeners<CoilID, number | null>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).glideMax,
        listener: (glideMax) => updateCoil(setCoils, coil, index(coil), () => ({glideMax})),
    }));
    useIPCListeners<CoilID, ISliderState>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).sliders.syncSettings,
        listener: (sliders) => updateCoil(setCoils, coil, index(coil), () => ({sliders})),
    }));
    useIPCListeners<CoilID, MeterConfig>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).meters.configure,
        listener: (config) => updateCoil(setCoils, coil, index(coil), (old) => {
            const meters = [...old.meters];
            meters[config.meterId] = {config, value: meters[config.meterId]?.value || 0};
            return {meters};
        }),
    }));
    useIPCListeners<CoilID, undefined>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).meters.reset,
        listener: () => updateCoil(setCoils, coil, index(coil), () => ({meters: []})),
    }));
    useIPCListeners<CoilID, SetMeters>(coilIDs, (coil) => ({
        channel: getToRenderIPCPerCoil(coil).meters.setValue,
        listener: (update) => updateCoil(setCoils, coil, index(coil), (old) => {
            const meters = [...old.meters];
            for (const [id, value] of Object.entries(update.values)) {
                if (meters[id]) {
                    meters[id] = {...meters[id], value};
                }
            }
            return {meters};
        }),
    }));
    const result = coilIDs.map((id, i): CoilInfo => coils.get(id) || {
        connection: ConnectionStatus.CONNECTING,
        id,
        index: i,
        meters: [],
        name: '',
        ud: DEFAULT_UD3_STATE,
    });
    return result.map((coil) => {
        const base = coil.name || `Coil ${coil.index + 1}`;
        const sameName = result.filter((other) => (other.name || `Coil ${other.index + 1}`) === base);
        const label = sameName.length > 1 ? `${base} (${sameName.indexOf(coil) + 1})` : base;
        return {...coil, label};
    });
}
