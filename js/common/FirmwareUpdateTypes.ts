import {ConnectionTarget} from "./ConnectionConfig";
import {UD3ConnectionType} from "./constants";

/*
 * Firmware update window (render/connect/FirmwareUpdate.tsx, main/connection/firmware/FirmwareUpdater.ts).
 * Every coil of an update is secured first (kill bit, bus off) and its bus has to be discharged before any coil is
 * flashed. If one coil can't be secured, nothing is flashed.
 */

export type FirmwareKind = 'ud3' | 'fibernet';

/** A firmware file chosen in the window. The main process keeps the bytes */
export interface FirmwareFileInfo {
    kind: FirmwareKind;
    name: string;
    path: string;
    sizeBytes: number;
    // e.g. "Chip-ID 2E161069 · 1024 rows"
    detail: string;
    // Downloaded from a UD3 release on GitHub (main/updates/UpdateCheck.ts): which release, and for which board. A
    // UD3 that reports another board is refused before anything is written
    release?: FirmwareFileRelease;
}

export interface FirmwareFileRelease {
    version: string;
    // TQFP or QFN
    target: string;
}

export interface FirmwareTargetRequest {
    target: ConnectionTarget;
    // Shown in the window and the log (favourite name or address)
    name: string;
    // Serial only: the UD3 is already in its bootloader (a failed update), the app steps are skipped
    alreadyInBootloader: boolean;
}

export interface FirmwareUpdateRequest {
    targets: FirmwareTargetRequest[];
    // Which of the chosen files to install (only where the connection type supports it)
    ud3: boolean;
    fibernet: boolean;
}

export type FirmwareMethod = 'serial' | 'fibernet';

export type FirmwareCoilPhase =
    // Not started yet
    | 'waiting'
    | 'connecting'
    // Kill bit and bus off are sent, waiting for the bus to discharge
    | 'discharging'
    // The bus voltage can't be read (or doesn't drop): the user has to confirm the bus is discharged
    | 'confirm'
    // Secured, waiting for its turn
    | 'ready'
    | 'flashing'
    // Reconnecting after the update to see that the new firmware runs
    | 'verifying'
    | 'done'
    // Nothing to install with this connection type, or the update stopped before this coil
    | 'skipped'
    | 'failed';

export interface FirmwareCoilState {
    name: string;
    // e.g. "COM5 · USB / Serial"
    description: string;
    connectionType: UD3ConnectionType;
    method: FirmwareMethod;
    phase: FirmwareCoilPhase;
    // What happens right now, in words
    step: string;
    // Which firmware is being updated right now, and its place in this coil's updates (e.g. 1 of 2 when both the
    // UD3 and its Fibernet get new firmware)
    part?: { what: 'UD3 firmware' | 'Fibernet firmware', index: number, total: number };
    // What this coil got, once it is done (e.g. "UD3 firmware and Fibernet firmware")
    updated?: string;
    // 0..1 while flashing, undefined if there is no measurable progress
    progress?: number;
    busVolts?: number;
    busActive?: boolean;
    killSet?: boolean;
    // Why the user has to confirm the bus state ('noTelemetry': no voltage reading at all)
    confirmReason?: 'noTelemetry' | 'stillCharged';
    error?: string;
    // The UD3's name, once known
    udName?: string;
}

export type FirmwareSessionPhase =
    // Choosing files and coils
    | 'setup'
    // Connecting, kill bit, bus off, discharge
    | 'securing'
    | 'updating'
    | 'finished'
    // A coil could not be secured or the user cancelled: nothing was flashed
    | 'aborted';

export interface FirmwareLogLine {
    time: number;
    // Index into the coils, undefined for the whole update
    coil?: number;
    level: 'info' | 'ok' | 'warn' | 'error';
    text: string;
}

export interface FirmwareUpdateState {
    phase: FirmwareSessionPhase;
    coils: FirmwareCoilState[];
    log: FirmwareLogLine[];
    files: {ud3?: FirmwareFileInfo, fibernet?: FirmwareFileInfo};
    // Why the file could not be used (wrong format etc.)
    fileErrors: {ud3?: string, fibernet?: string};
    // The bus counts as discharged below this
    dischargedVolts: number;
}
