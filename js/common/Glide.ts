/**
 * Glide time (portamento time, MIDI CC 5) of a track. The UD3 glides only in VMS note ranges with "Glide" ticked; its
 * time is CC × 1000 / 127 ms with integer math (0 = no glide, 127 = 1 s). Firmware without portamento ignores CC 5.
 */
export const GLIDE_CC_KEY = 5;
export const GLIDE_CC_MAX = 127;
const GLIDE_MAX_MS = 1000;

/** The glide time the UD3 uses for a CC 5 value, in ms */
export function glideMs(cc: number) {
    return Math.trunc(Math.max(0, Math.min(GLIDE_CC_MAX, Math.round(cc))) * GLIDE_MAX_MS / GLIDE_CC_MAX);
}

/** "Off", "503 ms" or "1 s" (at most 7 characters, fits the X-Touch LCD) */
export function formatGlide(cc: number) {
    const ms = glideMs(cc);
    return ms === 0 ? 'Off' : ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`;
}
