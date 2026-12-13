import {ipcRenderer} from 'electron';
import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";

/*
 * Loads React's scheduler and react-dom before the app (index_electron.html), working around two ways Electron's
 * window can lose React's scheduled work. Both froze the UI now and then: hovering still worked, but clicks seemed to
 * do nothing, the quit question appeared only after clicking a checkbox, views changed "after ages"; a restart fixed
 * it until the next time.
 *
 * - Microtasks: react-dom queues one microtask to process its updates and queues no other until it has run. In
 *   Electron's window (Node integration) such a microtask was seen never to run (found in a frozen window on
 *   2026-12-13: updates pending, "microtask scheduled", nothing processing them). react-dom gets a queueMicrotask that
 *   runs every callback exactly once: normally as a microtask, or from a timer if it is still waiting after
 *   RESCUE_AFTER_MS (a microtask runs at the end of the current task, so it was lost). Rescues are logged.
 * - setImmediate: React's scheduler prefers Node's setImmediate (present with Node integration) to the browser's
 *   MessageChannel, and Node's setImmediate sometimes stops running in Electron's window (electron/electron#29261).
 *   The scheduler is loaded without it and uses the browser's queue, like in any browser.
 */

const RESCUE_AFTER_MS = 250;
const LOG_EVERY_MS = 60_000;

type Microtask = () => void;

/** queueMicrotask that runs a callback from a timer if its microtask got lost; onRescue gets how long it waited */
export function makeGuardedQueueMicrotask(
    nativeQueue: (callback: Microtask) => void, onRescue: (waitedMs: number, count: number) => void,
) {
    const waiting = new Set<{callback: Microtask, queued: number, done: boolean}>();
    let timer: ReturnType<typeof setInterval> | undefined;
    const rescue = () => {
        const now = performance.now();
        const lost = [...waiting].filter((entry) => now - entry.queued >= RESCUE_AFTER_MS);
        if (lost.length > 0) {
            onRescue(now - Math.min(...lost.map((entry) => entry.queued)), lost.length);
        }
        for (const entry of lost) {
            if (!entry.done) {
                entry.done = true;
                waiting.delete(entry);
                try {
                    entry.callback();
                } catch (e) {
                    // Reported like an error in a microtask, without stopping the other callbacks
                    setTimeout(() => {
                        throw e;
                    });
                }
            }
        }
        if (waiting.size === 0) {
            clearInterval(timer);
            timer = undefined;
        }
    };
    return (callback: Microtask) => {
        const entry = {callback, done: false, queued: performance.now()};
        waiting.add(entry);
        if (timer === undefined) {
            timer = setInterval(rescue, RESCUE_AFTER_MS);
        }
        nativeQueue(() => {
            if (!entry.done) {
                entry.done = true;
                waiting.delete(entry);
                callback();
            }
        });
    };
}

function report(message: string) {
    try {
        ipcRenderer.send(IPC_CONSTANTS_TO_MAIN.reportError.channel, {message, source: 'hang watch'});
    } catch (e) {
        // The log is a help, never a new problem
    }
}

/** Loads the scheduler and react-dom with the workarounds; call before anything else imports React */
export function loadReact() {
    const global = globalThis as any;
    const nodeSetImmediate = global.setImmediate;
    const nativeQueueMicrotask = global.queueMicrotask;
    let lastLogged = 0;
    const guarded = makeGuardedQueueMicrotask(nativeQueueMicrotask, (waitedMs, count) => {
        const now = Date.now();
        if (now - lastLogged >= LOG_EVERY_MS) {
            lastLogged = now;
            report(`React's update microtask was lost; ran it after ${(waitedMs / 1000).toFixed(1)} s ` +
                `(${count} waiting). Without this the window would have stopped reacting to clicks.`);
        }
    });
    global.setImmediate = undefined;
    global.queueMicrotask = guarded;
    try {
        require('scheduler');
        require('react-dom/client');
    } finally {
        global.setImmediate = nodeSetImmediate;
        global.queueMicrotask = nativeQueueMicrotask;
    }
}
