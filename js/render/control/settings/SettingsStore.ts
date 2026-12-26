import {useSyncExternalStore} from "react";
import {CoilID} from "../../../common/constants";
import {getToMainIPCPerCoil, IPC_CONSTANTS_TO_MAIN} from "../../../common/IPCConstantsToMain";
import {
    CoilSettings, IPC_CONSTANTS_TO_RENDERER, UD3ConfigOption, UD3ConfigType,
} from "../../../common/IPCConstantsToRenderer";
import {STEREO_POSITION_MAX, STEREO_POSITION_MIN, STEREO_VOLUME_MAX, StereoSettings} from "../../../common/Stereo";
import {isSweepRunning} from "../../../common/TuneTypes";
import {belowMinimum} from "../../../common/UD3Minimums";
import {CoilVersion, UpdateState} from "../../../common/UpdateTypes";
import {processIPC} from "../../ipc/IPCProvider";
import {getTuneStore} from "../tune/TuneStore";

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
    // A tuning sweep runs on this coil: the UD3 takes no settings and can't save them until it has ended
    sweepRunning: boolean;
    // The revision the board itself reports (see reportedBoardRevision); undefined if it reports none
    boardRevision?: number;
}

// The UD3 setting for the board revision. A board that reports its revision is never set to another one.
export const BOARD_REVISION_SETTING = 'hw_rev';

/**
 * The revision a UD3 board reports through its strap pins (UD3 feature "hw_rev": 1 = 3.1b, 2 = 3.1c). undefined where
 * the board reports none (0: boards up to 3.1a, QFN boards, the simulator) or the firmware doesn't say (older firmware):
 * there the revision is the setting hw_rev, chosen by the user.
 */
export function reportedBoardRevision(version: CoilVersion | undefined): number | undefined {
    const text = version?.hwRev?.trim();
    const revision = text !== undefined && /^[0-9]+$/.test(text) ? Number(text) : 0;
    return revision > 0 ? revision : undefined;
}

/*
 * Settings the UD3 changes for the time of a tuning sweep and puts back at its end (UD3 autotune.c). What it reports
 * for them during a sweep are not the coil's settings.
 */
const SWEEP_TEMPORARY = ['start_freq', 'min_fb_current', 'start_cycles', 'max_fb_errors'];
// After a sweep has ended the settings are read again, this long after its end
const READ_AFTER_SWEEP_MS = 500;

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

/**
 * Decimal places a setting takes, undefined for any number (float settings).
 *
 * The UD3 stores most settings as whole numbers. Some have a divider (start_freq: 635 is 63.5 kHz): for those it
 * reports the value with as many decimal places as the divider has ("63.5", "1.80", "0.500"; cli_basic.c
 * print_param_buffer) and reads a typed value as a decimal number; what goes beyond those places is cut off. A setting
 * without a divider is reported without a point, and the UD3 reads only the digits before a point (strtoul).
 */
export function settingDecimals(option: SettingOption): number | undefined {
    if (option.type === UD3ConfigType.TYPE_FLOAT) {
        return undefined;
    }
    const point = option.current.indexOf('.');
    return point < 0 ? 0 : option.current.length - point - 1;
}

/** The smallest step of a setting (0.1 for one decimal place), 'any' for float settings */
export function settingStep(option: SettingOption): number | 'any' {
    const decimals = settingDecimals(option);
    return decimals === undefined ? 'any' : Number((10 ** -decimals).toFixed(decimals));
}

// What the UD3 reads as written: digits with an optional decimal point (no "1e3", no "0x10", which it would misread)
const PLAIN_NUMBER = /^-?[0-9]+(\.[0-9]+)?$/;
const FLOAT_NUMBER = /^-?([0-9]+\.?[0-9]*|\.[0-9]+)(e[+-]?[0-9]+)?$/i;

/** Why a value can't be sent, undefined if it is fine */
export function valueProblem(option: SettingOption, value: string): string | undefined {
    if (option.type === UD3ConfigType.TYPE_STRING) {
        return undefined;
    }
    const tooLow = belowMinimum(option.name, value);
    if (tooLow) {
        return tooLow;
    }
    const text = value.trim();
    const decimals = settingDecimals(option);
    const number = Number(text);
    if (text === '' || !Number.isFinite(number) || !(decimals === undefined ? FLOAT_NUMBER : PLAIN_NUMBER).test(text)) {
        return 'Not a number';
    }
    if (decimals !== undefined) {
        const point = text.indexOf('.');
        // Zeros at the end don't count ("63.50" is 63.5)
        const given = point < 0 ? 0 : text.slice(point + 1).replace(/0+$/, '').length;
        if (given > decimals) {
            return decimals === 0 ? 'Whole numbers only' :
                `At most ${decimals} decimal place${decimals === 1 ? '' : 's'} (steps of ${settingStep(option)})`;
        }
    }
    if ((option.min !== undefined && number < option.min) || (option.max !== undefined && number > option.max)) {
        return `Allowed: ${option.min ?? '…'} to ${option.max ?? '…'}`;
    }
    return undefined;
}

class CoilSettingsStore {
    private state: CoilSettingsState = {edits: {}, sending: false, sweepRunning: false};
    private readonly listeners = new Set<() => any>();
    private sendingTimer: number | undefined;

    constructor(private readonly coil: CoilID) {
        const tune = getTuneStore(coil);
        tune.subscribe(() => this.setSweepRunning(isSweepRunning(tune.sweep)));
        this.state.sweepRunning = isSweepRunning(tune.sweep);
    }

    public readonly subscribe = (listener: () => any) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    public readonly get = () => this.state;

    /** The UD3's settings arrived (asked for by the tab, or read back after a send) */
    public receive(settings: CoilSettings) {
        const hasStereo = settings.options.some((o) => o.name === 'stereo_pos');
        const reported: SettingOption[] = hasStereo ? settings.options :
            [...settings.options, ...localStereoOptions(settings.stereo)];
        // Read during a tuning sweep: the values the sweep changes for its time are not the coil's settings. The
        // ones read before stay (all settings are read again when the sweep has ended).
        const temporary = (name: string) => this.state.sweepRunning && SWEEP_TEMPORARY.includes(name);
        const options = reported.map((option) => temporary(option.name) &&
            this.state.options?.find((o) => o.name === option.name) || option);
        // Changes that the UD3 now holds are done; the others stay
        const edits = Object.fromEntries(Object.entries(this.state.edits).filter(([name, value]) => {
            const option = options.find((o) => o.name === name);
            return option !== undefined && (temporary(name) || !sameValue(option.current, value)) &&
                this.mayEdit(name, value);
        }));
        window.clearTimeout(this.sendingTimer);
        this.set({...this.state, edits, options, sending: false});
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
            if (!option || !this.mayEdit(name, value)) {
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
        if (this.state.sweepRunning) {
            // The main process would refuse it (Commands.ts): the changes stay unsent
            return false;
        }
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
                parms.set(option.name, value.trim());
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

    /** What the UD3 reports about its board arrived (with the version info of the session's coils) */
    public setBoardRevision(revision: number | undefined) {
        if (revision === this.state.boardRevision) {
            return;
        }
        this.state = {...this.state, boardRevision: revision};
        // A change to another revision than the board's goes
        this.set({
            ...this.state,
            edits: Object.fromEntries(Object.entries(this.state.edits).filter(([n, v]) => this.mayEdit(n, v))),
        });
    }

    /** False for the board revision of a board that reports another one itself */
    private mayEdit(name: string, value: string) {
        return name !== BOARD_REVISION_SETTING || this.state.boardRevision === undefined ||
            Number(value) === this.state.boardRevision;
    }

    private setSweepRunning(running: boolean) {
        if (running === this.state.sweepRunning) {
            return;
        }
        if (running) {
            // What was sent just before may have been refused: it shows as unsent until the UD3's values say otherwise
            window.clearTimeout(this.sendingTimer);
        } else if (this.state.options) {
            // The UD3 has put its settings back: show what it holds now
            window.setTimeout(() => this.request(), READ_AFTER_SWEEP_MS);
        }
        this.set({...this.state, sending: running ? false : this.state.sending, sweepRunning: running});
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
// What the UD3s report about themselves (main/updates/UpdateCheck.ts): the board revision comes from there
let versions: UpdateState | undefined;
let listeningForVersions = false;

function boardRevisionOf(coil: CoilID) {
    return reportedBoardRevision(versions?.coils.find((c) => c.coil === coil && c.connected)?.version);
}

export function settingsStore(coil: CoilID) {
    if (!listeningForVersions) {
        listeningForVersions = true;
        processIPC.on(IPC_CONSTANTS_TO_RENDERER.updateState, (state) => {
            versions = state;
            stores.forEach((store, id) => store.setBoardRevision(boardRevisionOf(id)));
        });
        processIPC.send(IPC_CONSTANTS_TO_MAIN.updates.requestState, undefined);
    }
    if (!stores.has(coil)) {
        const store = new CoilSettingsStore(coil);
        store.setBoardRevision(boardRevisionOf(coil));
        stores.set(coil, store);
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

/** A tuning sweep runs on this coil: it takes no settings and can't save them until the sweep has ended */
export function useSweepRunning(coil: CoilID): boolean {
    const [state] = useCoilSettings(coil);
    return state.sweepRunning;
}
