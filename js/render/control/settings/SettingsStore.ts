import {useSyncExternalStore} from "react";
import {CoilID} from "../../../common/constants";
import {getToMainIPCPerCoil} from "../../../common/IPCConstantsToMain";
import {CoilSettings, UD3ConfigOption, UD3ConfigType} from "../../../common/IPCConstantsToRenderer";
import {STEREO_POSITION_MAX, STEREO_POSITION_MIN, STEREO_VOLUME_MAX, StereoSettings} from "../../../common/Stereo";
import {belowMinimum} from "../../../common/UD3Minimums";
import {processIPC} from "../../ipc/IPCProvider";

/*
 * The settings of each coil as the Settings tab shows them: what the UD3 reported last, and the values changed in the
 * tab but not sent yet. Kept here, outside the components, so the changes survive switching tabs; every editor of the
 * tab (plain rows and visual editors) reads and writes these same pending values.
 */

export interface SettingOption extends UD3ConfigOption {
    // Not a setting of the UD3: Teslaterm's own (the stereo placement, for a UD3 whose firmware has no stereo
    // settings)
    local?: boolean;
}

export interface CoilSettingsState {
    // undefined: not read yet
    options?: SettingOption[];
    // Changed values by setting name (may equal the UD3's value again: see changedNames)
    edits: {[name: string]: string};
    // Sent, waiting for the UD3's values to be read back
    sending: boolean;
}

const STEREO_KEYS: {[name: string]: keyof StereoSettings} = {
    stereo_pos: 'position',
    stereo_slope: 'slope',
    stereo_width: 'width',
};

export const STEREO_OPTION_NAMES = ['stereo_pos', 'stereo_width', 'stereo_slope'];

function localStereoOptions(stereo: StereoSettings): SettingOption[] {
    const option = (name: string, min: number, max: number, help: string): SettingOption => ({
        current: String(stereo[STEREO_KEYS[name]]),
        help,
        local: true,
        max,
        min,
        name,
        type: UD3ConfigType.TYPE_UNSIGNED,
    });
    return [
        option('stereo_pos', STEREO_POSITION_MIN, STEREO_POSITION_MAX, 'Stereo position 1=left 64=centre 127=right'),
        option('stereo_width', 0, 127, 'Pan steps around the position at full volume'),
        option('stereo_slope', 1, STEREO_VOLUME_MAX, 'Volume drop per pan step outside the width [of 127]'),
    ];
}

/** Same value, also written differently ("42" and "42.0") */
export function sameValue(a: string, b: string) {
    const numeric = /^\s*-?[0-9]*\.?[0-9]+\s*$/;
    return a === b || (numeric.test(a) && numeric.test(b) && Number(a) === Number(b));
}

/** Why a value can't be sent, undefined if it is fine */
export function valueProblem(option: SettingOption, value: string): string | undefined {
    if (option.type === UD3ConfigType.TYPE_STRING) {
        return undefined;
    }
    const tooLow = belowMinimum(option.name, value);
    if (tooLow) {
        return tooLow;
    }
    const number = Number(value);
    if (value.trim() === '' || !Number.isFinite(number)) {
        return 'Not a number';
    }
    if (option.type !== UD3ConfigType.TYPE_FLOAT && !Number.isInteger(number)) {
        return 'Whole numbers only';
    }
    if ((option.min !== undefined && number < option.min) || (option.max !== undefined && number > option.max)) {
        return `Allowed: ${option.min ?? '…'} to ${option.max ?? '…'}`;
    }
    return undefined;
}

class CoilSettingsStore {
    private state: CoilSettingsState = {edits: {}, sending: false};
    private readonly listeners = new Set<() => any>();
    private sendingTimer: number | undefined;

    constructor(private readonly coil: CoilID) {
    }

    public readonly subscribe = (listener: () => any) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    public readonly get = () => this.state;

    /** The UD3's settings arrived (asked for by the tab, or read back after a send) */
    public receive(settings: CoilSettings) {
        const hasStereo = settings.options.some((o) => o.name === 'stereo_pos');
        const options: SettingOption[] = hasStereo ? settings.options :
            [...settings.options, ...localStereoOptions(settings.stereo)];
        // Changes that the UD3 now holds are done; the others stay
        const edits = Object.fromEntries(Object.entries(this.state.edits).filter(([name, value]) => {
            const option = options.find((o) => o.name === name);
            return option !== undefined && !sameValue(option.current, value);
        }));
        window.clearTimeout(this.sendingTimer);
        this.set({edits, options, sending: false});
    }

    public request() {
        processIPC.send(getToMainIPCPerCoil(this.coil).menu.requestCoilSettings, undefined);
    }

    public value(name: string): string {
        return this.state.edits[name] ?? this.state.options?.find((o) => o.name === name)?.current ?? '';
    }

    public edit(name: string, value: string) {
        this.editAll({[name]: value});
    }

    public editAll(values: {[name: string]: string}) {
        const edits = {...this.state.edits};
        for (const [name, value] of Object.entries(values)) {
            const option = this.state.options?.find((o) => o.name === name);
            if (!option) {
                continue;
            }
            if (option.current === value) {
                delete edits[name];
            } else {
                edits[name] = value;
            }
        }
        this.set({...this.state, edits});
    }

    /** Drops the unsent changes (of these settings; all without names) */
    public discard(names?: string[]) {
        this.set({
            ...this.state,
            edits: names ? Object.fromEntries(Object.entries(this.state.edits).filter(([n]) => !names.includes(n))) : {},
        });
    }

    /** Names of the settings with unsent changes */
    public changedNames(names?: string[]): string[] {
        return changedNames(this.state, names);
    }

    /**
     * Sends the changed values (of these settings; all without names) to the UD3
     * @return whether settings of the UD3 itself were sent (they are not in its EEPROM unless `save`)
     */
    public send(save: boolean, names?: string[]): boolean {
        const changed = this.changedNames(names)
            .map((name) => this.state.options.find((o) => o.name === name))
            .filter((option) => valueProblem(option, this.state.edits[option.name]) === undefined);
        const parms = new Map<string, string>();
        const stereo: Partial<StereoSettings> = {};
        for (const option of changed) {
            const value = this.state.edits[option.name];
            if (STEREO_KEYS[option.name]) {
                // Teslaterm keeps the stereo placement per coil and sends it to a UD3 that has the settings
                stereo[STEREO_KEYS[option.name]] = Number(value);
            } else {
                parms.set(option.name, value);
            }
        }
        if (changed.length === 0 && !save) {
            return false;
        }
        processIPC.send(getToMainIPCPerCoil(this.coil).commands.sendSettings, {
            parms,
            save,
            stereo: Object.keys(stereo).length > 0 ? stereo : undefined,
        });
        this.set({...this.state, sending: true});
        // No answer (connection lost): the changes show as unsent again
        window.clearTimeout(this.sendingTimer);
        this.sendingTimer = window.setTimeout(() => this.set({...this.state, sending: false}), 6000);
        return parms.size > 0;
    }

    private set(state: CoilSettingsState) {
        this.state = state;
        this.listeners.forEach((listener) => listener());
    }
}

export function changedNames(state: CoilSettingsState, names?: string[]): string[] {
    return Object.entries(state.edits).filter(([name, value]) => {
        const option = state.options?.find((o) => o.name === name);
        return option !== undefined && !sameValue(option.current, value) && (!names || names.includes(name));
    }).map(([name]) => name);
}

const stores = new Map<CoilID, CoilSettingsStore>();

export function settingsStore(coil: CoilID) {
    if (!stores.has(coil)) {
        stores.set(coil, new CoilSettingsStore(coil));
    }
    return stores.get(coil);
}

export type SettingsStore = CoilSettingsStore;

/** The settings of a coil and its unsent changes; re-renders when they change */
export function useCoilSettings(coil: CoilID): [CoilSettingsState, SettingsStore] {
    const store = settingsStore(coil);
    return [useSyncExternalStore(store.subscribe, store.get), store];
}

/** Number of unsent setting changes of a coil (for markers on tabs) */
export function useUnsentSettings(coil: CoilID): number {
    const [state] = useCoilSettings(coil);
    return changedNames(state).length;
}
