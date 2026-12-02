import {askUser} from "../ipc/AppQuestion";
import {isShowMode} from "../ShowMode";
import {dismissUnsavedMidiSettings, getUnsavedMidiSettings, PendingMidiSettings, writeMidiSettings} from "./midi_file";

/*
 * Changed song settings (volumes, mutes, coil assignments, sound presets, pan, cue and stop point) are only written
 * into the MIDI file after asking: when another song is loaded, when something else in Teslaterm opens (VMS editor,
 * connect screen), and when Teslaterm is closed. Teslaterm itself remembers them either way (tt-ui-config.json); the
 * file's own settings win when it is loaded again. "Always save this session" saves without asking until Teslaterm
 * is closed.
 */

let asking = false;
let alwaysSave = false;

async function ask(pending: PendingMidiSettings, allowCancel: boolean): Promise<'save' | 'discard' | 'cancel'> {
    if (alwaysSave) {
        return 'save';
    }
    const buttons = allowCancel ? ['Save', 'Don\'t save', 'Cancel'] : ['Save', 'Don\'t save'];
    asking = true;
    try {
        const {response, checked} = await askUser({
            buttons,
            cancelId: allowCancel ? 2 : 1,
            checkboxLabel: 'Always save this session (don\'t ask again until Teslaterm is closed)',
            defaultId: 0,
            detail: 'Volumes, mutes, coil assignments, sound presets, pan, cue and stop point of this song. Without ' +
                'saving, the file keeps its previous settings.',
            message: `Save the changed settings of "${pending.name}" into the MIDI file?`,
            title: 'Save song settings?',
        });
        if (checked && response === 0) {
            alwaysSave = true;
        }
        return response === 0 ? 'save' : response === 1 ? 'discard' : 'cancel';
    } finally {
        asking = false;
    }
}

async function handle(pending: PendingMidiSettings, answer: 'save' | 'discard' | 'cancel') {
    if (answer === 'save') {
        await writeMidiSettings(pending);
    } else if (answer === 'discard') {
        dismissUnsavedMidiSettings(pending);
    }
}

/**
 * Another song is about to be loaded, or something else in Teslaterm opens: asks about the current song's unsaved
 * settings. Doesn't wait for the answer (the new song loads and plays meanwhile, e.g. when the playlist advances by
 * itself); the answer applies to the old song.
 */
export function askAboutUnsavedSongSettings() {
    // No questions popping up during a show (Teslaterm keeps the settings either way)
    if (isShowMode()) {
        return;
    }
    const pending = getUnsavedMidiSettings();
    if (!pending || asking) {
        return;
    }
    ask(pending, false)
        .then((answer) => handle(pending, answer))
        .catch((e) => console.error('Saving the song settings', e));
}

/** Closing Teslaterm: true if it may close (saved, not saved, or nothing to save), false for Cancel */
export async function confirmQuitWithSongSettings(): Promise<boolean> {
    const pending = getUnsavedMidiSettings();
    if (!pending) {
        return true;
    }
    const answer = await ask(pending, true);
    if (answer === 'cancel') {
        return false;
    }
    await handle(pending, answer).catch((e) => console.error('Saving the song settings', e));
    return true;
}
