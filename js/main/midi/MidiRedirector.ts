import {MidiEvent} from "midi-file";
import {ChannelID} from "../../common/IPCConstantsToRenderer";
import {forEachCoilAsync, getMixer, isMulticoil} from "../connection/connection";
import {sendPan, sendProgramChange, sendVolume} from "./MidiComms";
import {PAN_CC_KEY, VOLUME_CC_KEY} from "./MidiMessages";

async function maybeRedirectProgramChange(channel: ChannelID): Promise<boolean> {
    const programOverride = getMixer()?.getProgramFor(channel);
    if (isMulticoil() && programOverride !== undefined) {
        await sendProgramChange(channel, programOverride);
        return true;
    } else {
        return false;
    }
}

// TODO always send volume at start of song?
async function redirectVolumeChange(channel: ChannelID): Promise<boolean> {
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
        return maybeRedirectProgramChange(event.channel);
    } else if (event.type === 'controller' && event.controllerType === PAN_CC_KEY) {
        return maybeRedirectPan(event.channel);
    } else if (event.type === 'controller' && event.controllerType === VOLUME_CC_KEY) {
        return redirectVolumeChange(event.channel);
    } else {
        return false;
    }
}
