/*
 * The UD3's tuning sweep as data (UD3 feature "tune_data"): the firmware sends one short pulse per frequency, measures
 * the primary current and reports the points and the peaks it found (frames TT_TUNE_START / TT_TUNE_POINT /
 * TT_TUNE_END). Teslaterm only shows them: peaks are never searched here.
 */

/** Status byte of TT_TUNE_END */
export enum TuneEndStatus {
    complete = 0,
    stopped = 1,
    failed = 2,
}

/** Reason byte of TT_TUNE_END (why a sweep was refused or failed) */
export enum TuneReason {
    none = 0,
    killOrFault = 1,
    externalInterrupter = 2,
    qcw = 3,
    invalidRange = 4,
    noCurrent = 5,
    other = 6,
    // A pulse reached the sweep's own current limit (sweep version 2): ended at that point, no peaks
    currentLimit = 7,
}

/** Why Teslaterm itself gave a sweep up */
export type TuneProblem =
    // "tune sweep" was sent, the UD3 never answered
    'noAnswer' |
    // The points stopped coming and the sweep never ended
    'timeout' |
    // The connection to the UD3 was lost during the sweep
    'connection';

export type TunePhase =
    'idle' |
    // "tune sweep" sent, waiting for the UD3
    'starting' |
    'sweeping' |
    // Complete: the peaks are those of the whole sweep
    'done' |
    // Stopped by the user: the curve ends where it was stopped
    'stopped' |
    // Refused by the UD3 or failed (reason, problem)
    'failed';

/** What the UD3 sweeps with (TT_TUNE_START) */
export interface TuneSweepInfo {
    points: number;
    // Range in kHz
    startKHz: number;
    endKHz: number;
    // Pulse width in µs (after the UD3's max ontime limit)
    pulseWidthUs: number;
    // Wait after each pulse in ms
    delayMs: number;
    // Pulses averaged per point
    samples: number;
    // Bus voltage in V when the sweep started
    busVoltage: number;
}

export interface TunePoint {
    index: number;
    kHz: number;
    amps: number;
}

/** A peak the UD3 found */
export interface TunePeak {
    kHz: number;
    amps: number;
    // Index of the point it is at
    index: number;
}

export interface TuneState {
    // The UD3's firmware has the sweep as data
    supported: boolean;
    phase: TunePhase;
    info?: TuneSweepInfo;
    // By point index; points not measured (yet) are missing
    points: TunePoint[];
    peaks: TunePeak[];
    // TuneReason of a refused or failed sweep
    reason?: TuneReason;
    problem?: TuneProblem;
    // Stop was asked for and the UD3 has not confirmed it yet
    stopping?: boolean;
}

export const NO_TUNE_STATE: TuneState = {peaks: [], phase: 'idle', points: [], supported: false};

export function isSweepRunning(state: TuneState) {
    return state.phase === 'starting' || state.phase === 'sweeping';
}

/** The most points a sweep has */
export const MAX_TUNE_POINTS = 128;

/** Points of a sweep over this range, as the UD3 chooses them: one per 0.1 kHz step, at most MAX_TUNE_POINTS */
export function tunePointCount(startKHz: number, endKHz: number) {
    return Math.max(1, Math.min(MAX_TUNE_POINTS, Math.round((endKHz - startKHz) * 10) + 1));
}

/** How long a sweep takes in ms: every point is `samples` pulses, each followed by the delay */
export function sweepDurationMs(points: number, samples: number, delayMs: number) {
    return points * samples * delayMs;
}
