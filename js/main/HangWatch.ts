import {app, BrowserWindow} from "electron";
import {IPC_CONSTANTS_TO_MAIN, WindowHeartbeat} from "../common/IPCConstantsToMain";
import {logError} from "./ErrorLog";
import {processIPC} from "./ipc/IPCProvider";

/*
 * Finds a frozen or stuttering window (render/HangWatch.ts sends a heartbeat once a second) and writes what happened
 * into the error log (main/ErrorLog.ts), with its start and its length:
 * - no beat for a while: the window's code was stuck (busy, waiting, or paused in a debugger);
 * - a single task over a second: the window stuttered;
 * - a crashed window or helper process (graphics, network, ...).
 */

const SILENT_MS = 5000;
const LONG_TASK_MS = 1000;
const SOURCE = 'window hang';

let lastBeat = Date.now();
let lastVisible = true;
let silentSince: number | undefined;

function seconds(ms: number) {
    return (ms / 1000).toFixed(1) + ' s';
}

function onBeat(beat: WindowHeartbeat) {
    const now = Date.now();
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
}

function checkSilence(window: BrowserWindow) {
    if (silentSince !== undefined || window.isDestroyed()) {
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
    processIPC.on(IPC_CONSTANTS_TO_MAIN.windowHeartbeat, onBeat);
    const timer = setInterval(() => checkSilence(window), 1000);
    window.on('closed', () => clearInterval(timer));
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
