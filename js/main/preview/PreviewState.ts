import {CoilID} from "../../common/constants";

/**
 * Hooks the connection and media code calls for the PC preview. PreviewRouter implements them; this module imports
 * nothing from the rest of main, so the low-level code can use it without import cycles.
 */
export interface PreviewHooks {
    /** A MIDI message for a coil. Returns false if the real coil must not get it. */
    routeMidi(coil: CoilID, data: ArrayLike<number>): boolean;

    /** Terminal command text for a coil. Returns the part the real coil gets ('' = nothing). */
    routeCommand(coil: CoilID, command: string): string;

    isInPreview(coil: CoilID): boolean;

    // Simulated coils can't be armed
    isSimulated(coil: CoilID): boolean;

    /** Volumes or track routing changed in the mixer */
    volumesChanged(): void;

    /** A new song was loaded */
    songChanged(): void;

    /** A SID frame for a coil (registers, PC time in µs). Returns false if the real coil must not get it. */
    routeSidFrame(coil: CoilID, registers: ArrayLike<number>, time: number): boolean;

    /** A SID command payload for a coil (the real coil always gets it too) */
    routeSidPayload(coil: CoilID, payload: ArrayLike<number>): void;

    /** Simulated coils that are offline: they have no connection that would pass SID frames on */
    offlineSimulatedCoils(): CoilID[];
}

export function getOfflineSimulatedCoils(): CoilID[] {
    return hooks ? hooks.offlineSimulatedCoils() : [];
}

export function routeSidFrameForPreview(coil: CoilID, registers: ArrayLike<number>, time: number): boolean {
    return hooks ? hooks.routeSidFrame(coil, registers, time) : true;
}

export function routeSidPayloadForPreview(coil: CoilID, payload: ArrayLike<number>) {
    hooks?.routeSidPayload(coil, payload);
}

let hooks: PreviewHooks | undefined;

export function setPreviewHooks(newHooks: PreviewHooks) {
    hooks = newHooks;
}

export function routeMidiForPreview(coil: CoilID, data: ArrayLike<number>): boolean {
    return hooks ? hooks.routeMidi(coil, data) : true;
}

export function routeCommandForPreview(coil: CoilID, command: string): string {
    return hooks ? hooks.routeCommand(coil, command) : command;
}

/** True while the coil plays on the PC: it must not get notes, TR or SID data */
export function isCoilInPreview(coil: CoilID): boolean {
    return hooks ? hooks.isInPreview(coil) : false;
}

export function isCoilSimulated(coil: CoilID): boolean {
    return hooks ? hooks.isSimulated(coil) : false;
}

export function notifyPreviewVolumesChanged() {
    hooks?.volumesChanged();
}

export function notifyPreviewSongChanged() {
    hooks?.songChanged();
}
