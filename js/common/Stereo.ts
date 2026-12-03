/*
 * Stereo placement of a coil (like the MidiStick's Stickfigurator, and the UD3 firmware's
 * MidiProcessor_updateStereoVolume): a note's MIDI pan (CC 10) plays at full volume within ±width of the coil's
 * position, and falls off linearly outside that by `slope` (volume steps of 1/127 per pan step, the firmware's MIDI
 * volume range). Position and width are in pan units (0..127, as CC 10 sends them).
 *
 * Teslaterm keeps them per coil (by UD3 name). A UD3 that has the settings stereo_pos, stereo_width and stereo_slope
 * gets them sent after connecting and whenever they are saved (main/connection/StereoSync.ts); older firmware plays
 * every pan at full volume.
 */

export interface StereoSettings {
    // 1 = left, 64 = centre, 127 = right: 63 steps to each side (MIDI pan 0 and 1 are both hard left)
    position: number;
    // Half width of the full-volume range, in pan steps
    width: number;
    // Fall-off outside that range, 1..127 (127: the volume drops to 0 within one pan step)
    slope: number;
}

// Every pan plays at full volume (the values the firmware had fixed before it had the settings)
export const DEFAULT_STEREO: StereoSettings = {position: 64, slope: 127, width: 127};

// The firmware's MIDI volume range (MIDI_VOLUME_MAX)
export const STEREO_VOLUME_MAX = 127;
const VOLUME_MAX = STEREO_VOLUME_MAX;
// Range of the position: symmetric around the centre
export const STEREO_POSITION_MIN = 1;
export const STEREO_POSITION_MAX = 127;

/** Volume factor (0..1) of a note with this pan on a coil with these settings */
export function stereoGain(pan: number, settings: StereoSettings): number {
    const distance = Math.abs(pan - settings.position);
    if (distance <= settings.width) {
        return 1;
    }
    const slope = Math.max(1, settings.slope);
    return Math.max(0, VOLUME_MAX - (distance - settings.width) * slope) / VOLUME_MAX;
}

export function withStereoDefaults(partial: Partial<StereoSettings> | undefined): StereoSettings {
    const stereo = {...DEFAULT_STEREO, ...(partial || {})};
    // Saved before the range was the firmware's (up to 255 then): above 127 it means the same (a hard edge). A position
    // of 0 (saved before the range was symmetric) is hard left too
    return {
        ...stereo,
        position: Math.max(STEREO_POSITION_MIN, Math.min(STEREO_POSITION_MAX, stereo.position)),
        slope: Math.max(1, Math.min(VOLUME_MAX, stereo.slope)),
    };
}
