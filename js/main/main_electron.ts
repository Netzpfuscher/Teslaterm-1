import {app, BrowserWindow} from "electron";
import * as path from "path";
import {init} from "./init";
import {saveUIConfigNow} from "./UIConfigHandler";
import {confirmQuitWithVMS} from "./vms/SessionVMS";
import {confirmQuitWithSongSettings} from "./midi/MidiSettingsPrompt";
import {IPC_CONSTANTS_TO_RENDERER} from "../common/IPCConstantsToRenderer";
import {askUser} from "./ipc/AppQuestion";
import {isShowMode} from "./ShowMode";
import {trackPopOut} from "./PopOutWindows";
import {watchWindow} from "./HangWatch";
import {applyMediaKeys, releaseMediaKeys} from "./MediaKeys";

export let mainWindow: BrowserWindow;

// The media keys are Teslaterm's own (main/MediaKeys.ts, only if switched on). Without this, Chromium takes them for
// the sound of the window (the PC preview) whenever Windows thinks Teslaterm is the current media player, and
// registered keys only arrive in that case.
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');

function createWindow() {
    init();
    // Create the browser window.
    mainWindow = new BrowserWindow({
        webPreferences: {
            // TODO the goal is for both of these to be removed at some point
            nodeIntegration: true,
            contextIsolation: false,
        },
    });

    // and load the index.html of the app.
    mainWindow.loadFile(path.join(__dirname, "../../index_electron.html"));

    // Open the DevTools.
    // mainWindow.webContents.openDevTools();

    mainWindow.setMenuBarVisibility(false);
    // A frozen or stuttering window is written to the error log
    watchWindow(mainWindow);
    // The keyboard's media keys, if switched on ("Keyboard Settings")
    applyMediaKeys(true);

    // Pop-out windows (undocked sidebars, scope, console) are blank windows filled by the main window's renderer
    // (render/PopOutWindow.tsx); nothing else may open a window
    mainWindow.webContents.setWindowOpenHandler(({url}) => {
        if (url === '' || url === 'about:blank') {
            return {
                action: 'allow',
                overrideBrowserWindowOptions: {autoHideMenuBar: true, backgroundColor: '#161616'},
            };
        }
        return {action: 'deny'};
    });
    // Each pop-out opens with its own frame name, so the window can find its BrowserWindow (always on top)
    mainWindow.webContents.on('did-create-window', (window, {frameName}) => trackPopOut(window, frameName));

    // Unsaved VMS presets and song settings: ask before closing
    let closeConfirmed = false;
    mainWindow.on("close", (event) => {
        if (closeConfirmed) {
            return;
        }
        event.preventDefault();
        if (isShowMode()) {
            // Not even a question during a show: a note near the close button says why
            mainWindow?.webContents.send(IPC_CONSTANTS_TO_RENDERER.closeBlocked.channel);
            return;
        }
        askUser({
            buttons: ['Quit', 'Cancel'],
            cancelId: 1,
            defaultId: 1,
            detail: 'Connected coils are disconnected.',
            message: 'Do you really want to quit Teslaterm?',
            title: 'Quit',
        })
            .then(async ({response}) => response === 0 && await confirmQuitWithVMS())
            .then(async (ok) => ok && await confirmQuitWithSongSettings())
            .then((ok) => {
                if (ok) {
                    closeConfirmed = true;
                    mainWindow?.close();
                }
            })
            .catch((e) => {
                console.error('Asking about unsaved presets', e);
                closeConfirmed = true;
                mainWindow?.close();
            });
    });

    mainWindow.on("closed", () => {
        mainWindow = null;
    });
}

// Only one Teslaterm at a time (docs 04: two instances connected to the same coils would fight over its presets).
// Starting it again brings the running window to the front.
if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) {
                mainWindow.restore();
            }
            mainWindow.focus();
        }
    });
    app.on("ready", createWindow);
}

app.on("window-all-closed", () => {
    // On OS X it is common for applications and their menu bar
    // to stay active until the user quits explicitly with Cmd + Q
    if (process.platform !== "darwin") {
        app.quit();
    }
});

app.on("activate", () => {
    // On OS X it"s common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (mainWindow === null) {
        createWindow();
    }
});

let disconnectingBeforeQuit = false;

app.on('will-quit', (event: {preventDefault: () => void}) => {
    if (disconnectingBeforeQuit) {
        return;
    }
    // Load the connection module lazily: importing it at startup creates a
    // cycle through init(), which can leave the app without a main window.
    const connection = require("./connection/connection") as typeof import("./connection/connection");
    const connectedCoils = connection.getConnectedCoils();
    if (connectedCoils.length === 0) {
        return;
    }
    event.preventDefault();
    disconnectingBeforeQuit = true;
    void Promise.all(connectedCoils.map(coil =>
        connection.disconnectFrom(coil).catch(error => console.warn("Disconnect before quit failed:", error)),
    )).finally(() => {
        saveUIConfigNow();
        app.quit();
    });
});

app.on('will-quit', saveUIConfigNow);
app.on('will-quit', releaseMediaKeys);

// Simulated coils (connection types "Simulated UD3"): their simulators end with Teslaterm
app.on('quit', () => {
    const simulator = require("./connection/simulator/Simulator") as typeof import("./connection/simulator/Simulator");
    simulator.stopAllSimulators(true);
});
