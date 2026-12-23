import {CoilID} from "../../common/constants";
import {glideMaxOrDefault, GLIDE_MAX_OPTION} from "../../common/Glide";
import {ChannelID, getToRenderIPCPerCoil, UD3ConfigOption} from "../../common/IPCConstantsToRenderer";
import {processIPC} from "../ipc/IPCProvider";
import {getCoils, getMixer} from "./connection";

/*
 * The max glide time of each coil: the UD3 setting porta_max (ms at MIDI CC 5 = 127). Read from every config the UD3
 * sends (connect, settings dialog, quick settings ...) and when Teslaterm sets it. Kept after a disconnect (the PC
 * preview of an offline coil glides the same). Not known, or a UD3 without the setting: the default (300 ms).
 */

// porta_max per coil; null: the coil's UD3 has no such setting
const glideMaxByCoil = new Map<CoilID, number | null>();

function send(coil: CoilID) {
    processIPC?.send(getToRenderIPCPerCoil(coil).glideMax, glideMaxByCoil.get(coil) ?? null);
}

/** A complete config from the coil's UD3 (config_get) */
export function glideMaxFromConfig(coil: CoilID, config: UD3ConfigOption[]) {
    const option = config.find((o) => o.name === GLIDE_MAX_OPTION);
    const value = option ? Number.parseFloat(option.current) : NaN;
    const known = Number.isFinite(value) ? value : null;
    if (glideMaxByCoil.get(coil) !== known) {
        glideMaxByCoil.set(coil, known);
        send(coil);
        // The X-Touch shows the new times
        getMixer()?.updatePhysicalMixer();
    }
}

/** Teslaterm set porta_max on the coil (settings dialog) */
export function glideMaxSet(coil: CoilID, value: string) {
    const ms = Number.parseFloat(value);
    if (Number.isFinite(ms) && glideMaxByCoil.get(coil) !== ms) {
        glideMaxByCoil.set(coil, ms);
        send(coil);
        getMixer()?.updatePhysicalMixer();
    }
}

/** For a window that (re)loads */
export function sendGlideMaxSync(coil: CoilID) {
    if (glideMaxByCoil.has(coil)) {
        send(coil);
    }
}

/** The coil's max glide time in ms (the default if not known) */
export function getGlideMax(coil: CoilID | undefined) {
    return glideMaxOrDefault(coil === undefined ? undefined : glideMaxByCoil.get(coil));
}

/**
 * The max glide time a track's glide is shown with: that of the given coil (the tracks of one coil), else of the
 * first coil the track plays on whose UD3 has portamento (like the glide fader in the track menu)
 */
export function glideMaxForTrack(channel: ChannelID, coil?: CoilID) {
    if (coil !== undefined) {
        return getGlideMax(coil);
    }
    const mixer = getMixer();
    const coils = [...getCoils()];
    const playing = coils.filter((c) => mixer?.isRoutedTo(c, channel) ?? true);
    const candidates = playing.length > 0 ? playing : coils;
    return getGlideMax(candidates.find((c) => glideMaxByCoil.get(c) !== null) ?? candidates[0]);
}
