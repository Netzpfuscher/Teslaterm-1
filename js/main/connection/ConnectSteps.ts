import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_RENDERER, ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {ipcs, processIPC} from "../ipc/IPCProvider";

/*
 * What a connecting coil is waiting for, so a connect that hangs shows where: the coil's status hover shows the current
 * step, and a step that takes longer than STUCK_MS puts a warning with hints into the alarm list.
 */

export type ConnectStep = 'open' | 'ud3wait' | 'handshake' | 'terminal' | 'info' | 'settings' | 'disarm' |
    'telemetry' | 'manualTerminal';

const STEP_TEXTS: {[step in ConnectStep]: [text: string, whenStuck: string]} = {
    disarm: ['Disarming and resetting the kill bit', 'The UD3 doesn\'t take commands. Check the connection.'],
    handshake: ['Waiting for the UD3 to answer (handshake)',
        'Older firmware doesn\'t answer the handshake; Teslaterm then goes on without it after a few tries.'],
    info: ['Asking the UD3 for its firmware info', 'The UD3 doesn\'t answer. Check the connection and that the UD3 ' +
        'runs its firmware (not the bootloader).'],
    manualTerminal: ['Opening the terminal', 'The UD3 doesn\'t open the terminal. Try disconnecting and connecting.'],
    open: ['Opening the connection', 'The port or network address doesn\'t open. Check that it is right and not used ' +
        'by another program (e.g. another Teslaterm).'],
    settings: ['Sending the settings (ontime, BPS, burst, QCW, synth)', 'The UD3 doesn\'t confirm the settings. Check ' +
        'the connection; on a network connection the UD3 may be unreachable.'],
    telemetry: ['Starting the telemetry', 'The UD3 doesn\'t start sending telemetry. Check the connection.'],
    ud3wait: ['Waiting for the UD3: its Fibernet says it runs only its bootloader, not its firmware',
        'A firmware recovery writes the firmware again ("Update firmware…" on the connect screen, with "Already in ' +
        'the bootloader" switched on for this coil). The coil\'s Fibernet tab works meanwhile.'],
    terminal: ['Opening the terminal channel', 'The UD3 doesn\'t answer on the MIN connection. Check the connection ' +
        'and the baud rate / network address.'],
};

const STUCK_MS = 8000;

interface CurrentStep {
    step: ConnectStep;
    since: number;
    warned: boolean;
}

const current = new Map<CoilID, CurrentStep>();
// Said in addition when a step of this coil is stuck (e.g. no network card is in the coil's network)
const hints = new Map<CoilID, string>();

/** An extra hint for this coil if connecting gets stuck; undefined removes it */
export function setConnectHint(coil: CoilID, hint: string | undefined) {
    if (hint) {
        hints.set(coil, hint);
    } else {
        hints.delete(coil);
    }
}

function send(coil: CoilID, text: string | undefined) {
    processIPC.send(IPC_CONSTANTS_TO_RENDERER.connectStep, {coil, text});
}

/** A connecting coil goes on with this step */
export function connectStep(coil: CoilID, step: ConnectStep) {
    current.set(coil, {since: Date.now(), step, warned: false});
    send(coil, STEP_TEXTS[step][0]);
}

/** Connected, failed or given up: no step any more */
export function connectDone(coil: CoilID) {
    hints.delete(coil);
    if (current.delete(coil)) {
        send(coil, undefined);
    }
}

/** Called regularly while connecting: warns once per step that takes too long */
export function checkConnectStep(coil: CoilID) {
    const step = current.get(coil);
    if (!step || step.warned || Date.now() - step.since < STUCK_MS) {
        return;
    }
    step.warned = true;
    const [text, whenStuck] = STEP_TEXTS[step.step];
    const hint = hints.get(coil);
    ipcs.coilMisc(coil).openToast(
        'Connecting',
        `Still waiting after ${STUCK_MS / 1000} s: ${text}. ${hint ? hint + ' ' : ''}${whenStuck}`,
        ToastSeverity.warning,
    );
}
