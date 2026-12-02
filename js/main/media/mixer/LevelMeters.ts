import {CoilID} from "../../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../../common/IPCConstantsToRenderer";
import {PlayerActivity} from "../../../common/MediaTypes";
import {VolumeChannel} from "../../../common/MixerTypes";
import {LevelMeterState} from "../../../common/SurfaceTypes";
import {getCoils} from "../../connection/connection";
import {ipcs, processIPC} from "../../ipc/IPCProvider";
import {isCoilInPreview, isCoilSimulated} from "../../preview/PreviewState";
import {isSID, media_state} from "../media_player";
import {channelLevel} from "./ChannelLevels";

/*
 * The level meters of the X-Touch and of the mixer on the screen (0..1):
 * - coils: the primary current (telemetry gauge "Primary", relative to its range) averaged over the last 0.34 s. A coil
 *   in preview (or simulated) doesn't fire: it shows the audio level of its twin's output instead (mean magnitude,
 *   linear, so it follows how much the coil fires; same averaging).
 * - tracks: how loud the track plays now (ChannelLevels.ts), only while playing.
 * Sampled every 50 ms; the screen gets them only when they changed.
 */

const SAMPLE_MS = 50;
const CURRENT_AVERAGE_MS = 340;
// A twin level older than this is stale (the twin stopped reporting)
const TWIN_LEVEL_MAX_AGE_MS = 300;
// Levels for the screen are rounded to this many steps (more than the meters have segments)
const SCREEN_STEPS = 48;
const MIDI_CHANNELS = 16;
const SID_TRACKS: VolumeChannel[] = [0, 1, 2, 'sidSpecial'];

const twinLevels = new Map<CoilID, {level: number, at: number}>();
const coilSamples = new Map<CoilID, Array<{at: number, level: number}>>();
let sentToScreen = '';

function instantCoilLevel(coil: CoilID, now: number) {
    if (isCoilInPreview(coil) || isCoilSimulated(coil)) {
        const twin = twinLevels.get(coil);
        return twin && now - twin.at < TWIN_LEVEL_MAX_AGE_MS ? twin.level : 0;
    }
    const gauge = ipcs.meters(coil)?.findValue('Primary', 'Primary current');
    return gauge && gauge.max > gauge.min ? (gauge.value - gauge.min) / (gauge.max - gauge.min) : 0;
}

function sample() {
    const now = Date.now();
    for (const coil of getCoils()) {
        const samples = coilSamples.get(coil) ?? [];
        samples.push({at: now, level: Math.max(0, Math.min(1, instantCoilLevel(coil, now)))});
        while (samples.length > 0 && samples[0].at < now - CURRENT_AVERAGE_MS) {
            samples.shift();
        }
        coilSamples.set(coil, samples);
    }
    sendToScreen();
}

/** A coil's level: its primary current (or emulated level) averaged over the last 0.34 s */
export function coilLevel(coil: CoilID) {
    const samples = coilSamples.get(coil);
    return samples && samples.length > 0 ? samples.reduce((sum, s) => sum + s.level, 0) / samples.length : 0;
}

/** How loud a track of the song plays now (0 unless playing) */
export function trackLevel(channel: VolumeChannel) {
    if (media_state.live) {
        return channelLevel(channel, false);
    }
    return media_state.state === PlayerActivity.playing ? channelLevel(channel, isSID(media_state.type)) : 0;
}

function sendToScreen() {
    const round = (level: number) => Math.round(Math.max(0, Math.min(1, level)) * SCREEN_STEPS) / SCREEN_STEPS;
    const state: LevelMeterState = {coils: {}, tracks: {}};
    for (const coil of getCoils()) {
        const level = round(coilLevel(coil));
        if (level > 0) {
            state.coils[coil] = level;
        }
    }
    if (media_state.state === PlayerActivity.playing || media_state.live) {
        const tracks = isSID(media_state.type) && !media_state.live ? SID_TRACKS : [...Array(MIDI_CHANNELS).keys()];
        for (const track of tracks) {
            const level = round(trackLevel(track));
            if (level > 0) {
                state.tracks[String(track)] = level;
            }
        }
    }
    const asString = JSON.stringify(state);
    if (asString !== sentToScreen) {
        sentToScreen = asString;
        processIPC.send(IPC_CONSTANTS_TO_RENDERER.levelMeters, state);
    }
}

export function initLevelMeters() {
    processIPC.on(IPC_CONSTANTS_TO_MAIN.preview.twinLevels, (levels) => {
        const now = Date.now();
        for (const [coil, level] of levels) {
            twinLevels.set(coil, {at: now, level});
        }
    });
    setInterval(sample, SAMPLE_MS);
}
