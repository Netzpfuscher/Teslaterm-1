import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {glideChangeAt, programChangeAt, SongTimeline} from "../../common/SongTimeline";
import {GLIDE_CC_KEY} from "../../common/Glide";
import {TempoMap} from "./TempoMap";
import fs from "fs";
import * as path from "path";
import {MidiData, MidiEvent, parseMidi, writeMidi} from "midi-file";
import {DroppedFile} from "../../common/IPCConstantsToMain";
import {ChannelID, ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {MediaFileType} from "../../common/MediaTypes";
import {VolumeSetting} from "../../common/MixerTypes";
import {CoilMixerState, SavedMixerState} from "../../common/UIConfig";
import {forEachCoil, getMixer, getOptionalUD3Connection, isMulticoil} from "../connection/connection";
import {ipcs, processIPC} from "../ipc/IPCProvider";
import {LoadedMixerState, media_state} from "../media/media_player";
import {getDefaultVolumes, getSongSettingsEdits, getUIConfig} from "../UIConfigHandler";
import {midiControls, startCurrentMidiFile, stopMidiFile} from "./MidiComms";
import {PAN_CC_KEY, VOLUME_CC_KEY} from "./MidiMessages";

export let currentMidiFile: MidiData;
let currentMidiSource: string;

/*
 * Teslaterm's settings of a song are stored in the MIDI file itself: sound presets, volumes and mutes per track, the
 * master volume, pans, and which coils play which tracks (with their per-coil volumes).
 *
 * Container: a sequencer-specific meta event (FF 7F) at the start of the first track. Players and editors skip those
 * (unlike SysEx, which would be sent to the instruments). Its data: 0x7D (the MIDI manufacturer ID for non-commercial
 * use), "TTM", a format version byte, then the settings as UTF-8 JSON. Files written by older Teslaterm versions have
 * a text event starting with "ud3_teslaterm__" instead; it is read and replaced when the file is saved again.
 *
 * Coils are stored with their unique ID (the UD3's PSoC die ID) and their name. On load a stored coil is only matched
 * by its ID; a coil without an ID (old firmware, connection without MIN) is matched by its name, with a hint to check
 * the matching. Stored coils that aren't connected stay in the file.
 */
interface StoredCoil {
    uid?: string;
    name: string;
    settings: CoilMixerState;
}

interface MIDIStoredMixerState {
    channelVolumes: Array<Partial<VolumeSetting>>;
    masterVolume: Partial<VolumeSetting>;
    channelPrograms: string[];
    channelPans?: number[];
    // Glide time (CC 5 value) per channel at the start of the song
    channelGlides?: number[];
    coils?: StoredCoil[];
    cueMs?: number;
    stopMs?: number;
    sustainOff?: number[];
}

/** Changed song settings that can be written into a MIDI file (asked first, see MidiSettingsPrompt.ts) */
export interface PendingMidiSettings {
    source: string;
    name: string;
    midi: MidiData;
    state: MIDIStoredMixerState;
    json: string;
}

const META_PREFIX = 'ud3_teslaterm__';
const SEQ_MAGIC = [0x7d, 0x54, 0x54, 0x4d];
const SEQ_VERSION = 2;

function isOurSequencerEvent(event: MidiEvent) {
    return event.type === 'sequencerSpecific' && SEQ_MAGIC.every((b, i) => event.data[i] === b);
}

function isOldTextEvent(event: MidiEvent) {
    return event.type === 'text' && event.text.startsWith(META_PREFIX);
}

function getStoredMixerData(data: MidiData): MIDIStoredMixerState | undefined {
    for (const track of data.tracks) {
        for (const event of track) {
            try {
                if (isOurSequencerEvent(event) && event.type === 'sequencerSpecific') {
                    const json = Buffer.from(Array.from(event.data).slice(SEQ_MAGIC.length + 1)).toString("utf8");
                    return JSON.parse(json) as MIDIStoredMixerState;
                } else if (isOldTextEvent(event) && event.type === 'text') {
                    return JSON.parse(event.text.substring(META_PREFIX.length)) as MIDIStoredMixerState;
                }
            } catch (e) {
                console.error('Parsing the Teslaterm settings in the MIDI file', e);
            }
        }
    }
    return undefined;
}

function addStoredMixerData(originalData: MidiData, stateToStore: MIDIStoredMixerState) {
    const modifiedData = structuredClone(originalData);
    // Remove what earlier saves left (also the old text events); the delta times of removed events move to the next
    for (const track of modifiedData.tracks) {
        for (let i = 0; i < track.length; ++i) {
            if (isOurSequencerEvent(track[i]) || isOldTextEvent(track[i])) {
                if (i + 1 < track.length) {
                    track[i + 1].deltaTime += track[i].deltaTime;
                }
                track.splice(i--, 1);
            }
        }
    }
    const json = [...Buffer.from(JSON.stringify(stateToStore), 'utf8')];
    modifiedData.tracks[0].unshift({
        data: [...SEQ_MAGIC, SEQ_VERSION, ...json],
        deltaTime: 0,
        meta: true,
        type: 'sequencerSpecific',
    });
    return modifiedData;
}

/** A connected coil as stored in files */
interface CoilIdentity {
    uid?: string;
    name: string;
}

function connectedCoilIdentities(): CoilIdentity[] {
    const result: CoilIdentity[] = [];
    forEachCoil((coil) => {
        const connection = getOptionalUD3Connection(coil);
        const name = connection?.getUDName();
        if (name) {
            result.push({name, uid: connection.getUID()});
        }
    });
    return result;
}

/** The stored coil that belongs to a connected coil: by unique ID; by name only if one of them has no ID */
function findStoredCoil(stored: StoredCoil[], coil: CoilIdentity): {entry: StoredCoil, byName: boolean} | undefined {
    if (coil.uid) {
        const byId = stored.find((s) => s.uid === coil.uid);
        if (byId) {
            return {byName: false, entry: byId};
        }
    }
    const byName = stored.find((s) => s.name === coil.name && (!s.uid || !coil.uid));
    return byName ? {byName: true, entry: byName} : undefined;
}

// The current song's settings as the file holds them (loaded or last saved; JSON): different now = unsaved changes.
// Only after a change through the mixer, cue / stop point, pan or programs (getSongSettingsEdits): what changes by
// itself after loading (coils connecting, defaults filled in) follows along without counting as a change.
let savedJson: string | undefined;
let savedAtEdit = 0;
// The version of the notes / program changes that was loaded or last saved: another one loaded now = edited
// (MidiEdits.ts); the versions before each edit (undo)
let savedData: MidiData | undefined;
const undoStack: MidiData[] = [];
const redoStack: MidiData[] = [];

function isFileEdited() {
    return currentMidiFile !== undefined && currentMidiFile !== savedData;
}
const MAX_UNDO = 50;

/** JSON with sorted keys and without undefined values, so equal settings always give the same text */
function stableJson(value: any): string {
    if (Array.isArray(value)) {
        return '[' + value.map((v) => v === undefined || v === null ? 'null' : stableJson(v)).join(',') + ']';
    } else if (value !== null && typeof value === 'object') {
        return '{' + Object.keys(value).sort().filter((k) => value[k] !== undefined)
            .map((k) => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
    }
    return JSON.stringify(value);
}

function setSaved(json: string | undefined) {
    savedJson = json;
    savedAtEdit = getSongSettingsEdits();
}

let presetCheck: {data: MidiData, names: string, problem: string | undefined} | undefined;

/**
 * Whether the loaded MIDI file's VMS preset choices fit the loaded presets (for the Standard view): undefined if they
 * do, else why not. Presets Teslaterm saved into the file must exist; program change numbers (except at the start of
 * channels whose preset Teslaterm saved) must be within the preset list.
 */
export function midiPresetProblem(): string | undefined {
    if (!currentMidiFile) {
        return undefined;
    }
    const names = getUIConfig().syncedConfig.midiPrograms;
    const mixer = getMixer();
    // The presets chosen in Teslaterm count as prepared too
    const key = names.join('\n') + '|' + [...Array(16).keys()].map((c) => mixer?.getProgramFor(c)).join(',');
    if (presetCheck?.data === currentMidiFile && presetCheck.names === key) {
        return presetCheck.problem;
    }
    const check = (): string | undefined => {
        const storedChannels = new Set<number>();
        for (const [channel, name] of (getStoredMixerData(currentMidiFile)?.channelPrograms || []).entries()) {
            // A preset chosen in Teslaterm for the channel replaces the one saved in the file
            if (name && mixer?.getProgramFor(channel) === undefined) {
                if (!names.includes(name)) {
                    return `the preset "${name}" of channel ${channel + 1} isn't among the loaded VMS presets`;
                }
                storedChannels.add(channel);
            }
        }
        for (const track of currentMidiFile.tracks) {
            let tick = 0;
            for (const event of track) {
                tick += event.deltaTime;
                if (event.type !== 'programChange' || (tick === 0 && (storedChannels.has(event.channel) ||
                    mixer?.getProgramFor(event.channel) !== undefined))) {
                    continue;
                }
                if (event.programNumber >= names.length) {
                    return `channel ${event.channel + 1} asks for program ${event.programNumber + 1}, but only ` +
                        (names.length === 1 ? '1 VMS preset is loaded' : `${names.length} VMS presets are loaded`);
                }
            }
        }
        return undefined;
    };
    presetCheck = {data: currentMidiFile, names: key, problem: check()};
    return presetCheck.problem;
}

// Songs whose missing presets were already pointed out (once per song and session)
const warnedPresetProblems = new Set<string>();

/**
 * On the first play of a song in this session: a warning if it asks for VMS programs the loaded presets don't have.
 * Those parts play the first preset (the default), see MidiRedirector.
 */
export function warnPresetProblemOnce() {
    const problem = midiPresetProblem();
    if (problem === undefined || !currentMidiSource || warnedPresetProblems.has(currentMidiSource)) {
        return;
    }
    warnedPresetProblems.add(currentMidiSource);
    const first = getUIConfig().syncedConfig.midiPrograms[0];
    ipcs.misc.openGenericToast(
        'VMS presets',
        `This song isn't prepared for the loaded VMS presets: ${problem}. Those parts play the default preset` +
        (first ? ` "${first}"` : '') + '. Choose presets for its tracks to prepare it. (Shown once per song.)',
        ToastSeverity.warning,
    );
}

/** The settings of the loaded MIDI song as they would be stored in its file */
function currentStoredState(): MIDIStoredMixerState | undefined {
    if (!currentMidiSource || !currentMidiFile) {
        return undefined;
    }
    const mixerData = getDefaultVolumes(media_state.settingsKey);
    const previous = getStoredMixerData(currentMidiFile);
    // Coils in the file that aren't connected now keep their entries; connected ones get their current settings
    const coils: StoredCoil[] = [...(previous?.coils || [])];
    for (const identity of connectedCoilIdentities()) {
        const settings = mixerData.coilSettings[identity.name];
        if (!settings) {
            continue;
        }
        const existing = findStoredCoil(coils, identity);
        const entry: StoredCoil = {name: identity.name, settings, uid: identity.uid};
        if (existing) {
            coils[coils.indexOf(existing.entry)] = entry;
        } else {
            coils.push(entry);
        }
    }
    return {
        channelGlides: mixerData.channelGlides,
        channelPans: mixerData.channelPans,
        channelPrograms: mixerData.channelPrograms,
        channelVolumes: mixerData.masterSettings.channelSettings,
        coils,
        cueMs: mixerData.cueMs,
        masterVolume: mixerData.masterSettings.masterSetting,
        stopMs: mixerData.stopMs,
        sustainOff: mixerData.sustainOff,
    };
}

/** The loaded MIDI song's settings if they differ from what its file holds, else undefined */
export function getUnsavedMidiSettings(): PendingMidiSettings | undefined {
    const state = currentStoredState();
    if (!state) {
        return undefined;
    }
    const json = stableJson(state);
    const fileEdited = isFileEdited();
    if (!fileEdited && getSongSettingsEdits() === savedAtEdit) {
        // Nothing changed by hand since loading or saving
        savedJson = json;
        return undefined;
    }
    if (!fileEdited && json === savedJson) {
        return undefined;
    }
    return {json, midi: currentMidiFile, name: path.basename(currentMidiSource), source: currentMidiSource, state};
}

/** Writes settings into their MIDI file (also for a song that isn't loaded any more) */
export async function writeMidiSettings(pending: PendingMidiSettings) {
    const withMixer = addStoredMixerData(pending.midi, pending.state);
    const newBytes = Buffer.from(writeMidi(withMixer));
    // Never write a file that can't be read back
    parseMidi(newBytes);
    const temp = pending.source + '.tt-tmp';
    await fs.promises.writeFile(temp, newBytes);
    await fs.promises.rename(temp, pending.source);
    if (pending.source === currentMidiSource) {
        currentMidiFile = withMixer;
        savedData = withMixer;
        setSaved(pending.json);
    }
}

/** "Don't save": the file keeps its settings, and this is not asked again until the settings change again */
export function dismissUnsavedMidiSettings(pending: PendingMidiSettings) {
    if (pending.source === currentMidiSource) {
        // "Don't save": the edited version counts as the file's from now on (not asked again)
        savedData = currentMidiFile;
        setSaved(pending.json);
    }
}

/** The loaded song with its current settings, for "Save" / "Save as" (also without changes) */
export function currentSongForSaving(): PendingMidiSettings | undefined {
    const state = currentStoredState();
    if (!state) {
        return undefined;
    }
    return {
        json: stableJson(state), midi: currentMidiFile, name: path.basename(currentMidiSource), source: currentMidiSource,
        state,
    };
}

/** "Save as": from now on the loaded song is this file */
export function setCurrentMidiSource(source: string) {
    currentMidiSource = source;
}

export function getCurrentMidiSource() {
    return currentMidiSource;
}

/** The MIDI channels of a file with the name of the first track that uses each (the tracks of the mixer) */
export function channelsOf(data: MidiData): Array<{id: number, name?: string}> {
    const result = new Map<number, string | undefined>();
    for (const track of data.tracks) {
        const name = track.find((e) => e.type === 'trackName');
        for (const event of track) {
            if ('channel' in event && !result.has(event.channel)) {
                result.set(event.channel, name && name.type === 'trackName' ? name.text : undefined);
            }
        }
    }
    return [...result.entries()].sort((a, b) => a[0] - b[0]).map(([id, name]) => ({id, name}));
}

/** Edits of the notes / program changes: the new data replaces the loaded one (tempo map, note view, length) */
export function replaceCurrentMidiData(data: MidiData, undoable = true) {
    if (undoable) {
        undoStack.push(currentMidiFile);
        if (undoStack.length > MAX_UNDO) {
            undoStack.shift();
        }
        redoStack.length = 0;
    }
    currentMidiFile = data;
    // Tracks may have been removed (or come back with undo)
    const mixer = getMixer();
    if (mixer) {
        const channels = channelsOf(data);
        mixer.setChannels(channels.map((c) => c.id));
        mixer.setChannelNames(new Map(channels.map((c) => [c.id, c.name || `Channel ${c.id + 1}`])));
        mixer.setFileGlides(findStartGlides(data));
    }
    currentTempoMap = new TempoMap(currentMidiFile);
    currentTimeline = currentTempoMap.buildTimeline(currentMidiFile);
    media_state.durationMs = currentTempoMap.durationMs;
    sendSongTimeline();
    ipcs.misc.updateMediaInfo();
}

/** Undoes the last edit of the notes / program changes; false if there is none */
export function undoMidiEdit() {
    const previous = undoStack.pop();
    if (!previous) {
        return false;
    }
    redoStack.push(currentMidiFile);
    replaceCurrentMidiData(previous, false);
    return true;
}

/** Redoes an undone edit; false if there is none */
export function redoMidiEdit() {
    const next = redoStack.pop();
    if (!next) {
        return false;
    }
    undoStack.push(currentMidiFile);
    replaceCurrentMidiData(next, false);
    return true;
}

export function canRedoMidiEdit() {
    return redoStack.length > 0;
}

export function canUndoMidiEdit() {
    return undoStack.length > 0;
}

/** Notes / program changes edited and not saved */
export function midiFileEdited() {
    return isFileEdited();
}

function applyMixerStateFromMIDI(state: SavedMixerState, midi: MidiData) {
    const midiData = getStoredMixerData(midi);
    if (!midiData) {
        return;
    }
    if (midiData.cueMs !== undefined) {
        state.cueMs = midiData.cueMs;
    }
    if (midiData.stopMs !== undefined) {
        state.stopMs = midiData.stopMs;
    }
    if (midiData.sustainOff !== undefined) {
        state.sustainOff = [...midiData.sustainOff];
    }
    (midiData.channelPrograms || []).forEach((program, channel) => {
        if (program) {
            state.channelPrograms[channel] = program;
        }
    });
    if (midiData.channelPans) {
        state.channelPans = [...midiData.channelPans];
    }
    if (midiData.channelGlides) {
        state.channelGlides = [...midiData.channelGlides];
    }
    const masterState = state.masterSettings;
    masterState.masterSetting = {
        ...masterState.masterSetting,
        ...midiData.masterVolume,
    };
    (midiData.channelVolumes || []).forEach((settings, channel) => {
        if (settings) {
            masterState.channelSettings[channel] = {
                ...(masterState.channelSettings[channel] || {}),
                ...settings,
            };
        }
    });
    // Coil assignments and per-coil volumes: the file's settings win
    const matchedByName: string[] = [];
    for (const identity of connectedCoilIdentities()) {
        const found = findStoredCoil(midiData.coils || [], identity);
        if (found) {
            state.coilSettings[identity.name] = structuredClone(found.entry.settings);
            if (found.byName) {
                matchedByName.push(identity.name);
            }
        }
    }
    if (matchedByName.length > 0) {
        ipcs.misc.openGenericToast(
            'Coil assignments',
            `Matched by name only: ${matchedByName.join(', ')} (no unique coil ID from the firmware). Please check that ` +
            'the tracks play on the right coils.',
            ToastSeverity.warning,
            'coil-match-by-name',
        );
    }
}

export function guessMicrosecondsPerQuarter(data: MidiData) {
    for (const track of data.tracks) {
        for (const event of track) {
            if (event.type === 'setTempo') {
                return event.microsecondsPerBeat;
            }
        }
    }
    return undefined;
}

function addValue<K, T>(map: Map<K, T[]>, key: K, value: T) {
    if (!map.has(key)) {
        map.set(key, []);
    }
    const values = map.get(key);
    if (!values.includes(value)) {
        values.push(value);
    }
}

function warnAndCleanMultivalues<K, T>(map: Map<K, T[]>, message: (key: K, count: number) => string) {
    const result = new Map<K, T>();
    let anyBad = false;
    for (const [key, value] of map) {
        if (value.length === 1) {
            result.set(key, value[0]);
        } else {
            console.warn(message(key, value.length));
            anyBad = true;
        }
    }
    if (anyBad && isMulticoil()) {
        ipcs.misc.openGenericToast(
            'MIDI error',
            'Inconsistent MIDI data found, mixer may not work as expected',
            ToastSeverity.warning,
            'inconsistent-midi',
        );
    }
    return result;
}

function updateMixerState(mixer: SavedMixerState): LoadedMixerState {
    // TODO which data should have priority over what? Also probably add a reset button
    try {
        applyMixerStateFromMIDI(mixer, currentMidiFile);
    } catch (e) {
        console.error("While loading mixer state from MIDI", e);
        ipcs.misc.openGenericToast(
            'MIDI mixer data',
            'Failed to load stored mixer state from MIDI',
            ToastSeverity.error,
            'mixer-data-load-fail',
        );
    }
    const uniqueChannels: number[] = [];
    const programsByChannel = new Map<ChannelID, number[]>();
    const volumesByChannel = new Map<ChannelID, number[]>();
    const namesByTrack = new Map<number, string[]>();
    const tracksByChannel = new Map<ChannelID, number[]>();
    currentMidiFile.tracks.forEach((track, trackArrayIndex) => {
        for (const event of track) {
            if (event.type === 'trackName') {
                addValue(namesByTrack, trackArrayIndex, event.text);
            }
            if ('channel' in event) {
                if (!uniqueChannels.includes(event.channel)) {
                    uniqueChannels.push(event.channel);
                }
                addValue(tracksByChannel, event.channel, trackArrayIndex);
            }
            if (event.type === 'programChange') {
                addValue(programsByChannel, event.channel, event.programNumber);
            } else if (event.type === 'controller' && event.controllerType === VOLUME_CC_KEY) {
                addValue(volumesByChannel, event.channel, event.value * (100 / 127));
            }
        }
    });
    const nameByTrack = warnAndCleanMultivalues(namesByTrack, (t, n) => `Have ${n} names for track ${t}`);
    const trackByChannel = warnAndCleanMultivalues(tracksByChannel, (k, n) => `${n} tracks access channel ${k}`);
    const programByChannel = warnAndCleanMultivalues(programsByChannel, (k, n) => `Channel ${k} has ${n} programs`);
    const volumeByChannel = warnAndCleanMultivalues(volumesByChannel, (k, n) => `Channel ${k} has ${n} preset volumes`);
    uniqueChannels.sort((a, b) => a - b);

    const result: LoadedMixerState = {
        channels: uniqueChannels.map((id) => ({
            id,
            name: trackByChannel.has(id) ? nameByTrack.get(trackByChannel.get(id)) : undefined,
        })),
        faders: mixer,
    };
    // A program number beyond the loaded presets gets no preset: it plays the first one (MidiRedirector.ts), and the
    // file counts as not prepared until a preset is chosen (midiPresetProblem)
    for (const [channel, program] of programByChannel.entries()) {
        const name = getUIConfig().syncedConfig.midiPrograms[program];
        if (!result.faders.channelPrograms[channel] && name) {
            result.faders.channelPrograms[channel] = name;
        }
    }
    for (const [channel, volume] of volumeByChannel.entries()) {
        const oldSettings = result.faders.masterSettings.channelSettings[channel] || {};
        if (!('volumePercent' in oldSettings)) {
            result.faders.masterSettings.channelSettings[channel] = {
                volumePercent: volume * 100 / 127,
                ...oldSettings,
            };
        }
    }
    console.log(JSON.stringify(result));
    return result;
}

export async function loadMidiFile(file: DroppedFile) {
    currentMidiFile = parseMidi(file.bytes);
    currentMidiSource = file.path;
    currentTempoMap = new TempoMap(currentMidiFile);
    currentTimeline = currentTempoMap.buildTimeline(currentMidiFile);
    sendSongTimeline();
    ipcs.misc.updateMediaInfo();
    await media_state.loadFile(
        file,
        MediaFileType.midi,
        file.name.substring(0, file.name.length - 4),
        startCurrentMidiFile,
        stopMidiFile,
        updateMixerState,
        currentTempoMap.durationMs,
        midiControls,
    );
    getMixer()?.setFilePans(findFilePans(currentMidiFile));
    getMixer()?.setFileGlides(findStartGlides(currentMidiFile));
    ipcs.misc.updateMediaInfo();
    // What the file holds now: changes from here on are unsaved
    const loaded = currentStoredState();
    setSaved(loaded ? stableJson(loaded) : undefined);
    savedData = currentMidiFile;
    undoStack.length = 0;
    redoStack.length = 0;
}

/** The first pan (CC 10) of every channel in the file */
function findFilePans(data: MidiData): Map<ChannelID, number> {
    const pans = new Map<ChannelID, number>();
    for (const track of data.tracks) {
        for (const event of track) {
            if (event.type === 'controller' && event.controllerType === PAN_CC_KEY && !pans.has(event.channel)) {
                pans.set(event.channel, event.value);
            }
        }
    }
    return pans;
}

/** The glide time (CC 5) of every channel at the start of the file (tick 0), like the program at the start */
function findStartGlides(data: MidiData): Map<ChannelID, number> {
    const glides = new Map<ChannelID, number>();
    for (const track of data.tracks) {
        let tick = 0;
        for (const event of track) {
            tick += event.deltaTime;
            if (tick > 0) {
                break;
            }
            if (event.type === 'controller' && event.controllerType === GLIDE_CC_KEY) {
                // The last one at tick 0 is the one in effect
                glides.set(event.channel, event.value);
            }
        }
    }
    return glides;
}

export function clearMidiFile() {
    currentMidiFile = undefined;
    currentMidiSource = undefined;
    currentTempoMap = undefined;
    currentTimeline = undefined;
    sendSongTimeline();
}

// Tempo map and note view of the loaded MIDI file
export let currentTempoMap: TempoMap | undefined;
let currentTimeline: SongTimeline | undefined;

/** The file's own pan of a channel at a position (undefined if the file doesn't change it during the song) */
export function filePanAt(channel: number, ms: number): number | undefined {
    const pans = currentTimeline?.pans?.[channel];
    if (!pans) {
        return undefined;
    }
    // Before the first pan change the pan is the centre (MIDI's default)
    let pan = pans[0].ms <= ms ? pans[0].pan : 64;
    for (const p of pans) {
        if (p.ms <= ms) {
            pan = p.pan;
        }
    }
    return pan;
}

/** The file's glide time change (CC 5) in effect at a position, after the start; undefined before the first */
/** The program change after the start in effect at a position (undefined: before the first one, or none) */
export function fileProgramChangeAt(channel: number, ms: number) {
    return programChangeAt(currentTimeline, channel, ms);
}

export function fileGlideChangeAt(channel: number, ms: number) {
    return glideChangeAt(currentTimeline, channel, ms);
}

/** The note view of a song that is not a MIDI file (SID) */
export function setSongTimeline(timeline: SongTimeline | undefined) {
    currentTimeline = timeline;
    sendSongTimeline();
}

export function sendSongTimeline() {
    processIPC?.send(IPC_CONSTANTS_TO_RENDERER.centralTab.songTimeline, currentTimeline);
}
