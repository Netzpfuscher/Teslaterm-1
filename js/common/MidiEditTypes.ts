/** Edits of the loaded MIDI file from the track tools (main/midi/MidiEdits.ts); channels are MIDI channels 0..15 */
export type MidiEditRequest =
    {kind: 'transpose', channel: number, semitones: number} |
    {kind: 'simplifyChords', channel: number, keep: 'highest' | 'lowest'} |
    {kind: 'limitVoices', channel: number, voices: number} |
    // A song setting (saved with the song), not an edit of the notes
    {kind: 'sustainOff', channel: number, off: boolean} |
    // The track's preset dropdown / X-Touch encoder: changes the program in effect at the play position (the file's
    // program change there, also while playing, else the track's program at the start)
    {kind: 'trackProgram', channel: number, program: number} |
    // Adds a program change at a position, or changes the one there
    {kind: 'programAt', channel: number, ms: number, program: number} |
    // Changes the file's glide time change (CC 5) at a position (the one the glide fader shows), or adds one there
    {kind: 'glideAt', channel: number, ms: number, value: number} |
    // Removes the program change at a position (from the list in the state), or all after the start
    {kind: 'removeProgram', channel: number, ms?: number} |
    // Several tracks of the file share this channel: all but the first move to free channels
    {kind: 'splitChannel', channel: number} |
    // Removes a channel with all its events (a track of the file that only held it goes too)
    {kind: 'deleteTrack', channel: number} |
    // Removes the program changes after the start in all channels
    {kind: 'removeAllPrograms'} |
    // Sets every track's preset to the first one (channel 10 to a drum preset if there is one); a song setting
    {kind: 'resetPresets'} |
    // Replaces the track's pan changes from fromMs to toMs by these (drawn on the lane); the file's pan continues after
    {kind: 'panRange', channel: number, fromMs: number, toMs: number, points: Array<{ms: number, pan: number}>} |
    // "Record pan": while the song plays, the track's pan movements are recorded into the file (main/midi/PanRecorder.ts)
    {kind: 'panRecord', channel: number, on: boolean} |
    {kind: 'undo'} |
    {kind: 'redo'} |
    {kind: 'save'} |
    {kind: 'saveAs'};

export interface MidiEditState {
    // A MIDI file is loaded
    available: boolean;
    canUndo: boolean;
    canRedo: boolean;
    // Tracks armed for "Record pan"
    panRecord: number[];
    // Settings or notes changed and not saved into the file
    unsaved: boolean;
    // Channels whose sustain pedal is ignored
    sustainOff: number[];
}
