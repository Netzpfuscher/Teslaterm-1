import type {CoilID} from "./constants";

/*
 * PC preview of coils and tracks: every coil can get a simulated twin (the UD3 firmware's synth code, ud3synth/) that
 * runs in the renderer and is fed exactly what Teslaterm sends to the coil.
 */

/** What the main process routes to the PC, for the UI */
export interface PreviewSyncState {
    // Coils in preview mode: they play on the PC and the real coil doesn't fire
    coils: CoilID[];
    // MIDI channels (tracks) being listened to on the PC
    listen: number[];
    // Preview coils whose twin runs TR right now
    trCoils: CoilID[];
    // Coils simulated from cached settings (docs 01), and when the settings of each coil were cached (ISO time)
    simulated: CoilID[];
    cached: {[coil: number]: string};
    // Name of the VMS map the twins use (the one last sent from this PC), undefined = none known
    vmsName?: string;
}

/** Messages for the simulated twin of one coil */
export type TwinMessage =
    {type: 'create', coil: CoilID} |
    {type: 'destroy', coil: CoilID} |
    // Raw MIDI bytes, as in a MIN_ID_MIDI frame
    // `at`: when it plays (Date.now() time); the PC plays it a fixed time later, so all messages keep their spacing
    {type: 'midi', coil: CoilID, bytes: number[], at?: number} |
    // One terminal command line ("set pw 120", "tr start", "kill set", ...)
    {type: 'command', coil: CoilID, line: string} |
    // MIN_ID_SYNTH payload (Teslaterm's SynthType values)
    {type: 'synth', coil: CoilID, command: number} |
    // MIN_ID_VMS frame payloads of a whole map
    {type: 'vms', coil: CoilID, frames: number[][]} |
    // One SID frame: the 25 SID register bytes and when it plays (wall clock in µs, Date.now() * 1000)
    {type: 'sid', coil: CoilID, registers: number[], time: number} |
    // A MIN_ID_SID payload without frames (SID commands: channel volumes, noise volume, hypervoice)
    {type: 'sidPayload', coil: CoilID, bytes: number[]} |
    // Where the coil stands in the PC's stereo output: its stereo position, 0 (left) .. 127 (right)
    {type: 'stereo', coil: CoilID, position: number};
