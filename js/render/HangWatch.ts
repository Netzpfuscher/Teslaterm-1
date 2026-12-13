import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";
import {processIPC} from "./ipc/IPCProvider";

/*
 * Heartbeat of the window for main/HangWatch.ts: once a second (and when the window is hidden or shown) it says how
 * many frames it drew and how long its longest task was. Missing beats, beats without frames or long tasks are
 * written to the error log, so an occasional frozen window leaves a trace.
 */

const BEAT_MS = 1000;

export function initHangWatch() {
    let frames = 0;
    let longestTaskMs = 0;
    let longestTaskStart = 0;
    const countFrame = () => {
        frames++;
        requestAnimationFrame(countFrame);
    };
    requestAnimationFrame(countFrame);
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
                frames,
                longestTaskMs: Math.round(longestTaskMs),
                longestTaskStart: Math.round(longestTaskStart),
                visible: document.visibilityState === 'visible',
            });
        } catch (e) {
            // The heartbeat is a help, never a new problem
        }
        frames = 0;
        longestTaskMs = 0;
    };
    setInterval(beat, BEAT_MS);
    document.addEventListener('visibilitychange', beat);
}
