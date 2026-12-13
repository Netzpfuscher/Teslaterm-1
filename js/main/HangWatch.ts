import {app, BrowserWindow} from "electron";
import {IPC_CONSTANTS_TO_MAIN, WindowHeartbeat} from "../common/IPCConstantsToMain";
import {logError} from "./ErrorLog";
import {processIPC} from "./ipc/IPCProvider";

/*
 * Finds a frozen or stuttering window (render/HangWatch.ts sends a heartbeat once a second) and writes what happened
 * into the error log (main/ErrorLog.ts), with its start and its length:
 * - no beat for a while: the window's code was stuck (busy, waiting, or paused in a debugger);
 * - beats but no frames while visible: the code ran, but nothing was drawn (graphics);
 * - the window thinks it is hidden although it has the focus: it draws nothing and its timers slow down;
 * - a single task over a second: the window stuttered;
 * - a crashed window or helper process (graphics, network, ...);
 * - this (main) process blocked: it also passes the mouse and keys on to the window, so clicks wait meanwhile.
 */

const SILENT_MS = 5000;
const NO_FRAMES_BEATS = 3;
const LONG_TASK_MS = 1000;
const SOURCE = 'window hang';
const MAIN_TICK_MS = 250;
const MAIN_BLOCKED_MS = 1000;

let lastBeat = Date.now();
let lastVisible = true;
let silentSince: number | undefined;
let beatsWithoutFrames = 0;
let notDrawingSince: number | undefined;
let hiddenWithFocusSince: number | undefined;
let lastMainTick = Date.now();

function seconds(ms: number) {
    return (ms / 1000).toFixed(1) + ' s';
}

function onBeat(window: BrowserWindow, beat: WindowHeartbeat) {
    const now = Date.now();
    const focused = !window.isDestroyed() && window.isFocused() && !window.isMinimized();
    if (!beat.visible && focused && hiddenWithFocusSince === undefined) {
        hiddenWithFocusSince = now;
        logError(SOURCE, 'The window has the focus but thinks it is hidden: it draws nothing and runs slowly');
    } else if (beat.visible && hiddenWithFocusSince !== undefined) {
        logError(SOURCE, `The window knows it is visible again after ${seconds(now - hiddenWithFocusSince)}`);
        hiddenWithFocusSince = undefined;
    }
    if (silentSince !== undefined) {
        logError(SOURCE, `The window answers again after ${seconds(now - silentSince)} (stuck since ` +
            `${new Date(silentSince).toISOString()})`);
        silentSince = undefined;
    }
    lastBeat = now;
    lastVisible = beat.visible;
    if (beat.longestTaskMs >= LONG_TASK_MS) {
        logError(SOURCE, `The window was blocked for ${seconds(beat.longestTaskMs)} by one task (from ` +
            `${new Date(beat.longestTaskStart).toISOString()})`);
    }
    if (beat.visible && beat.frames === 0) {
        beatsWithoutFrames++;
        if (beatsWithoutFrames === NO_FRAMES_BEATS) {
            notDrawingSince = now - NO_FRAMES_BEATS * 1000;
            logError(SOURCE, `The window runs but has drawn nothing for ${NO_FRAMES_BEATS} s (graphics stuck?)`);
        }
    } else {
        if (notDrawingSince !== undefined) {
            logError(SOURCE, `The window draws again after ${seconds(now - notDrawingSince)}`);
            notDrawingSince = undefined;
        }
        beatsWithoutFrames = 0;
    }
}

/** Notices when this process could not run for a while (its timers come late) */
function checkMainProcess() {
    const now = Date.now();
    const gap = now - lastMainTick - MAIN_TICK_MS;
    lastMainTick = now;
    if (gap >= MAIN_BLOCKED_MS) {
        logError(SOURCE, `Teslaterm's main process was blocked for ${seconds(gap)} (from ` +
            `${new Date(now - gap).toISOString()}); clicks and keys wait meanwhile`);
        // The window's beats waited too: that is not the window's fault
        if (silentSince === undefined) {
            lastBeat = now;
        }
    }
}

function checkSilence(window: BrowserWindow) {
    if (silentSince !== undefined || window.isDestroyed()) {
        return;
    }
    if (Date.now() - lastMainTick >= MAIN_TICK_MS + MAIN_BLOCKED_MS) {
        // This process itself was blocked (checkMainProcess logs it): the beats were waiting here
        checkMainProcess();
        return;
    }
    // Hidden or minimized windows slow their timers down to a beat per minute: that is no hang
    const visible = lastVisible && window.isVisible() && !window.isMinimized();
    if (visible && Date.now() - lastBeat > SILENT_MS) {
        silentSince = lastBeat;
        logError(SOURCE, `The window has not answered for ${seconds(Date.now() - lastBeat)} ` +
            '(busy, waiting, or paused in a debugger)');
    }
}

export function watchWindow(window: BrowserWindow) {
    processIPC.on(IPC_CONSTANTS_TO_MAIN.windowHeartbeat, (beat) => onBeat(window, beat));
    const timer = setInterval(() => checkSilence(window), 1000);
    const mainTimer = setInterval(checkMainProcess, MAIN_TICK_MS);
    window.on('closed', () => {
        clearInterval(timer);
        clearInterval(mainTimer);
    });
    window.webContents.on('render-process-gone', (_event, details) => {
        if (details.reason !== 'clean-exit') {
            logError(SOURCE, `The window's process ended: ${details.reason} (exit code ${details.exitCode})`);
        }
    });
    window.webContents.on('did-start-loading', () => {
        // A reload starts a new heartbeat
        lastBeat = Date.now();
    });
    app.on('child-process-gone', (_event, details) => {
        if (details.reason !== 'clean-exit') {
            logError(SOURCE, `Helper process ${details.type}${details.name ? ' (' + details.name + ')' : ''} ` +
                `ended: ${details.reason} (exit code ${details.exitCode})`);
        }
    });
}
