import {ipcRenderer} from 'electron';
import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";

/*
 * Loads react-dom before the app (index_electron.html) with a guard against a lost update microtask, which froze the
 * UI now and then: hovering still worked, but clicks seemed to do nothing, the quit question appeared only after
 * clicking a checkbox, views changed "after ages"; a restart fixed it until the next time.
 *
 * react-dom queues one microtask to process its updates and queues no other until it has run. In Electron's window
 * (Node integration) such a microtask was seen never to run (found in a frozen window on 2026-12-13: updates pending,
 * "microtask scheduled", nothing processing them). react-dom gets a queueMicrotask that runs every callback exactly
 * once: normally as a microtask, or from a timer if it is still waiting after RESCUE_AFTER_MS (a microtask runs at the
 * end of the current task, so it was lost). Rescues are logged.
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

/** Loads react-dom with the guard; call before anything else imports React */
export function loadReact() {
    const global = globalThis as any;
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
    global.queueMicrotask = guarded;
    try {
        require('react-dom/client');
    } finally {
        global.queueMicrotask = nativeQueueMicrotask;
    }
}
