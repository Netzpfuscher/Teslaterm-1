import {
    TunePeak, TunePoint, TuneProblem, TuneReason, TuneState,
} from "../../../common/TuneTypes";

/*
 * What the Tune view says about a sweep. The peaks are the ones the UD3 reports; this file only applies the rule which
 * of them to recommend and words the messages. No peak is ever searched for here.
 */

/** The one number format of the Tune view: kHz with one decimal and a point */
export function formatKHz(kHz: number) {
    return `${kHz.toFixed(1)} kHz`;
}

/** As formatKHz, without the unit (for fields that show the unit next to them) */
export function kHzText(kHz: number) {
    return kHz.toFixed(1);
}

export function formatAmps(amps: number) {
    return `${amps.toFixed(1)} A`;
}

/** A frequency typed by the user ("61,3" works too) in kHz, rounded to the UD3's 0.1 kHz steps */
export function parseKHz(text: string): number | undefined {
    const value = Number(text.trim().replace(',', '.'));
    return text.trim() !== '' && Number.isFinite(value) ? Math.round(value * 10) / 10 : undefined;
}

export interface PeakInfo extends TunePeak {
    // At the very start or end of the sweep range: the resonance may be outside the range
    edge?: 'start' | 'end';
    recommended: boolean;
}

export interface SweepResult {
    peaks: PeakInfo[];
    recommended?: PeakInfo;
}

// A peak on the first or last two points has (almost) nothing measured on one side of it
const EDGE_POINTS = 2;

/**
 * The rule for the recommendation: one peak: that one; two peaks: the lower one (the lower pole); none or more than
 * two: nothing (probably a setup problem). A peak at the edge of the range is never recommended: the resonance may be
 * outside of what was measured. Only a complete sweep has a recommendation.
 */
export function analyseSweep(state: TuneState): SweepResult {
    const points = state.info?.points ?? 0;
    const peaks: PeakInfo[] = [...state.peaks].sort((a, b) => a.kHz - b.kHz).map((peak) => ({
        ...peak,
        edge: points <= 0 ? undefined : peak.index < EDGE_POINTS ? 'start' :
            peak.index >= points - EDGE_POINTS ? 'end' : undefined,
        recommended: false,
    }));
    if (state.phase !== 'done' || peaks.length === 0 || peaks.length > 2 || peaks[0].edge) {
        return {peaks};
    }
    peaks[0].recommended = true;
    return {peaks, recommended: peaks[0]};
}

export type MessageTone = 'info' | 'ok' | 'warn' | 'error';

export interface TuneMessage {
    tone: MessageTone;
    text: string;
    // Things to check, as a list
    causes?: string[];
}

const CAUSE_BUS = 'The bus is not armed, or its voltage is too low to drive a current that can be measured.';
const CAUSE_RANGE = 'The sweep range does not contain the coil\'s resonance (change the numbers at the two ends of ' +
    'the frequency axis).';
const CAUSE_FEEDBACK = 'The feedback current transformer is not connected, or its turns and burden resistor are set ' +
    'wrong (Settings tab).';
const CAUSE_PULSE = 'The pulse is too short for the current to build up (Pulse width below).';
const CAUSE_PRIMARY = 'The primary circuit is open: a loose lead, or the tank capacitor is not connected.';

const NO_SIGNAL_CAUSES = [CAUSE_BUS, CAUSE_FEEDBACK, CAUSE_PULSE, CAUSE_RANGE, CAUSE_PRIMARY];

/** Where a sweep that ended at its current limit got to: the last point is the one at the limit */
export function limitPoint(state: TuneState): TunePoint | undefined {
    return state.phase === 'failed' && !state.problem && state.reason === TuneReason.currentLimit ?
        lastPoint(state.points) : undefined;
}

/** A sweep the UD3 ended itself after it had started */
function endedEarly(reason: TuneReason, state: TuneState): TuneMessage | undefined {
    const rest = ' The curve is incomplete, so no start frequency is recommended.';
    switch (reason) {
        case TuneReason.currentLimit: {
            const last = lastPoint(state.points);
            return {
                text: 'The sweep was stopped' + (last ? ` at ${formatKHz(last.kHz)}` : '') + ': the coil current ' +
                    'reached the sweep\'s safety limit' + (last ? ` (${formatAmps(last.amps)})` : '') + '.' + rest +
                    ' Lower the bus voltage a bit, or shorten the pulse (Pulse width below), then sweep again.',
                tone: 'warn',
            };
        }
        case TuneReason.killOrFault:
            return {
                text: 'The UD3 ended the sweep early: the kill bit was set or a fault came up while it ran (for ' +
                    'example the E-stop, or a break in the connection).' + rest + ' Reset the kill bit, then start ' +
                    'the sweep again.',
                tone: 'error',
            };
        case TuneReason.externalInterrupter:
            return {
                text: 'The UD3 ended the sweep early: the external interrupter input was switched on while it ran.' +
                    rest,
                tone: 'error',
            };
        case TuneReason.qcw:
            return {
                text: 'The UD3 ended the sweep early: the coil was set to QCW while it ran.' + rest,
                tone: 'error',
            };
        case TuneReason.other:
            return {
                text: 'The UD3 ended the sweep early: it could not send the measured points (a problem with the ' +
                    'connection).' + rest + ' Check the connection, then start the sweep again.',
                tone: 'error',
            };
        default:
            return undefined;
    }
}

function refusal(reason: TuneReason): TuneMessage {
    switch (reason) {
        case TuneReason.killOrFault:
            return {
                text: 'The UD3 refused the sweep: the kill bit is set, a fault is latched, or the bus is still ' +
                    'charging (that takes about 2 s after arming and after changing the start frequency; then just ' +
                    'start the sweep again). Else reset the kill bit ("Reset kill bit" above, or "Reset kill" in the ' +
                    'top bar) and fix what caused the fault (the Signals tab shows the fault bits).',
                tone: 'error',
            };
        case TuneReason.externalInterrupter:
            return {
                text: 'The UD3 refused the sweep: it is set up for an external interrupter, which the sweep can\'t ' +
                    'work with. Set "External interrupter input" to Off in the Settings tab while tuning, then start ' +
                    'the sweep again.',
                tone: 'error',
            };
        case TuneReason.qcw:
            return {
                text: 'The UD3 refused the sweep: this coil is set up as a QCW coil, and the sweep only works for ' +
                    'coils with a normal (pulsed) power stage.',
                tone: 'error',
            };
        case TuneReason.invalidRange:
            return {
                text: 'The UD3 refused the sweep: its sweep settings are not valid. The start of the range has to be ' +
                    'below its end (the numbers at the two ends of the frequency axis), and Samples and Pulse width ' +
                    'at least 1.',
                tone: 'error',
            };
        case TuneReason.noCurrent:
            return {
                causes: NO_SIGNAL_CAUSES,
                text: 'No current was measured at any frequency, so there is nothing to recommend. This is usually ' +
                    'a setup problem. Things to check:',
                tone: 'warn',
            };
        default:
            return {
                text: 'The UD3 refused the sweep. Most likely another sweep is still running on it (for example ' +
                    'one typed in the console with "tune"): wait until that has ended. The Console tab shows the ' +
                    'UD3\'s own message.',
                tone: 'error',
            };
    }
}

function problemMessage(problem: TuneProblem): TuneMessage {
    switch (problem) {
        case 'noAnswer':
            return {
                text: 'The UD3 did not answer the sweep command. Look at the Console tab: if a program is running ' +
                    'there (for example "top" or the wizard), end it, then start the sweep again.',
                tone: 'error',
            };
        case 'timeout':
            return {
                text: 'The sweep stopped sending points and never finished, so Teslaterm gave it up and sent a ' +
                    'stop. The curve is incomplete. Check the connection and the Console tab, then start the sweep ' +
                    'again.',
                tone: 'error',
            };
        case 'connection':
            return {
                text: 'The connection to the coil was lost during the sweep. The curve is incomplete. Once the coil ' +
                    'is connected again, start the sweep again.',
                tone: 'error',
            };
    }
}

function edgeAdvice(peak: PeakInfo) {
    return peak.edge === 'start' ?
        `The peak at ${formatKHz(peak.kHz)} is at the very start of the sweep range: the resonance may be below the ` +
            'range. Lower the start of the range (the number at the left end of the frequency axis) and sweep again.' :
        `The peak at ${formatKHz(peak.kHz)} is at the very end of the sweep range: the resonance may be above the ` +
            'range. Raise the end of the range (the number at the right end of the frequency axis) and sweep again.';
}

function lastPoint(points: TunePoint[]): TunePoint | undefined {
    for (let i = points.length - 1; i >= 0; i--) {
        if (points[i]) {
            return points[i];
        }
    }
    return undefined;
}

/** The result line: what the sweep found, in plain words */
export function sweepMessage(state: TuneState, result: SweepResult): TuneMessage {
    const info = state.info;
    switch (state.phase) {
        case 'idle':
            return {
                text: 'Start a sweep to measure the coil\'s resonance: the UD3 sends one short pulse at each ' +
                    'frequency and measures the primary current. The peaks of the curve are the resonances.',
                tone: 'info',
            };
        case 'starting':
            return {text: 'Starting the sweep…', tone: 'info'};
        case 'sweeping': {
            const measured = state.points.filter((p) => p).length;
            return {
                text: state.stopping ? 'Stopping the sweep…' :
                    `Sweeping from ${formatKHz(info.startKHz)} to ${formatKHz(info.endKHz)}: point ${measured} of ` +
                    `${info.points}.`,
                tone: 'info',
            };
        }
        case 'stopped': {
            const last = lastPoint(state.points);
            return {
                text: (last ? `Sweep stopped at ${formatKHz(last.kHz)}.` : 'Sweep stopped.') + ' The curve is ' +
                    'incomplete, so no start frequency is recommended. Start the sweep again for a result.',
                tone: 'warn',
            };
        }
        case 'failed':
            return state.problem ? problemMessage(state.problem) :
                (state.info ? endedEarly(state.reason ?? TuneReason.other, state) : undefined) ??
                refusal(state.reason ?? TuneReason.other);
        case 'done':
            break;
    }
    const peaks = result.peaks;
    const edgePeaks = peaks.filter((p) => p.edge);
    if (peaks.length === 0) {
        return {
            causes: NO_SIGNAL_CAUSES,
            text: 'No clear peak in this sweep, so there is nothing to recommend. This may be a setup problem. ' +
                'Things to check:',
            tone: 'warn',
        };
    }
    if (peaks.length > 2) {
        return {
            causes: [
                'The measured current is very small, so noise looks like peaks: check that the bus is armed and ' +
                    'its voltage is high enough, and try a longer pulse (Pulse width below) or more Samples.',
                CAUSE_FEEDBACK,
                'Something else resonates along with the coil (long leads, another coil close by).',
            ],
            text: `Found ${peaks.length} peaks (${peaks.map((p) => formatKHz(p.kHz)).join(', ')}). A coil normally ` +
                'shows one or two, so Teslaterm recommends none of them. This may be a setup problem. Things to check:',
            tone: 'warn',
        };
    }
    if (!result.recommended) {
        // One or two peaks, the lower one at the edge
        return {
            text: `Found ${peaks.length === 1 ? '1 peak' : '2 peaks'}, but no start frequency is recommended. ` +
                edgeAdvice(peaks[0]),
            tone: 'warn',
        };
    }
    const recommended = formatKHz(result.recommended.kHz);
    if (peaks.length === 1) {
        return {text: `Found 1 peak. Recommended start frequency: ${recommended}.`, tone: 'ok'};
    }
    return {
        text: `Found 2 peaks. Recommended start frequency: ${recommended} (the lower one).` +
            (edgePeaks.length > 0 ? ' ' + edgeAdvice(edgePeaks[0]) : ''),
        tone: 'ok',
    };
}

/**
 * Scale step per division: the smallest round one that is at least `value`. Finer than a scope's 1-2-5 steps, so the
 * curve fills a low picture (two divisions high) as well.
 */
export function niceStep(value: number) {
    if (!(value > 0)) {
        return 1;
    }
    const exponent = Math.floor(Math.log10(value));
    const base = Math.pow(10, exponent);
    for (const factor of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
        if (factor * base >= value * (1 - 1e-9)) {
            return factor * base;
        }
    }
    return 10 * base;
}

/** Sweep duration in plain words: "about 6 s", "about 2 min 10 s" */
export function formatDuration(ms: number) {
    const seconds = Math.max(1, Math.round(ms / 1000));
    if (seconds < 60) {
        return `about ${seconds} s`;
    }
    const rest = seconds % 60;
    return `about ${Math.floor(seconds / 60)} min${rest > 0 ? ` ${rest} s` : ''}`;
}
