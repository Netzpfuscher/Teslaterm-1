import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";
import {processIPC} from "./ipc/IPCProvider";

/*
 * Heartbeat of the window for main/HangWatch.ts: once a second (and when the window is hidden or shown) it says how
 * long its longest task was. Missing beats and long tasks are written to the error log, so a frozen or stuttering
 * window leaves a trace.
 */

const BEAT_MS = 1000;

export function initHangWatch() {
    let longestTaskMs = 0;
    let longestTaskStart = 0;
    try {
        new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                if (entry.duration > longestTaskMs) {
                    longestTaskMs = entry.duration;
                    longestTaskStart = performance.timeOrigin + entry.startTime;
                }
            }
        }).observe({type: 'longtask', buffered: false});
    } catch (e) {
        // Long tasks are not reported by every browser version; the beat alone still finds a frozen window
    }
    const beat = () => {
        try {
            processIPC.send(IPC_CONSTANTS_TO_MAIN.windowHeartbeat, {
                longestTaskMs: Math.round(longestTaskMs),
                longestTaskStart: Math.round(longestTaskStart),
                visible: document.visibilityState === 'visible',
            });
        } catch (e) {
            // The heartbeat is a help, never a new problem
        }
        longestTaskMs = 0;
    };
    setInterval(beat, BEAT_MS);
    document.addEventListener('visibilitychange', beat);
}
