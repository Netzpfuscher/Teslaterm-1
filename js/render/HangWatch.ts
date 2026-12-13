import {IPC_CONSTANTS_TO_MAIN} from "../common/IPCConstantsToMain";
import {processIPC} from "./ipc/IPCProvider";

/*
 * Heartbeat of the window for main/HangWatch.ts: once a second (and when the window is hidden or shown) it says how
 * many frames it drew and how long its longest task was. Missing beats, beats without frames or long tasks are
 * written to the error log, so an occasional frozen window leaves a trace.
 *
 * Node's setImmediate is watched as well: in Electron's window it sometimes stops running (electron/electron#29261).
 * React no longer depends on it (index_electron.html), but a stall is logged with its length.
 *
 * Clicks are checked too: a click that reaches the window late (the way from the mouse to the window was stuck) or
 * lands on a layer covering the whole window (it catches the clicks meant for the buttons below) is logged with what
 * it hit.
 */

const BEAT_MS = 1000;
const LATE_CLICK_MS = 500;
const IMMEDIATE_STALL_MS = 2000;
// One log entry per kind in this time at most
const CLICK_LOG_EVERY_MS = 10_000;

function report(message: string) {
    try {
        processIPC.send(IPC_CONSTANTS_TO_MAIN.reportError, {message, source: 'hang watch'});
    } catch (e) {
        // The hang watch is a help, never a new problem
    }
}

/** Short description of an element for the log: tag, id, classes and the start of its text */
function describe(element: Element) {
    const classes = [...element.classList].slice(0, 4).map((c) => '.' + c).join('');
    const text = (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return `<${element.tagName.toLowerCase()}${element.id ? '#' + element.id : ''}${classes}>` +
        (text ? ` "${text}"` : '');
}

/** The fixed layer covering most of the window the element belongs to, if any (dialog backdrops and the like) */
function coveringLayer(target: Element): Element | undefined {
    const view = target.ownerDocument.defaultView;
    if (!view) {
        return undefined;
    }
    for (let element: Element | null = target; element && element !== target.ownerDocument.body;
        element = element.parentElement) {
        if (view.getComputedStyle(element).position !== 'fixed') {
            continue;
        }
        const rect = element.getBoundingClientRect();
        if (rect.width >= view.innerWidth * 0.8 && rect.height >= view.innerHeight * 0.8) {
            return element;
        }
    }
    return undefined;
}

/** Checks once a second that Node's setImmediate runs; logs a stall and its end */
function watchSetImmediate() {
    const nodeSetImmediate = (globalThis as any).setImmediate as ((callback: () => void) => unknown) | undefined;
    if (typeof nodeSetImmediate !== 'function') {
        return;
    }
    let pendingSince: number | undefined;
    let reported = false;
    setInterval(() => {
        if (pendingSince === undefined) {
            const started = Date.now();
            pendingSince = started;
            nodeSetImmediate(() => {
                if (reported) {
                    report(`Node's setImmediate runs again after ${((Date.now() - started) / 1000).toFixed(1)} s`);
                }
                pendingSince = undefined;
                reported = false;
            });
        } else if (!reported && Date.now() - pendingSince >= IMMEDIATE_STALL_MS) {
            reported = true;
            report(`Node's setImmediate has not run for ${((Date.now() - pendingSince) / 1000).toFixed(1)} s ` +
                '(electron/electron#29261)');
        }
    }, BEAT_MS);
}

function watchClicks() {
    const lastLogged = {covered: 0, late: 0};
    const logOnce = (kind: keyof typeof lastLogged, message: string) => {
        const now = Date.now();
        if (now - lastLogged[kind] >= CLICK_LOG_EVERY_MS) {
            lastLogged[kind] = now;
            report(message);
        }
    };
    window.addEventListener('pointerdown', (ev) => {
        const target = ev.target instanceof Element ? ev.target : undefined;
        // The event's time stamp is when the mouse button went down
        const late = performance.now() - ev.timeStamp;
        if (late >= LATE_CLICK_MS) {
            logOnce('late', `A click reached the window ${(late / 1000).toFixed(1)} s late` +
                (target ? `, on ${describe(target)}` : ''));
        }
        const layer = target && coveringLayer(target);
        if (layer) {
            logOnce('covered', `A click landed on ${describe(layer)}, a layer covering the window` +
                (layer !== target ? ` (on ${describe(target)} in it)` : ''));
        }
    }, true);
}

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
    watchClicks();
    watchSetImmediate();
}
