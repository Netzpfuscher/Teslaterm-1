import {CoilID, TelemetryEvent} from "../../common/constants";
import {TuneEndStatus, TuneReason} from "../../common/TuneTypes";
import {receive_main} from "./telemetry";

/*
 * Development only: a made-up tuning sweep, for working on the Tune tab without firmware that has the sweep as data.
 * Start Teslaterm with TT_TUNE_FAKE=1; every coil then counts as supporting the sweep, and "Start sweep" plays the
 * chosen scenario instead of sending "tune sweep". The frames are built as bytes and go through the real frame parser
 * (as if they came in on the manual terminal). The curve and its peaks are this file's stand-in for the firmware: the
 * Tune tab itself never looks for peaks.
 *
 * Choose the scenario from the developer tools of the main window (coil 0):
 *   require('electron').ipcRenderer.send('tune-fake0', 'two')
 * Scenarios: single, two, three, flat, edge, aborted, hang, silent, limit (ends with reason 7), refused (kill bit), refused:2 … refused:6 (other
 * reasons), each optionally with a range in kHz: 'two@40-100'.
 */
export const TUNE_FAKE = process.env.TT_TUNE_FAKE === '1';

const POINTS = 128;
const DELAY_MS = 20;

interface Scenario {
    // Resonances: frequency in kHz, height in A, width in kHz
    poles: Array<[number, number, number]>;
    // Indices of the points reported as peaks (undefined: one per pole)
    peaksAt?: number[];
    refuse?: TuneReason;
    // Ends by itself after this many points with "stopped"
    abortAfter?: number;
    // Stops sending after this many points and never ends
    hangAfter?: number;
    // Never answers at all
    silent?: boolean;
    noCurrent?: boolean;
    // The sweep's current limit in A: the first point that reaches 95 % of it is the last one (reason 7)
    limitAmps?: number;
}

const SCENARIOS: {[name: string]: Scenario} = {
    aborted: {abortAfter: 50, poles: [[55, 60, 2], [78, 45, 2.5]]},
    // Rising towards the end of the range: the highest point is the last one
    edge: {peaksAt: [POINTS - 1], poles: [[108, 70, 9]]},
    flat: {noCurrent: true, poles: []},
    hang: {hangAfter: 40, poles: [[61.3, 80, 2]]},
    limit: {limitAmps: 119.3, poles: [[63.4, 300, 2.5]]},
    silent: {poles: [], silent: true},
    single: {poles: [[63.4, 85, 2.5]]},
    three: {poles: [[48, 30, 1.5], [61, 55, 2], [83, 40, 2]]},
    two: {poles: [[55.2, 62, 2], [77.8, 48, 2.5]]},
};

const chosen = new Map<CoilID, string>();
const running = new Map<CoilID, {stop: boolean}>();

/** The scenario of the next sweep, or 'stop' for the running one */
export function fakeSweepRequested(coil: CoilID, scenario: string) {
    if (scenario === 'stop') {
        const sweep = running.get(coil);
        if (sweep) {
            sweep.stop = true;
        }
    } else {
        chosen.set(coil, scenario);
    }
}

function u16(value: number) {
    const v = Math.max(0, Math.min(0xffff, Math.round(value)));
    return [v & 0xff, v >> 8];
}

function frame(type: TelemetryEvent, data: number[]) {
    return Buffer.from([0xff, data.length + 1, type, ...data]);
}

export function playFakeSweep(coil: CoilID) {
    const [name, range] = (chosen.get(coil) || 'two').split('@');
    const [startKHz, endKHz] = range ? range.split('-').map(Number) : [40, 100];
    const refuse = /^refused(:(\d))?$/.exec(name);
    const scenario: Scenario = refuse ?
        {poles: [], refuse: refuse[2] ? Number(refuse[2]) : TuneReason.killOrFault} :
        SCENARIOS[name] || SCENARIOS.two;
    const send = (data: Buffer) => receive_main(coil, data, false, false);
    const end = (status: TuneEndStatus, reason: TuneReason, peaks: Array<[number, number, number]>) => {
        running.delete(coil);
        send(frame(TelemetryEvent.TUNE_END, [
            status, reason, peaks.length, ...peaks.flatMap(([f, i, index]) => [...u16(f), ...u16(i), ...u16(index)]),
        ]));
    };
    if (scenario.silent) {
        return;
    }
    if (scenario.refuse) {
        // As the firmware: a line of text, then TUNE_END alone
        send(Buffer.from('Tune refused (made-up sweep)\r\n'));
        setTimeout(() => end(TuneEndStatus.failed, scenario.refuse, []), 100);
        return;
    }
    const start10 = Math.round(startKHz * 10);
    const end10 = Math.round(endKHz * 10);
    // As the firmware: the first point is one step above the start, the last one at the end
    const freq = (index: number) => (((end10 - start10) * (index + 1)) >> 7) + start10;
    const current = (index: number) => {
        const f = freq(index) / 10;
        let amps = scenario.noCurrent ? 0 : 1.5 + 0.6 * Math.sin(index * 1.7);
        for (const [f0, height, width] of scenario.poles) {
            amps += height / (1 + ((f - f0) / width) ** 2);
        }
        return Math.round(amps * 10);
    };
    const state = {stop: false};
    running.set(coil, state);
    send(frame(TelemetryEvent.TUNE_START, [
        1, ...u16(POINTS), ...u16(start10), ...u16(end10), ...u16(50), ...u16(DELAY_MS), 1, ...u16(24),
    ]));
    const peakAt = (index: number): [number, number, number] => [freq(index), current(index), index];
    let index = 0;
    const step = () => {
        if (running.get(coil) !== state) {
            return;
        }
        if (state.stop || index === scenario.abortAfter) {
            end(TuneEndStatus.stopped, TuneReason.none, []);
            return;
        }
        if (index === scenario.hangAfter) {
            return;
        }
        const limit10 = scenario.limitAmps === undefined ? undefined : Math.round(scenario.limitAmps * 10);
        if (limit10 !== undefined && current(index) >= 0.95 * limit10) {
            // As the firmware: the point at the limit is the last one, then the end without peaks
            send(frame(TelemetryEvent.TUNE_POINT, [...u16(index), ...u16(freq(index)), ...u16(limit10)]));
            end(TuneEndStatus.failed, TuneReason.currentLimit, []);
            return;
        }
        send(frame(TelemetryEvent.TUNE_POINT, [...u16(index), ...u16(freq(index)), ...u16(current(index))]));
        index++;
        if (index < POINTS) {
            setTimeout(step, DELAY_MS);
            return;
        }
        if (scenario.noCurrent) {
            end(TuneEndStatus.failed, TuneReason.noCurrent, []);
            return;
        }
        // The stand-in firmware knows where its resonances are: the highest point around each pole in the range
        const indices = scenario.peaksAt ?? scenario.poles
            .filter(([f0]) => f0 * 10 >= start10 && f0 * 10 <= end10)
            .map(([f0]) => {
                let best = 0;
                for (let i = 0; i < POINTS; i++) {
                    if (Math.abs(freq(i) - f0 * 10) < Math.abs(freq(best) - f0 * 10)) {
                        best = i;
                    }
                }
                return best;
            });
        end(TuneEndStatus.complete, TuneReason.none, indices.map(peakAt));
    };
    setTimeout(step, DELAY_MS);
}
