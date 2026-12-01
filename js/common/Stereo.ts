/*
 * Stereo placement of a coil (like the MidiStick's Stickfigurator, and the UD3 firmware's
 * MidiProcessor_updateStereoVolume, which still uses fixed values): a note's MIDI pan (CC 10) plays at full volume
 * within ±width of the coil's position, and falls off linearly outside that by `slope` (volume steps of 1/255 per pan
 * step). Position and width are in pan units (0..127, as CC 10 sends them).
 */

export interface StereoSettings {
    // 0 = left, 64 = centre, 127 = right
    position: number;
    // Half width of the full-volume range, in pan steps
    width: number;
    // Fall-off outside that range, 1..255 (255: the volume drops to 0 within one pan step)
    slope: number;
}

// The firmware's current fixed values: every pan plays at full volume
export const DEFAULT_STEREO: StereoSettings = {position: 64, slope: 255, width: 127};

const VOLUME_MAX = 255;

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
    return {...DEFAULT_STEREO, ...(partial || {})};
}
