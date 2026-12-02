import {app} from "electron";
import * as fs from "fs";
import * as path from "path";
import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";
import {ToastSeverity} from "../common/IPCConstantsToRenderer";
import {ipcs, processIPC} from "./ipc/IPCProvider";

/*
 * Errors that would otherwise only show in a console (main process: uncaught exceptions and rejections; window:
 * uncaught errors and React's error reports) go into a log file in Teslaterm's user data folder, so a crash or a frozen
 * window can be examined afterwards. The alarm list says once a minute that something was logged.
 */

const MAX_LOG_BYTES = 2_000_000;
const NOTICE_EVERY_MS = 60_000;
let lastNotice = 0;

export function errorLogPath() {
    return path.join(app.getPath('userData'), 'teslaterm-errors.log');
}

export function logError(source: string, error: unknown) {
    const text = error instanceof Error ? (error.stack || error.message) : String(error);
    console.error(`[${source}]`, text);
    try {
        const file = errorLogPath();
        // Kept small: a full log starts over
        if (fs.existsSync(file) && fs.statSync(file).size > MAX_LOG_BYTES) {
            fs.renameSync(file, file + '.old');
        }
        fs.appendFileSync(file, `${new Date().toISOString()} [${source}] ${text}\n\n`);
    } catch (e) {
        console.error('Writing the error log', e);
    }
    if (Date.now() - lastNotice > NOTICE_EVERY_MS) {
        lastNotice = Date.now();
        try {
            ipcs.misc.openGenericToast('Internal error', `Logged to ${errorLogPath()}: ${text.split('\n')[0]}`,
                ToastSeverity.error);
        } catch (e) {
            // No window yet
        }
    }
}

export function initErrorLog() {
    process.on('uncaughtException', (e) => logError('main, uncaught', e));
    process.on('unhandledRejection', (e) => logError('main, unhandled rejection', e));
    processIPC.on(IPC_CONSTANTS_TO_MAIN.reportError, ({source, message}) => logError('window, ' + source, message));
}
