import {MidiEvent} from "midi-file";
import {CoilID} from "../../common/constants";
import {ChannelID} from "../../common/IPCConstantsToRenderer";
import {PlayerActivity} from "../../common/MediaTypes";
import {forEachCoil, forEachCoilAsync, getConnectionState, getMixer, isMulticoil} from "../connection/connection";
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
import {GLIDE_CC_KEY} from "../../common/Glide";
import {routeMidiForPreview} from "../preview/PreviewState";
import {maybeRedirectEvent} from "./MidiRedirector";
import {clearMidiLevels, onMidiEvent} from "../media/mixer/ChannelLevels";

export let activeMidiPlayer: MidiPlayer;

const SUSTAIN_CC = 64;

/** The track state (volumes incl. mute / solo, pan, program, glide) again: the MIDI panic on stop / pause reset it */
async function resendTrackState(atMs?: number) {
    await getMixer()?.resendChannelState(atMs).catch((e) => console.error('Sending the track state', e));
}

export async function startCurrentMidiFile() {
    const startAt = media_state.takeStartPosition();
    await resendTrackState(startAt);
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
            void resendTrackState(ms).then(() => {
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

/** Glide time (CC 5) to all coils; only VMS note ranges with "Glide" ticked use it */
export function sendGlide(voice: ChannelID, cc: number) {
    return playMidiMessage(buildControllerMessage(GLIDE_CC_KEY, Math.round(cc), voice));
}

// Live mode: the volume (CC 7) the input sent last per channel, 0..1; the faders scale it
const externalVolumes = new Map<ChannelID, number>();

export function setExternalVolume(channel: ChannelID, fraction: number) {
    externalVolumes.set(channel, Math.max(0, Math.min(1, fraction)));
}

export function sendVolume(coil: CoilID, voice: ChannelID, volumePercent: number) {
    const external = media_state.live ? externalVolumes.get(voice) ?? 1 : 1;
    return playMidiMessage(
        buildControllerMessage(VOLUME_CC_KEY, volumePercent * external * 127 / 100, voice), coil,
    );
}

/** Live mode ended: silence, and the input's volumes are forgotten */
export function liveInputStopped() {
    externalVolumes.clear();
    stopMidiOutput();
}

/**
 * MIDI from an input of this computer (renderer, Web MIDI): played in Live mode only, like a song's events (volume
 * scaled by the faders, forced programs, sustain off, level meters). System messages (clock, sysex ...) are dropped.
 */
export async function playLiveMidi(bytes: number[] | Uint8Array) {
    if (!media_state.live || bytes.length === 0) {
        return;
    }
    const status = bytes[0];
    const channel = status & 0x0f;
    const data1 = bytes[1] ?? 0;
    const data2 = bytes[2] ?? 0;
    let event: MidiEvent | undefined;
    switch (status & 0xf0) {
        case 0x80:
            event = {channel, deltaTime: 0, noteNumber: data1, type: 'noteOff', velocity: data2};
            break;
        case 0x90:
            event = {channel, deltaTime: 0, noteNumber: data1, type: 'noteOn', velocity: data2};
            break;
        case 0xa0:
            event = {amount: data2, channel, deltaTime: 0, noteNumber: data1, type: 'noteAftertouch'};
            break;
        case 0xb0:
            event = {channel, controllerType: data1, deltaTime: 0, type: 'controller', value: data2};
            break;
        case 0xc0:
            event = {channel, deltaTime: 0, programNumber: data1, type: 'programChange'};
            break;
        case 0xd0:
            event = {amount: data1, channel, deltaTime: 0, type: 'channelAftertouch'};
            break;
        case 0xe0:
            event = {channel, deltaTime: 0, type: 'pitchBend', value: ((data2 << 7) | data1) - 0x2000};
            break;
    }
    if (event) {
        await playMidiEvent(event);
        // Not waiting for the next tick (up to ~16 ms on Windows)
        forEachCoil((coil) => {
            const state = getConnectionState(coil);
            if (state instanceof Connected) {
                state.flushMIDI();
            }
        });
    }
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
    if (data === undefined) {
        return;
    }
    if (coil !== undefined) {
        await playMidiDataOn(coil, data);
        return;
    }
    const mixer = getMixer();
    if (message.type === 'noteOn' && message.velocity > 0 && mixer) {
        // A muted track (mute, solo, not routed to the coil, volume 0) doesn't start notes on that coil at all: its
        // volume 0 alone doesn't silence it with every firmware version and VMS note range ("Volume" option)
        await forEachCoilAsync(async (target) => {
            if (mixer.getVolumeMultiplier(target, message.channel) > 0) {
                await playMidiDataOn(target, data);
            }
        });
        return;
    }
    await playMidiData(data);
}

export async function playMidiData(data: number[] | Uint8Array) {
    await forEachCoilAsync(async (coil) => playMidiDataOn(coil, data));
}
