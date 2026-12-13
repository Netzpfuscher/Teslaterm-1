import {BrowserWindow} from "electron";
import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";
import {MainIPC} from "./ipc/IPCProvider";

/*
 * Pop-out windows (render/PopOutWindow.tsx) are opened by the renderer with window.open; each gets its own frame name.
 * The renderer can keep one in front of all other windows ("always on top"), which only the main process can do.
 */

const windows = new Map<string, BrowserWindow>();
// What the renderer asked for, also before the window is known here (the request can arrive first)
const wanted = new Map<string, boolean>();

function apply(frameName: string) {
    const window = windows.get(frameName);
    if (window && !window.isDestroyed()) {
        window.setAlwaysOnTop(wanted.get(frameName) ?? false);
    }
}

export function trackPopOut(window: BrowserWindow, frameName: string) {
    if (!frameName) {
        return;
    }
    windows.set(frameName, window);
    window.on('closed', () => {
        if (windows.get(frameName) === window) {
            windows.delete(frameName);
            wanted.delete(frameName);
        }
    });
    apply(frameName);
}

export function registerPopOutIPC(ipc: MainIPC) {
    ipc.on(IPC_CONSTANTS_TO_MAIN.setPopOutOnTop, ({frameName, onTop}) => {
        wanted.set(frameName, onTop);
        apply(frameName);
    });
}
