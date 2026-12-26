import {CoilID, FEATURE_TUNE_DATA, TelemetryEvent} from "../../common/constants";
import {getToMainIPCPerCoil} from "../../common/IPCConstantsToMain";
import {ConnectionStatus, getToRenderIPCPerCoil} from "../../common/IPCConstantsToRenderer";
import {TuneEndFrame, TunePointFrame, TuneStartFrame} from "../../common/TelemetryTypes";
import {
    isSweepRunning, NO_TUNE_STATE, sweepDurationMs, TuneEndStatus, TuneProblem, TuneReason, TuneState,
} from "../../common/TuneTypes";
import {processIPC} from "../ipc/IPCProvider";
import {TemporaryIPC} from "../ipc/TemporaryIPC";
import {getConnectionState, getOptionalUD3Connection} from "./connection";
import {fakeSweepRequested, playFakeSweep, TUNE_FAKE} from "./TuneFake";
import {TerminalHandle} from "./types/UD3Connection";

/*
 * The tuning sweep of one coil (UD3 feature "tune_data"; the Tune tab of the coil shows it).
 *
 * Which terminal: every terminal of the UD3 has its own task, and a command runs in the task of the terminal it was
 * typed on. A sweep takes seconds to minutes, so on the automatic terminal it would hold back everything Teslaterm
 * sends there meanwhile: the E-stop's "kill set", "bus off", the faders. The sweep therefore runs on the manual
 * terminal (the console): the automatic terminal stays free, telemetry goes on, and Stop is "tune stop" on the
 * automatic terminal (plus Ctrl+C on the sweeping one, which also works for a connection with one terminal only).
 * The frames of the sweep come back on the terminal that started it; both terminals are read by the same frame parser,
 * so a sweep typed by hand in the console ("tune sweep") shows in the Tune tab as well.
 */

// "tune sweep" sent: the UD3 answers at once (TUNE_START, or TUNE_END alone if it refuses)
const ANSWER_TIMEOUT_MS = 3000;
// Stop sent: the sweep stops within one point
const STOP_TIMEOUT_MS = 3000;
// The UI gets the points at most this often
const SEND_INTERVAL_MS = 40;
const WATCH_INTERVAL_MS = 250;
// Ctrl+C: empties a line typed in the console before the command (and stops a running sweep)
const CTRL_C = '\x03';

class TuneSweep {
    private state: TuneState = NO_TUNE_STATE;
    // Of the sweep running now
    private startedAt = 0;
    private lastFrameAt = 0;
    private stopSentAt: number | undefined;
    private watchTimer: NodeJS.Timeout | undefined;
    private sendTimer: NodeJS.Timeout | undefined;

    constructor(private readonly coil: CoilID) {
    }

    /** The Tune tab asks (when it appears, after a connect): the support is read from the connection again */
    public sendState() {
        this.set({...this.state, supported: this.isSupported()}, true);
    }

    public isRunning() {
        return isSweepRunning(this.state);
    }

    public async start() {
        if (isSweepRunning(this.state)) {
            return;
        }
        const connection = getOptionalUD3Connection(this.coil);
        if (!this.isConnected() || !connection) {
            this.fail('connection');
            return;
        }
        if (!this.isSupported()) {
            this.sendState();
            return;
        }
        this.begin();
        this.set({peaks: [], phase: 'starting', points: [], supported: true}, true);
        if (TUNE_FAKE) {
            playFakeSweep(this.coil);
            return;
        }
        try {
            await connection.sendTelnet(Buffer.from(CTRL_C + 'tune sweep\r'), TerminalHandle.manual);
        } catch (e) {
            console.error('Starting the tuning sweep', e);
            this.fail('connection');
        }
    }

    public async stop() {
        if (!isSweepRunning(this.state) || this.state.stopping) {
            return;
        }
        this.stopSentAt = Date.now();
        this.set({...this.state, stopping: true}, true);
        await this.sendStop();
    }

    public onFrame(frame: TuneStartFrame | TunePointFrame | TuneEndFrame) {
        this.lastFrameAt = Date.now();
        switch (frame.type) {
            case TelemetryEvent.TUNE_START:
                // Also a sweep nobody asked for here (typed in the console)
                if (!isSweepRunning(this.state)) {
                    this.begin();
                }
                this.set({
                    info: frame.info, peaks: [], phase: 'sweeping', points: [], stopping: this.state.stopping,
                    supported: true,
                }, true);
                break;
            case TelemetryEvent.TUNE_POINT: {
                if (this.state.phase !== 'sweeping') {
                    // A point without a start: not a sweep this Teslaterm knows the range of
                    return;
                }
                const points = [...this.state.points];
                points[frame.point.index] = frame.point;
                this.set({...this.state, points});
                break;
            }
            case TelemetryEvent.TUNE_END: {
                this.end();
                const base = {...this.state, peaks: frame.peaks, stopping: false, supported: true};
                if (frame.status === TuneEndStatus.complete) {
                    this.set({...base, phase: 'done', problem: undefined, reason: undefined}, true);
                } else if (frame.status === TuneEndStatus.stopped) {
                    this.set({...base, phase: 'stopped', problem: undefined, reason: undefined}, true);
                } else {
                    // Refused (no TUNE_START came: nothing was measured) or failed on the way
                    this.set({
                        ...base,
                        phase: 'failed',
                        problem: undefined,
                        // A reason of newer firmware that this Teslaterm has no text for counts as "other"
                        reason: frame.reason in TuneReason ? frame.reason : TuneReason.other,
                    }, true);
                }
                break;
            }
        }
    }

    private isConnected() {
        return getConnectionState(this.coil)?.getConnectionStatus() === ConnectionStatus.CONNECTED;
    }

    private isSupported() {
        if (TUNE_FAKE) {
            return true;
        }
        return this.isConnected() &&
            getOptionalUD3Connection(this.coil)?.getFeatureValue(FEATURE_TUNE_DATA) === '1';
    }

    private begin() {
        this.startedAt = Date.now();
        this.lastFrameAt = this.startedAt;
        this.stopSentAt = undefined;
        clearInterval(this.watchTimer);
        this.watchTimer = setInterval(() => this.watch(), WATCH_INTERVAL_MS);
    }

    private end() {
        clearInterval(this.watchTimer);
        this.watchTimer = undefined;
    }

    private fail(problem: TuneProblem) {
        this.end();
        this.set({...this.state, phase: 'failed', problem, reason: undefined, stopping: false}, true);
    }

    private async sendStop() {
        if (TUNE_FAKE) {
            fakeSweepRequested(this.coil, 'stop');
            return;
        }
        const connection = getOptionalUD3Connection(this.coil);
        try {
            await connection?.sendTelnet(Buffer.from('tune stop\r'), TerminalHandle.automatic);
            await connection?.sendTelnet(Buffer.from(CTRL_C), TerminalHandle.manual);
        } catch (e) {
            console.error('Stopping the tuning sweep', e);
        }
    }

    /** While a sweep runs: a lost connection, a UD3 that doesn't answer, a sweep that never ends */
    private watch() {
        if (!isSweepRunning(this.state)) {
            this.end();
            return;
        }
        const now = Date.now();
        if (!TUNE_FAKE && !this.isConnected()) {
            this.fail('connection');
        } else if (this.stopSentAt !== undefined && now - this.stopSentAt > STOP_TIMEOUT_MS) {
            // The stop was sent and never confirmed: what was measured stays, as a stopped sweep
            this.end();
            this.set({...this.state, phase: 'stopped', stopping: false}, true);
        } else if (this.state.phase === 'starting') {
            if (now - this.startedAt > ANSWER_TIMEOUT_MS) {
                this.fail('noAnswer');
            }
        } else if (this.state.info) {
            const {points, samples, delayMs} = this.state.info;
            const perPoint = samples * delayMs;
            const expected = sweepDurationMs(points, samples, delayMs);
            // Generous: the UD3's delays are not exact and the link adds its own
            const silent = now - this.lastFrameAt > Math.max(3000, 5 * perPoint);
            const overdue = now - this.startedAt > 2 * expected + 10000;
            if (silent || overdue) {
                // In case it still runs
                this.sendStop().catch(() => {});
                this.fail('timeout');
            }
        }
    }

    private set(state: TuneState, now = false) {
        this.state = state;
        if (now) {
            clearTimeout(this.sendTimer);
            this.sendTimer = undefined;
            this.send();
        } else if (!this.sendTimer) {
            this.sendTimer = setTimeout(() => {
                this.sendTimer = undefined;
                this.send();
            }, SEND_INTERVAL_MS);
        }
    }

    private send() {
        processIPC.send(getToRenderIPCPerCoil(this.coil).tune, this.state);
    }
}

const sweeps = new Map<CoilID, TuneSweep>();

export function tuneSweep(coil: CoilID) {
    if (!sweeps.has(coil)) {
        sweeps.set(coil, new TuneSweep(coil));
    }
    return sweeps.get(coil);
}

export function registerTuneIPC(ipc: TemporaryIPC, coil: CoilID) {
    const channels = getToMainIPCPerCoil(coil).tune;
    ipc.on(channels.requestState, () => tuneSweep(coil).sendState());
    ipc.onAsync(channels.start, () => tuneSweep(coil).start());
    ipc.onAsync(channels.stop, () => tuneSweep(coil).stop());
    if (TUNE_FAKE) {
        ipc.on(channels.fake, (scenario) => fakeSweepRequested(coil, scenario));
    }
}
