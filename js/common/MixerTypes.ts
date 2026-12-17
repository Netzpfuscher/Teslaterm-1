import {CoilID} from "./constants";
import {ChannelID} from "./IPCConstantsToRenderer";

export type VolumeChannel = ChannelID | 'sidSpecial';

export interface VolumeKey {
    coil?: CoilID;
    channel?: VolumeChannel;
}

// What happens when a song from the playlist finishes
export type EndOfSongMode = 'none' | 'load' | 'play';

export interface TrackInfo {
    id: VolumeChannel;
    name: string;
    // Index into the program list (VMS presets), only for MIDI
    program?: number;
    // Pan as MIDI CC 10 value (0..127, 64 = centre), only for MIDI
    pan?: number;
    // Glide time at the start of the song as MIDI CC 5 value (0..127, 0 = off), only for MIDI: the track's setting,
    // else the file's
    glide?: number;
    // The track's own volume (applies to all coils)
    volume: VolumeSetting;
    // Per coil: muted = the track does not play on that coil
    perCoil: {[coil: number]: VolumeSetting};
}

/** Everything the playback screen needs to show the volumes of coils and tracks */
export interface MixerSnapshot {
    master: VolumeSetting;
    coils: {[coil: number]: VolumeSetting};
    tracks: TrackInfo[];
    // Counts the songs whose mixer settings were applied completely: the screen takes a song's track mutes from the
    // snapshot this changes in (an earlier one can still hold the previous song's tracks)
    songLoad?: number;
}

export type MixerLayer = CoilID | 'coilMaster' | 'voiceMaster';

export const DEFAULT_MIXER_LAYER = 'coilMaster';

export interface VolumeSetting {
    muted: boolean;
    volumePercent: number;
}

export type VolumeUpdate = Partial<VolumeSetting>;

export const DEFAULT_VOLUME: VolumeSetting = {muted: false, volumePercent: 100};

export interface FaderData {
    key: VolumeKey;
    volume: VolumeSetting;
    title: string;
    programID?: number;
    muteSuffix?: string;
}

export interface AllFaders {
    specificFaders: Array<FaderData | undefined>;
    masterVolumePercent: number;
}
