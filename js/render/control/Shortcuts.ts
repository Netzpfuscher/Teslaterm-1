import {useSyncExternalStore} from "react";

/*
 * Keyboard shortcuts of the main screen (MainScreen.tsx, the note view's zoom in MusicPanel.tsx), assignable in the
 * shortcut editor (ShortcutEditor.tsx, top bar menu "Keyboard Settings…"). Stored per computer. Esc always stays the E-stop.
 */

export type ShortcutAction = 'estop' | 'playPause' | 'nextUp' | 'nextDown' | 'loadNext' | 'back5' | 'forward5' |
    'toStart' | 'cue' | 'stopPoint' | 'loop' | 'zoomIn' | 'zoomOut';

export interface ShortcutInfo {
    label: string;
    defaults: string[];
    // Keys that can't be removed (safety)
    fixed?: string[];
}

export const SHORTCUTS: {[action in ShortcutAction]: ShortcutInfo} = {
    back5: {defaults: ['ArrowLeft', ','], label: '5 s back'},
    cue: {defaults: ['I'], label: 'Cue point at the position (at it: remove it)'},
    estop: {defaults: ['Escape'], fixed: ['Escape'], label: 'E-stop'},
    forward5: {defaults: ['ArrowRight', '.'], label: '5 s forward'},
    loadNext: {defaults: ['Enter'], label: 'Load the song marked NEXT (while stopped)'},
    loop: {defaults: ['L'], label: 'Loop on / off'},
    nextDown: {defaults: ['ArrowDown'], label: 'NEXT marker down'},
    nextUp: {defaults: ['ArrowUp'], label: 'NEXT marker up'},
    playPause: {defaults: ['Space'], label: 'Play / pause (TR mode: start / stop TR)'},
    stopPoint: {defaults: ['O'], label: 'Stop point at the position (at it: remove it)'},
    toStart: {defaults: ['Home'], label: 'Back to the start'},
    zoomIn: {defaults: ['+', '='], label: 'Zoom the note view in'},
    zoomOut: {defaults: ['-', '_'], label: 'Zoom the note view out'},
};

export const SHORTCUT_ORDER: ShortcutAction[] = ['estop', 'playPause', 'toStart', 'back5', 'forward5', 'cue',
    'stopPoint', 'loop', 'nextUp', 'nextDown', 'loadNext', 'zoomIn', 'zoomOut'];

const STORAGE_KEY = 'tt.shortcuts';
type Assignments = Partial<{[action in ShortcutAction]: string[]}>;

function load(): Assignments {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch (e) {
        return {};
    }
}

let custom: Assignments = load();
let version = 0;
const listeners = new Set<() => any>();

/** Name of a key press as shown and stored, e.g. "Space", "Ctrl+S", "ArrowLeft", "I"; undefined for lone modifiers */
export function keyName(ev: KeyboardEvent): string | undefined {
    if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(ev.key)) {
        return undefined;
    }
    const base = ev.key === ' ' ? 'Space' : ev.key.length === 1 ? ev.key.toUpperCase() : ev.key;
    // Shift only counts for named keys: for characters it is already part of the character ("+", "_")
    return (ev.ctrlKey || ev.metaKey ? 'Ctrl+' : '') + (ev.altKey ? 'Alt+' : '') +
        (ev.shiftKey && ev.key.length > 1 ? 'Shift+' : '') + base;
}

/** The keys of an action (its fixed ones always included) */
export function shortcutKeys(action: ShortcutAction): string[] {
    const info = SHORTCUTS[action];
    const keys = custom[action] ?? info.defaults;
    return [...new Set([...(info.fixed ?? []), ...keys])];
}

/** True if the key press is one of the action's keys */
export function isShortcut(action: ShortcutAction, ev: KeyboardEvent) {
    const name = keyName(ev);
    return name !== undefined && shortcutKeys(action).includes(name);
}

function changed() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(custom));
    } catch (e) {
        // Only kept for this session then
    }
    ++version;
    listeners.forEach((l) => l());
}

/** Assigns a key to an action; it is taken away from any other action that had it */
export function assignShortcut(action: ShortcutAction, key: string) {
    for (const other of SHORTCUT_ORDER) {
        if (other !== action && shortcutKeys(other).includes(key) && !SHORTCUTS[other].fixed?.includes(key)) {
            custom = {...custom, [other]: shortcutKeys(other).filter((k) => k !== key)};
        }
    }
    custom = {...custom, [action]: [...shortcutKeys(action).filter((k) => k !== key), key]};
    changed();
}

export function removeShortcut(action: ShortcutAction, key: string) {
    if (SHORTCUTS[action].fixed?.includes(key)) {
        return;
    }
    custom = {...custom, [action]: shortcutKeys(action).filter((k) => k !== key)};
    changed();
}

export function resetShortcuts() {
    custom = {};
    changed();
}

/** The action a key is assigned to (for the editor's "already used by" note) */
export function actionOfKey(key: string): ShortcutAction | undefined {
    return SHORTCUT_ORDER.find((action) => shortcutKeys(action).includes(key));
}

export function useShortcuts() {
    return useSyncExternalStore((l) => {
        listeners.add(l);
        return () => listeners.delete(l);
    }, () => version);
}

/** Shown in hints, e.g. "Space" or "ArrowLeft / ," */
export function shortcutText(action: ShortcutAction) {
    return shortcutKeys(action).map((k) => k.replace('Arrow', '').replace('Escape', 'Esc')).join(' / ');
}
