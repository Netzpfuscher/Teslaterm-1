/**
 * Glide time (portamento time, MIDI CC 5) of a track. The UD3 glides only in VMS note ranges with "Glide" ticked; its
 * time is CC × porta_max / 127 ms with integer math (0 = no glide, 127 = the coil's max glide time, the UD3 setting
 * porta_max: 300 ms unless changed). A time under GLIDE_MIN_MS is no glide (like CC 0). Firmware without portamento
 * ignores CC 5.
 */
export const GLIDE_CC_KEY = 5;
export const GLIDE_CC_MAX = 127;
// The UD3 setting with the glide time at CC 5 = 127 (ms), and what Teslaterm assumes while it doesn't know it
export const GLIDE_MAX_OPTION = 'porta_max';
export const DEFAULT_GLIDE_MAX_MS = 300;
// Shorter glide times are no glide: the UD3 treats them like CC 0 (at porta_max 300: CC 0..4)
export const GLIDE_MIN_MS = 10;

/** The glide time the UD3 uses for a CC 5 value, in ms; 0 = no glide (`maxMs`: the coil's porta_max) */
export function glideMs(cc: number, maxMs: number = DEFAULT_GLIDE_MAX_MS) {
    const value = Math.max(0, Math.min(GLIDE_CC_MAX, Math.round(cc)));
    const ms = Math.trunc(value * Math.max(0, Math.round(maxMs)) / GLIDE_CC_MAX);
    return ms < GLIDE_MIN_MS ? 0 : ms;
}

/** "Off" (also for times under GLIDE_MIN_MS), "151 ms" or "2 s" (at most 7 characters, fits the X-Touch LCD) */
export function formatGlide(cc: number, maxMs: number = DEFAULT_GLIDE_MAX_MS) {
    const ms = glideMs(cc, maxMs);
    return ms === 0 ? 'Off' : ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`;
}

/** A coil's max glide time from its porta_max setting; the default if it doesn't have one (or it isn't known yet) */
export function glideMaxOrDefault(maxMs: number | null | undefined) {
    return typeof maxMs === 'number' && Number.isFinite(maxMs) && maxMs > 0 ? maxMs : DEFAULT_GLIDE_MAX_MS;
}
