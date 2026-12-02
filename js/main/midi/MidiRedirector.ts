import {MidiEvent} from "midi-file";
import {ChannelID} from "../../common/IPCConstantsToRenderer";
import {forEachCoilAsync, getMixer} from "../connection/connection";
import {media_state} from "../media/media_player";
import {sendPan, sendProgramChange, sendVolume, setExternalVolume} from "./MidiComms";
import {PAN_CC_KEY, VOLUME_CC_KEY} from "./MidiMessages";
import {isStartProgramChange} from "./MidiPlayer";
import {getUIConfig} from "../UIConfigHandler";

/**
 * The program change at the start of a song is replaced by the track's preset dropdown; later ones in the file play as
 * they are (they show on the track's lane and can be edited with the track tools).
 */
async function maybeRedirectProgramChange(event: MidiEvent & {type: 'programChange'}): Promise<boolean> {
    // Live mode: a program chosen for the channel replaces the input's ("externally selected": the input's plays)
    if (!media_state.live && !isStartProgramChange(event)) {
        return false;
    }
    const channel = event.channel;
    const programOverride = getMixer()?.getProgramFor(channel);
    if (programOverride === undefined && event.programNumber >= getUIConfig().syncedConfig.midiPrograms.length) {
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
    } else {
        return false;
    }
}
