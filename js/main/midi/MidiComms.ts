import {MidiEvent} from "midi-file";
import {CoilID} from "../../common/constants";
import {ChannelID} from "../../common/IPCConstantsToRenderer";
import {PlayerActivity} from "../../common/MediaTypes";
import {forEachCoilAsync, getConnectionState, getMixer, isMulticoil} from "../connection/connection";
import {Connected} from "../connection/state/Connected";
import {ipcs} from "../ipc/IPCProvider";
import {checkTransientDisabled, media_state} from "../media/media_player";
import * as scripting from "../scripting";
import {getUIConfig} from "../UIConfigHandler";
import {currentMidiFile, currentTempoMap} from "./midi_file";
import {isSustainOff} from "./MidiEdits";
import {
    ALL_SOUND_OFF_CC_KEY, buildControllerMessage, eventToWireBytes, PAN_CC_KEY, VOLUME_CC_KEY,
} from "./MidiMessages";
import {MidiPlayer} from "./MidiPlayer";
import {routeMidiForPreview} from "../preview/PreviewState";
import {maybeRedirectEvent} from "./MidiRedirector";
import {clearMidiLevels, onMidiEvent} from "../media/mixer/ChannelLevels";

export let activeMidiPlayer: MidiPlayer;

const SUSTAIN_CC = 64;

/** The track state (volumes incl. mute / solo, pan, program) again: the MIDI panic on stop / pause reset it */
async function resendTrackState() {
    await getMixer()?.resendChannelState().catch((e) => console.error('Sending the track state', e));
}

export async function startCurrentMidiFile() {
    const startAt = media_state.takeStartPosition();
    await resendTrackState();
    activeMidiPlayer = new MidiPlayer(
        currentMidiFile,
        currentTempoMap,
        startAt === 0 && isMulticoil() && getUIConfig().syncedConfig.showmodeOptions.skipInitialSilence,
        (ev) => processMidiFromPlayer(ev).catch(err => console.error("playing MIDI", err)),
        // Only when the song reached its end: the playlist may load or play the next one
        () => {
            if (media_state.state === PlayerActivity.playing) {
                media_state.finishSong();
            }
        },
    );
    activeMidiPlayer.start();
    if (startAt > 0) {
        activeMidiPlayer.seek(startAt);
    }
    ipcs.misc.updateMediaInfo();
}

/** Pause, resume and seek of the MIDI player (PlayerState's MediaControls) */
export const midiControls = {
    pause: () => {
        activeMidiPlayer?.pause();
        stopMidiOutput();
    },
    position: () => activeMidiPlayer?.positionMs() ?? 0,
    resume: () => {
        const player = activeMidiPlayer;
        void resendTrackState().then(() => {
            if (player === activeMidiPlayer) {
                player?.resume();
            }
        });
    },
    seek: (ms: number) => {
        // Notes that were on would hang otherwise; the panic also resets the track state, so that is sent again
        // before the player sends the file's channel state at the new position
        stopMidiOutput();
        if (activeMidiPlayer?.isPlaying()) {
            const player = activeMidiPlayer;
            player.pause();
            void resendTrackState().then(() => {
                if (player === activeMidiPlayer) {
                    player.seek(ms);
                    player.resume();
                }
            });
        } else {
            activeMidiPlayer?.seek(ms);
        }
    },
};

export function stopMidiFile() {
    if (!activeMidiPlayer) {
        return;
    }
    activeMidiPlayer.stop();
    stopMidiOutput();
    scripting.onMediaStopped();
    activeMidiPlayer = undefined;
}

export function stopMidiOutput() {
    clearMidiLevels();
    playMidiMessage(buildControllerMessage(ALL_SOUND_OFF_CC_KEY, 0, 0))
        .catch(err => console.error("Stopping MIDI output", err));
}

// The renderer interpolates the position between updates, so a few per second are enough
let lastMediaUpdate = 0;

async function processMidiFromPlayer(event: MidiEvent) {
    await playMidiEvent(event);
    if (!activeMidiPlayer) {
        return;
    }
    media_state.progress = 100 * activeMidiPlayer.estimatePlayedFraction();
    if (Date.now() - lastMediaUpdate > 250) {
        lastMediaUpdate = Date.now();
        ipcs.misc.updateMediaInfo();
    }
}

export function sendProgramChange(voice: ChannelID, program: number) {
    return playMidiMessage({
        channel: voice,
        deltaTime: 0,
        programNumber: program,
        type: 'programChange',
    });
}

/** Pan (CC 10) to all coils; the UD3 maps it against its stereo position (see the firmware to-do list) */
export function sendPan(voice: ChannelID, pan: number) {
    return playMidiMessage(buildControllerMessage(PAN_CC_KEY, Math.round(pan), voice));
}

export function sendVolume(coil: CoilID, voice: ChannelID, volumePercent: number) {
    return playMidiMessage(
        buildControllerMessage(VOLUME_CC_KEY, volumePercent * 127 / 100, voice), coil,
    );
}

// Standard view: every track plays this VMS program, program changes from the file are ignored
let forcedProgram: number | undefined;

export function getForcedProgram() {
    return forcedProgram;
}

export function setForcedProgram(program: number | undefined) {
    forcedProgram = program;
}

export async function playMidiEvent(event: MidiEvent) {
    onMidiEvent(event);
    // Track tools: "sustain off" for this channel (a song setting)
    if (event.type === 'controller' && event.controllerType === SUSTAIN_CC && isSustainOff(event.channel)) {
        return;
    }
    if (event.type === 'programChange' && forcedProgram !== undefined) {
        event = {...event, programNumber: forcedProgram};
    }
    if (!await maybeRedirectEvent(event)) {
        await playMidiMessage(event);
    }
}

async function playMidiDataOn(coil: CoilID, data: number[] | Uint8Array) {
    // A coil in preview plays on the PC instead (main/preview/PreviewRouter.ts)
    if (!routeMidiForPreview(coil, data)) {
        return;
    }
    await sendMidiToRealCoil(coil, data);
}

/** MIDI to the coil itself, past the preview routing */
export async function sendMidiToRealCoil(coil: CoilID, data: number[] | Uint8Array) {
    await checkTransientDisabled(coil);
    const connectionState = getConnectionState(coil);
    if (connectionState instanceof Connected) {
        await connectionState.sendMIDI(Buffer.from(data));
    }
}

export async function playMidiMessage(message: MidiEvent, coil?: CoilID) {
    const data = eventToWireBytes(message);
    if (data !== undefined) {
        if (coil !== undefined) {
            await playMidiDataOn(coil, data);
        } else {
            await playMidiData(data);
        }
    }
}

export async function playMidiData(data: number[] | Uint8Array) {
    await forEachCoilAsync(async (coil) => playMidiDataOn(coil, data));
}
