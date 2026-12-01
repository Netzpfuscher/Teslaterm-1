import JSZip from "jszip";
import * as path from "path";
import {DroppedFile} from "../../../common/IPCConstantsToMain";
import {EndOfSongMode} from "../../../common/MixerTypes";
import {SavedMixerState} from "../../../common/UIConfig";
import {getUIConfig, overwriteStoredMixerState} from "../../UIConfigHandler";
import {isMediaFile} from "../media_player";

/*
 * Show bundle (.zip): the playlist with all its MIDI/SID files and their settings, so a show can be moved to another
 * PC in one file. Format version 1:
 *
 *   show.json   {format: "teslaterm-show", version: 1, endMode, loop,
 *                songs: [{file: "songs/01 name.mid", name: "name.mid"}, ...],   (playlist order)
 *                settings: {"<song title>": <saved mixer state: volumes, mutes, programs, pans>}}
 *   songs/...   the files
 *
 * A .zip without show.json that contains MIDI/SID files adds them to the playlist (alphabetically).
 */

export const SHOW_FILE = 'show.json';
const FORMAT = 'teslaterm-show';
const VERSION = 1;

interface ShowFile {
    format: string;
    version: number;
    endMode: EndOfSongMode;
    loop: boolean;
    songs: Array<{file: string, name: string}>;
    settings: {[title: string]: SavedMixerState};
}

export interface LoadedShow {
    songs: DroppedFile[];
    endMode?: EndOfSongMode;
    loop?: boolean;
}

/** The title the mixer settings of a song are stored under (MIDI: the file name without extension) */
function settingsKey(name: string) {
    return path.basename(name).replace(/\.[^.]*$/, '');
}

export async function buildShowBundle(songs: DroppedFile[], endMode: EndOfSongMode, loop: boolean): Promise<Uint8Array> {
    const zip = new JSZip();
    const stored = getUIConfig().mixerStateBySong;
    const show: ShowFile = {endMode, format: FORMAT, loop, settings: {}, songs: [], version: VERSION};
    songs.forEach((song, i) => {
        // Numbered, so two songs with the same name don't collide
        const file = `songs/${String(i + 1).padStart(2, '0')} ${path.basename(song.name)}`;
        zip.file(file, song.bytes);
        show.songs.push({file, name: path.basename(song.name)});
        const key = settingsKey(song.name);
        if (stored[key]) {
            show.settings[key] = stored[key];
        }
    });
    zip.file(SHOW_FILE, JSON.stringify(show, undefined, 2));
    return zip.generateAsync({compression: 'DEFLATE', type: 'uint8array'});
}

/** The songs of a show bundle (or of any zip with MIDI/SID files); stores the bundle's song settings */
export async function readShowBundle(zip: JSZip): Promise<LoadedShow | undefined> {
    const showEntry = zip.file(SHOW_FILE);
    if (showEntry) {
        const show = JSON.parse(await showEntry.async('string')) as ShowFile;
        if (show.format !== FORMAT) {
            throw new Error(`${SHOW_FILE} is not a Teslaterm show file`);
        }
        const songs: DroppedFile[] = [];
        for (const song of show.songs || []) {
            const entry = zip.file(song.file);
            if (!entry) {
                throw new Error(`The show bundle lists "${song.file}", but the file is missing`);
            }
            songs.push({bytes: Array.from(await entry.async('uint8array')), name: song.name});
        }
        for (const [title, settings] of Object.entries(show.settings || {})) {
            overwriteStoredMixerState(title, settings);
        }
        return {endMode: show.endMode, loop: show.loop, songs};
    }
    const media = Object.values(zip.files)
        .filter((entry) => !entry.dir && isMediaFile(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name));
    if (media.length === 0) {
        return undefined;
    }
    const songs: DroppedFile[] = [];
    for (const entry of media) {
        songs.push({bytes: Array.from(await entry.async('uint8array')), name: path.basename(entry.name)});
    }
    return {songs};
}
