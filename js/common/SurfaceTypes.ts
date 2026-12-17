import {CoilID} from "./constants";

/*
 * The control surface (Behringer X-Touch, main/media/mixer/xtouch) and the screen: mute, solo and preview of coils and
 * tracks are screen state, so the surface asks the screen to toggle them and the screen reports them back.
 */

// The X-Touch's scribble strip backlights
export type SurfaceColor = 'off' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white';

export interface SurfaceStripStatus {
    // Muted by hand (not by another strip's solo)
    muted: boolean;
    solo: boolean;
    // Coil: plays on the PC instead of firing (or simulated); track: listened to on the PC
    preview: boolean;
}

export interface SurfaceCoilStatus extends SurfaceStripStatus {
    name: string;
    // Short state for the display (at most 7 characters) and its colour, like the status on the screen
    state: string;
    color: SurfaceColor;
    // Killed or a fault: the LCD blinks in its colour (hot stays solid)
    blink?: boolean;
    // The screen's Ontime / Duty fader of this coil is disabled (offline and not simulated): the surface leaves it too
    faderDisabled?: boolean;
}

/**
 * Level meters (X-Touch and the mixer on the screen), 0..1. Coils: primary current averaged over 0.34 s (the audio level
 * of the preview for coils in preview); tracks: how loud the track plays now (main/media/mixer/LevelMeters.ts).
 */
export interface LevelMeterState {
    coils: {[coil: number]: number};
    // By track (channel) id as a string
    tracks: {[track: string]: number};
}

export interface SurfaceStatus {
    coils: {[coil: number]: SurfaceCoilStatus};
    // By track (channel) id as a string
    tracks: {[track: string]: SurfaceStripStatus};
    // TR mode: TR runs on some coil (or its preview)
    trRunning?: boolean;
}

export type SurfaceToggle = 'mute' | 'solo' | 'preview';

export type SurfaceAction =
    {kind: 'toggle', what: SurfaceToggle, coil: CoilID} |
    {kind: 'toggle', what: SurfaceToggle, track: string} |
    // Jog wheel without scrub: scroll the song view (ticks, positive = later)
    {kind: 'scroll', ticks: number} |
    // Jog wheel while Scrub is held: zoom the song view (ticks, positive = in)
    {kind: 'zoom', ticks: number} |
    // The Flip key
    {kind: 'flip'} |
    // TR mode: Play starts / stops TR on the selected coils, Stop stops it
    {kind: 'tr', run: 'toggle' | 'stop'} |
    // TR mode: burst mode on / off (the Cycle key)
    {kind: 'burst'};
