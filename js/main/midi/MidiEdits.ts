import {dialog} from "electron";
import * as path from "path";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {MediaFileType, PlayerActivity} from "../../common/MediaTypes";
import {drumPresetIndex} from "../../common/DrumPreset";
import {MidiEditRequest, MidiEditState} from "../../common/MidiEditTypes";
import {ipcs, MainIPC} from "../ipc/IPCProvider";
import {mainWindow} from "../main_electron";
import {refusedInShowMode} from "../ShowMode";
import {armedPanChannels, setPanRecordArmed, takeFinishedPanStretches} from "./PanRecorder";
import {media_state} from "../media/media_player";
import {getDefaultVolumes, getUIConfig, setSongSustainOff} from "../UIConfigHandler";
import {getMixer} from "../connection/connection";
import {buildControllerMessage} from "./MidiMessages";
import {activeMidiPlayer, playMidiEvent, playMidiMessage} from "./MidiComms";
import {SendThrottle} from "../SendThrottle";
import {
    canRedoMidiEdit,
    canUndoMidiEdit,
    currentMidiFile,
    currentSongForSaving,
    currentTempoMap,
    fileGlideChangeAt,
    filePanAt,
    getUnsavedMidiSettings,
    redoMidiEdit,
    replaceCurrentMidiData,
    setCurrentMidiSource,
    undoMidiEdit,
    writeMidiSettings,
} from "./midi_file";
import {
    deleteChannel,
    laterProgramChanges,
    splitChannel,
    limitVoices,
    removeProgramChanges,
    replacePanRange,
    setGlideAt,
    setAllPrograms,
    setProgramChangeAt,
    simplifyChords,
    transposeChannel,
} from "./MidiTrackEdits";

/*
 * The track tools of the Music tab (right-click on a track): edits of the notes and program changes go into the
 * loaded file's data (undo / redo, saved with Save / Save as, asked about like the song settings); "sustain off" is a
 * song setting. Edits only while the song is stopped: the player plays the data it started with. Exception: the program
 * of a track (changeTrackProgram) also while playing, as it moves no event (MidiPlayer.adoptData).
 */

const SUSTAIN_CC = 64;
const STATE_CHECK_MS = 1000;
const PAN_WRITE_CHECK_MS = 300;

let processIPC: MainIPC;
let sentState = '';

function toast(message: string, level = ToastSeverity.info) {
    ipcs.misc.openGenericToast('Track tools', message, level);
}

export function editState(): MidiEditState {
    const available = media_state.type === MediaFileType.midi && currentMidiFile !== undefined;
    return {
        available,
        canRedo: available && canRedoMidiEdit(),
        canUndo: available && canUndoMidiEdit(),
        panRecord: available ? armedPanChannels() : [],
        sustainOff: available ? getDefaultVolumes(media_state.settingsKey).sustainOff || [] : [],
        unsaved: available && getUnsavedMidiSettings() !== undefined,
    };
}

export function sendEditState() {
    const state = editState();
    const json = JSON.stringify(state);
    if (json !== sentState) {
        sentState = json;
        processIPC?.send(IPC_CONSTANTS_TO_RENDERER.midiEditState, state);
    }
}

/** Sustain pedal of a channel ignored (song setting)? Checked for every CC 64 on its way to the coils */
export function isSustainOff(channel: number) {
    return getDefaultVolumes(media_state.settingsKey).sustainOff?.includes(channel) ?? false;
}

// Edits with the same merge key (dragging the glide fader over one glide change) within this time are one undo step
const EDIT_MERGE_MS = 2000;
let lastMerge: {key: string, at: number} | undefined;

/**
 * An edit of the notes / program changes on a copy of the data; only while stopped, unless `whilePlaying` (an edit
 * that only changes values: the player plays the edited data from then on). Edits with the same `mergeKey` shortly
 * after each other (a fader being dragged) are one undo step. False if nothing was edited.
 */
function editData(edit: (data: typeof currentMidiFile) => string | undefined, mergeKey?: string, whilePlaying = false) {
    if (!currentMidiFile || media_state.type !== MediaFileType.midi) {
        return false;
    }
    if (media_state.state !== PlayerActivity.idle && !whilePlaying) {
        toast('Stop the song first to edit its tracks', ToastSeverity.warning);
        return false;
    }
    const merge = mergeKey !== undefined && lastMerge?.key === mergeKey && Date.now() - lastMerge.at < EDIT_MERGE_MS &&
        canUndoMidiEdit();
    const copy = structuredClone(currentMidiFile);
    const message = edit(copy);
    if (media_state.state !== PlayerActivity.idle && activeMidiPlayer && !activeMidiPlayer.adoptData(copy)) {
        toast('Stop the song first to edit its tracks', ToastSeverity.warning);
        return false;
    }
    replaceCurrentMidiData(copy, !merge);
    lastMerge = mergeKey !== undefined ? {at: Date.now(), key: mergeKey} : undefined;
    if (message) {
        toast(message);
    }
    return true;
}

// How long the note about a track with several program changes stays (it is longer than the usual short messages)
const PROGRAM_NOTE_MS = 9000;
// Tracks (song and channel) the note was shown for in this session
const programNoteShown = new Set<string>();

function songTime(ms: number) {
    const seconds = Math.max(0, ms) / 1000;
    const minutes = Math.floor(seconds / 60);
    return `${String(minutes).padStart(2, '0')}:${(seconds - minutes * 60).toFixed(1).padStart(4, '0')}`;
}

/**
 * The preset dropdown of a track or its X-Touch encoder picked a program: it replaces the program in effect at the
 * play position: the file's program change there (also while playing or paused: the coils get it at once; later
 * changes stay), else the track's program at the start (its preset, saved with the song). The first time per track and
 * song a note says that the track changes its program during the song and only this one was replaced.
 */
export function changeTrackProgram(channel: number, program: number) {
    const mixer = getMixer();
    const live = media_state.type !== MediaFileType.midi || media_state.live || !currentMidiFile || !currentTempoMap;
    if (live) {
        mixer?.setProgramForChannel(channel, program);
        return;
    }
    const position = media_state.positionMs ?? 0;
    const changes = laterProgramChanges(currentMidiFile, channel)
        .map((pc) => ({...pc, ms: currentTempoMap.tickToMs(pc.tick)}));
    const change = changes.filter((pc) => pc.ms <= position).pop();
    if (!change) {
        mixer?.setProgramForChannel(channel, program);
    } else if (change.program !== program) {
        if (refusedInShowMode('Editing tracks')) {
            return;
        }
        const edited = editData((data) => {
            setProgramChangeAt(data, channel, change.tick, program);
            return undefined;
        }, `program ${channel} ${change.tick}`, true);
        if (!edited) {
            return;
        }
        if (activeMidiPlayer) {
            // In effect now: the coils switch at once (paused: on resume, which sends the program at the position)
            playMidiEvent({channel, deltaTime: 0, programNumber: program, type: 'programChange'})
                .catch((e) => console.error('Sending program change', e));
        }
        getMixer()?.updatePhysicalMixer();
    }
    const key = `${media_state.settingsKey}:${channel}`;
    if (changes.length > 0 && !programNoteShown.has(key)) {
        programNoteShown.add(key);
        const name = mixer?.getChannelName(channel) ?? `Channel ${channel + 1}`;
        const what = change ? `the change at ${songTime(change.ms)}` :
            `the program at the start (until the first change at ${songTime(changes[0].ms)})`;
        processIPC?.send(IPC_CONSTANTS_TO_RENDERER.noteFlash, {
            ms: PROGRAM_NOTE_MS,
            text: `${name} changes its program ${changes.length} time${changes.length === 1 ? '' : 's'} during the ` +
                `song (the P… marks on its lane). Only ${what} was replaced; the other changes still happen as ` +
                'before.',
        });
    }
}

// The glide fader / encoder over a glide change of the file: the file is edited at most this often while it moves
const glideEditThrottle = new SendThrottle<number>(100);

/**
 * The glide fader of a track (menu) or its X-Touch encoder was moved: like the preset dropdown, it changes the file's
 * glide change (CC 5) at the play position if there is one (only while stopped), else the track's glide time at the
 * start (sent to the coils at once, saved with the song). Returns why nothing changed, if so.
 */
export function changeTrackGlide(channel: number, value: number): string | undefined {
    const change = media_state.type === MediaFileType.midi && !media_state.live ?
        fileGlideChangeAt(channel, media_state.positionMs ?? 0) : undefined;
    if (!change) {
        getMixer()?.setGlideForChannel(channel, value);
        return undefined;
    }
    if (media_state.state !== PlayerActivity.idle) {
        return 'Stop the song first to change a glide change of the file';
    }
    void handle({channel, kind: 'glideAt', ms: change.ms, value});
    return undefined;
}

/** Pan recorded during playback (PanRecorder.ts) into the file, once the song is stopped: one undo step */
function writeRecordedPan() {
    const stretches = takeFinishedPanStretches();
    if (stretches.length === 0 || !currentMidiFile || media_state.type !== MediaFileType.midi) {
        return;
    }
    let written = 0;
    editData((data) => {
        for (const s of stretches) {
            written += replacePanRange(data, s.channel, msToTick(s.fromMs), msToTick(s.toMs),
                s.points.map((p) => ({pan: p.pan, tick: msToTick(p.ms)})));
        }
        return `Pan recorded: ${written} value${written === 1 ? '' : 's'} in ${stretches.length} stretch` +
            `${stretches.length === 1 ? '' : 'es'} (Undo takes it back)`;
    });
    for (const channel of new Set(stretches.map((s) => s.channel))) {
        getMixer()?.clearPanOverride(channel, filePanAt(channel, media_state.positionMs ?? 0));
    }
}

function msToTick(ms: number) {
    return Math.max(0, Math.round(currentTempoMap?.msToTick(ms) ?? 0));
}

async function saveAs() {
    const song = currentSongForSaving();
    if (!song || !mainWindow) {
        return;
    }
    const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: song.source,
        filters: [{extensions: ['mid', 'midi'], name: 'MIDI files'}],
        title: 'Save the song as',
    });
    if (result.canceled || !result.filePath) {
        return;
    }
    // From now on the loaded song is the new file
    setCurrentMidiSource(result.filePath);
    await writeMidiSettings({...song, name: path.basename(result.filePath), source: result.filePath});
    toast(`Saved as ${path.basename(result.filePath)}`);
}

async function handle(request: MidiEditRequest) {
    // The track's program at the start can be changed in show mode too (it checks itself for edits of the file)
    if (request.kind === 'trackProgram') {
        changeTrackProgram(request.channel, request.program);
        return;
    }
    if (refusedInShowMode('Editing tracks')) {
        return;
    }
    switch (request.kind) {
        case 'transpose':
            editData((data) => {
                transposeChannel(data, request.channel, request.semitones);
                return undefined;
            });
            break;
        case 'simplifyChords':
            editData((data) => {
                const removed = simplifyChords(data, request.channel, request.keep);
                return removed > 0 ? `${removed} chord note${removed === 1 ? '' : 's'} removed` : 'No chords found';
            });
            break;
        case 'limitVoices':
            editData((data) => {
                const changed = limitVoices(data, request.channel, request.voices);
                return changed > 0 ? `${changed} note${changed === 1 ? '' : 's'} ended early` :
                    `Never more than ${request.voices} notes at once already`;
            });
            break;
        case 'programAt':
            editData((data) => {
                setProgramChangeAt(data, request.channel, msToTick(request.ms), request.program);
                return undefined;
            });
            break;
        case 'glideAt': {
            const {channel, value} = request;
            const tick = msToTick(request.ms);
            glideEditThrottle.run(channel, () => editData((data) => {
                setGlideAt(data, channel, tick, value);
                return undefined;
            }, `glide ${channel} ${tick}`));
            break;
        }
        case 'removeProgram':
            editData((data) => {
                if (request.ms === undefined) {
                    removeProgramChanges(data, request.channel);
                    return undefined;
                }
                // The program change at that position (the list the screen shows is in ms)
                const tick = msToTick(request.ms);
                const nearest = laterProgramChanges(data, request.channel)
                    .reduce((best, pc) => best === undefined || Math.abs(pc.tick - tick) < Math.abs(best.tick - tick) ?
                        pc : best, undefined as {tick: number} | undefined);
                if (nearest) {
                    removeProgramChanges(data, request.channel, nearest.tick);
                }
                return undefined;
            });
            break;
        case 'splitChannel': {
            let moves: ReturnType<typeof splitChannel> = [];
            editData((data) => {
                moves = splitChannel(data, request.channel);
                if (moves.length === 0) {
                    return 'No free channel left';
                }
                return moves.map((m) => `${m.name ?? `Track ${m.track + 1}`} -> channel ${m.to + 1}`).join(', ');
            });
            // The moved tracks start with the shared channel's preset
            const mixer = getMixer();
            const program = mixer?.getProgramFor(request.channel);
            if (mixer && program !== undefined) {
                moves.forEach((m) => mixer.setProgramForChannel(m.to, program));
            }
            // ... and its glide time
            const glide = mixer?.getGlideFor(request.channel);
            if (mixer && glide !== undefined) {
                moves.forEach((m) => mixer.setGlideForChannel(m.to, glide));
            }
            break;
        }
        case 'deleteTrack':
            editData((data) => {
                deleteChannel(data, request.channel);
                return `Channel ${request.channel + 1} deleted (undo with Ctrl+Z)`;
            });
            break;
        case 'removeAllPrograms':
            editData((data) => {
                let removed = 0;
                for (let channel = 0; channel < 16; ++channel) {
                    removed += removeProgramChanges(data, channel);
                }
                return removed > 0 ? `${removed} program change${removed === 1 ? '' : 's'} removed` :
                    'No program changes after the start';
            });
            break;
        case 'resetPresets': {
            // Every track's preset and every program change of the file (also later ones, which the track presets
            // don't replace): the first preset, channel 10 a drum preset if there is one. Also while playing: only
            // values change, the player takes the edited file (undo restores the file's program changes)
            const mixer = getMixer();
            const names = getUIConfig().syncedConfig.midiPrograms;
            const drums = drumPresetIndex(names);
            const programFor = (channel: number) => channel === 9 && drums >= 0 ? drums : 0;
            let changed = 0;
            const needed = currentMidiFile && media_state.type === MediaFileType.midi &&
                setAllPrograms(structuredClone(currentMidiFile), programFor) > 0;
            if (needed && !editData((data) => {
                changed = setAllPrograms(data, programFor);
                return undefined;
            }, undefined, true)) {
                break;
            }
            // Sent to the coils at once (the program in effect is now the same everywhere on the channel)
            for (const channel of mixer?.getChannels() ?? []) {
                if (typeof channel === 'number') {
                    mixer.setProgramForChannel(channel, programFor(channel));
                }
            }
            toast(`All tracks use "${names[0]}"` + (drums >= 0 ? `, channel 10 "${names[drums]}"` : '') +
                (changed > 0 ? ` (${changed} program change${changed === 1 ? '' : 's'} of the file changed too; ` +
                    'Undo takes them back)' : ''));
            break;
        }
        case 'sustainOff':
            setSongSustainOff(media_state.settingsKey, request.channel, request.off);
            if (request.off) {
                // A pedal that is down now would hold the notes
                await playMidiMessage(buildControllerMessage(SUSTAIN_CC, 0, request.channel));
            }
            break;
        case 'panRange': {
            const {channel} = request;
            let written = 0;
            editData((data) => {
                written = replacePanRange(data, channel, msToTick(request.fromMs), msToTick(request.toMs),
                    request.points.map((p) => ({pan: p.pan, tick: msToTick(p.ms)})));
                return undefined;
            });
            if (written > 0) {
                // The file's pans play now, not a fixed pan of the knob
                getMixer()?.clearPanOverride(channel, filePanAt(channel, media_state.positionMs ?? 0));
            }
            break;
        }
        case 'panRecord':
            setPanRecordArmed(request.channel, request.on);
            break;
        case 'undo':
            lastMerge = undefined;
            if (media_state.state !== PlayerActivity.idle) {
                toast('Stop the song first to undo track edits', ToastSeverity.warning);
            } else if (!undoMidiEdit()) {
                toast('Nothing to undo');
            }
            break;
        case 'redo':
            lastMerge = undefined;
            if (media_state.state !== PlayerActivity.idle) {
                toast('Stop the song first to redo track edits', ToastSeverity.warning);
            } else if (!redoMidiEdit()) {
                toast('Nothing to redo');
            }
            break;
        case 'save': {
            lastMerge = undefined;
            const song = currentSongForSaving();
            if (song) {
                await writeMidiSettings(song);
                toast(`Saved ${song.name}`);
            }
            break;
        }
        case 'saveAs':
            lastMerge = undefined;
            await saveAs();
            break;
    }
    sendEditState();
}

export function registerMidiEditIPC(ipc: MainIPC) {
    processIPC = ipc;
    ipc.on(IPC_CONSTANTS_TO_MAIN.midiEdit, (request: MidiEditRequest) => {
        handle(request).catch((e) => {
            console.error('Track tools', e);
            toast(`Failed: ${e?.message || e}`, ToastSeverity.error);
        });
    });
    // Settings changes come from many places: the state is checked regularly (sent only when it changed)
    setInterval(sendEditState, STATE_CHECK_MS);
    // Recorded pan goes into the file once the song is stopped
    setInterval(writeRecordedPan, PAN_WRITE_CHECK_MS);
}
