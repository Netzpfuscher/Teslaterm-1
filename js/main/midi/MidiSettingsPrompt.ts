import {BrowserWindow, dialog} from "electron";
import {mainWindow} from "../main_electron";
import {dismissUnsavedMidiSettings, getUnsavedMidiSettings, PendingMidiSettings, writeMidiSettings} from "./midi_file";

/*
 * Changed song settings (volumes, mutes, coil assignments, sound presets, pan, cue and stop point) are only written
 * into the MIDI file after asking: when another song is loaded, when Teslaterm loses focus, and when it is closed.
 * Teslaterm itself remembers them either way (tt-ui-config.json); the file's own settings win when it is loaded again.
 */

let asking = false;

async function ask(pending: PendingMidiSettings, allowCancel: boolean): Promise<'save' | 'discard' | 'cancel'> {
    const buttons = allowCancel ? ['Save', 'Don\'t save', 'Cancel'] : ['Save', 'Don\'t save'];
    const options = {
        buttons,
        cancelId: allowCancel ? 2 : 1,
        defaultId: 0,
        detail: 'Volumes, mutes, coil assignments, sound presets, pan, cue and stop point of this song. Without ' +
            'saving, the file keeps its previous settings.',
        message: `Save the changed settings of "${pending.name}" into the MIDI file?`,
        noLink: true,
        title: 'Save song settings?',
        type: 'question' as const,
    };
    asking = true;
    try {
        const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
        const {response} = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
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
 * Another song is about to be loaded: asks about the current one's unsaved settings. Doesn't wait for the answer (the
 * new song loads and plays meanwhile, e.g. when the playlist advances by itself); the answer applies to the old song.
 */
export function askAboutUnsavedSongSettings() {
    const pending = getUnsavedMidiSettings();
    if (!pending || asking) {
        return;
    }
    ask(pending, false)
        .then((answer) => handle(pending, answer))
        .catch((e) => console.error('Saving the song settings', e));
}

// Teslaterm lost focus: asked after a moment, if it is still in the background (not for a short focus change)
const BLUR_DELAY_MS = 1500;
let blurTimer: NodeJS.Timeout | undefined;

export function onMainWindowBlur() {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
        if (BrowserWindow.getFocusedWindow() === null) {
            askAboutUnsavedSongSettings();
        }
    }, BLUR_DELAY_MS);
}

export function onMainWindowFocus() {
    clearTimeout(blurTimer);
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
