import {globalShortcut} from "electron";
import {IPC_CONSTANTS_TO_RENDERER, MediaKey, MediaKeyState, ToastSeverity} from "../common/IPCConstantsToRenderer";
import {MediaKeyMode, mediaKeyMode} from "../common/UIConfig";
import {ipcs, processIPC} from "./ipc/IPCProvider";
import {getUIConfig} from "./UIConfigHandler";

/*
 * The keyboard's media keys (Play/Pause, Stop, Next track, Previous track) for the player, if switched on in
 * "Keyboard Settings" (syncedConfig.mediaKeys, off by default). They are registered system-wide, so they also work
 * while another window has the focus; other programs don't get them meanwhile. A key press only goes to the main
 * screen, which handles it with the same checks as its own keys and buttons (render/control/MainScreen.tsx); nothing
 * starts from here. "Pause and stop only" takes just Play/Pause and Stop (Next and Previous stay with other programs),
 * and the main screen lets them start nothing.
 */

const KEYS: Array<{accelerator: string, key: MediaKey, name: string, modes: MediaKeyMode[]}> = [
    {accelerator: 'MediaPlayPause', key: 'playPause', modes: ['all', 'stopOnly'], name: 'Play/Pause'},
    {accelerator: 'MediaStop', key: 'stop', modes: ['all', 'stopOnly'], name: 'Stop'},
    {accelerator: 'MediaNextTrack', key: 'next', modes: ['all'], name: 'Next track'},
    {accelerator: 'MediaPreviousTrack', key: 'previous', modes: ['all'], name: 'Previous track'},
];

let failed: string[] = [];
// A failed registration at startup is shown once the main screen is there
let problemToAnnounce = false;

function getMode() {
    return mediaKeyMode(getUIConfig().syncedConfig);
}

/** Gives back the keys the mode doesn't use (all of them by default) */
function release(mode: MediaKeyMode = 'off') {
    for (const {accelerator, modes} of KEYS) {
        if (!modes.includes(mode) && globalShortcut.isRegistered(accelerator)) {
            globalShortcut.unregister(accelerator);
        }
    }
}

export function getMediaKeyState(): MediaKeyState {
    return {failed, mode: getMode()};
}

export function sendMediaKeyState() {
    processIPC?.send(IPC_CONSTANTS_TO_RENDERER.mediaKeyState, getMediaKeyState());
}

/** Registers or releases the keys as the setting says, and tells the window */
export function applyMediaKeys(atStartup: boolean = false) {
    failed = [];
    const mode = getMode();
    release(mode);
    if (mode !== 'off') {
        for (const {accelerator, key, modes, name} of KEYS) {
            if (!modes.includes(mode) || globalShortcut.isRegistered(accelerator)) {
                continue;
            }
            let ok = false;
            try {
                ok = globalShortcut.register(
                    accelerator, () => processIPC?.send(IPC_CONSTANTS_TO_RENDERER.mediaKey, key),
                );
            } catch (e) {
                console.warn('Registering media key', accelerator, e);
            }
            if (!ok) {
                failed.push(name);
            }
        }
        if (failed.length > 0) {
            console.warn('Media keys held by another program:', failed.join(', '));
        }
    }
    problemToAnnounce = atStartup && failed.length > 0;
    sendMediaKeyState();
}

/** The main screen is there: a problem from startup is shown now */
export function announceMediaKeyProblem() {
    if (problemToAnnounce) {
        problemToAnnounce = false;
        ipcs.misc.openGenericToast(
            'Media keys',
            `Another program is using these media keys, so they don't control Teslaterm: ${failed.join(', ')}. ` +
            'See "Keyboard Settings" in the top bar menu.',
            ToastSeverity.warning,
            'media-keys',
        );
    }
}

/** Teslaterm quits: other programs get the keys back */
export function releaseMediaKeys() {
    release();
}
