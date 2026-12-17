import {MidiEvent} from "midi-file";
import {ChannelID} from "../../common/IPCConstantsToRenderer";
import {GLIDE_CC_KEY} from "../../common/Glide";
import {forEachCoilAsync, getMixer} from "../connection/connection";
import {media_state} from "../media/media_player";
import {sendGlide, sendPan, sendProgramChange, sendVolume, setExternalVolume} from "./MidiComms";
import {PAN_CC_KEY, VOLUME_CC_KEY} from "./MidiMessages";
import {isSongStartEvent} from "./MidiPlayer";
import {getUIConfig} from "../UIConfigHandler";

/**
 * The program change at the start of a song is replaced by the track's preset dropdown; later ones in the file play as
 * they are (they show on the track's lane and can be edited with the track tools). A program beyond the loaded presets
 * plays the first preset (the default); the first play of such a song warns once (warnPresetProblemOnce).
 */
async function maybeRedirectProgramChange(event: MidiEvent & {type: 'programChange'}): Promise<boolean> {
    const channel = event.channel;
    const missing = event.programNumber >= getUIConfig().syncedConfig.midiPrograms.length;
    // Live mode: a program chosen for the channel replaces the input's ("externally selected": the input's plays)
    if (!media_state.live && !isSongStartEvent(event)) {
        if (missing) {
            await sendProgramChange(channel, 0);
            return true;
        }
        return false;
    }
    const programOverride = getMixer()?.getProgramFor(channel);
    if (programOverride === undefined && missing) {
        // A program beyond the loaded presets (file not prepared): the first preset plays
        await sendProgramChange(channel, 0);
        return true;
    }
    if (programOverride !== undefined) {
        await sendProgramChange(channel, programOverride);
        return true;
    } else {
        return false;
    }
}

/**
 * Glide time (CC 5), like the program: the one at the start of a song is replaced by the track's glide setting (if it
 * has one), later ones in the file play as they are (the glide fader shows and edits them). Live mode: a glide time
 * set for the channel replaces the input's.
 */
async function maybeRedirectGlide(event: MidiEvent & {type: 'controller'}): Promise<boolean> {
    if (!media_state.live && !isSongStartEvent(event)) {
        return false;
    }
    const glide = getMixer()?.getGlideFor(event.channel);
    if (glide === undefined) {
        return false;
    }
    await sendGlide(event.channel, glide);
    return true;
}

// TODO always send volume at start of song?
async function redirectVolumeChange(channel: ChannelID, value: number): Promise<boolean> {
    if (media_state.live) {
        // Live mode: the input's volume, scaled by the channel's faders
        setExternalVolume(channel, value / 127);
    }
    const mixer = getMixer();
    if (mixer) {
        await forEachCoilAsync(async (coil) => {
            const volume = mixer.getVolumeMultiplier(coil, channel);
            await sendVolume(coil, channel, volume * 100);
        });
        return true;
    } else {
        return false;
    }
}

// A pan the user set replaces the file's own pan changes
async function maybeRedirectPan(channel: ChannelID): Promise<boolean> {
    const pan = getMixer()?.getPanOverride(channel);
    if (pan !== undefined) {
        await sendPan(channel, pan);
        return true;
    }
    return false;
}

export async function maybeRedirectEvent(event: MidiEvent): Promise<boolean> {
    if (event.type === 'programChange') {
        return maybeRedirectProgramChange(event);
    } else if (event.type === 'controller' && event.controllerType === PAN_CC_KEY) {
        return maybeRedirectPan(event.channel);
    } else if (event.type === 'controller' && event.controllerType === VOLUME_CC_KEY) {
        return redirectVolumeChange(event.channel, event.value);
    } else if (event.type === 'controller' && event.controllerType === GLIDE_CC_KEY) {
        return maybeRedirectGlide(event);
    } else {
        return false;
    }
}
