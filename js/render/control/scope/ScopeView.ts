import {NUM_VERTICAL_DIVS, TraceConfig} from "./Trace";

/*
 * Zoom and scroll of the scope picture. Positions in time are counted in samples from the newest sample ("from
 * right"); the view maps them to pixels. The default view is one sample per pixel with the newest sample at the right
 * edge, and each channel's own scale (all divisions from its minimum to its maximum). `history` is the number of samples
 * in the memory (ScopeMemory.ts): the picture can be zoomed out and scrolled back as far as that.
 */
export interface ScopeView {
    // Samples per pixel: < 1 zoomed in, > 1 zoomed out
    samplesPerPixel: number;
    // Samples between the newest sample and the right edge (scrolled back in time)
    panSamples: number;
}

export const DEFAULT_VIEW: ScopeView = {panSamples: 0, samplesPerPixel: 1};

export const MIN_SAMPLES_PER_PIXEL = 1 / 20;

export function isDefaultView(view: ScopeView) {
    return view.samplesPerPixel === 1 && view.panSamples === 0;
}

export function sampleToX(fromRight: number, width: number, view: ScopeView) {
    return width - (fromRight - view.panSamples) / view.samplesPerPixel;
}

export function xToSample(x: number, width: number, view: ScopeView) {
    return (width - x) * view.samplesPerPixel + view.panSamples;
}

/*
 * Vertical: each channel has its own scale (units per division) and offset (the value at the bottom edge of the
 * screen), in its TraceConfig (perDiv, visualOffset); the defaults show its full range over the 8 divisions.
 */

/** y pixel of a value of a channel */
export function valueToY(config: TraceConfig, value: number, height: number) {
    return height - (value - config.visualOffset) / config.perDiv * height / NUM_VERTICAL_DIVS;
}

export function yToValue(config: TraceConfig, y: number, height: number) {
    return (height - y) / height * NUM_VERTICAL_DIVS * config.perDiv + config.visualOffset;
}

export interface ChannelScale {
    perDiv: number;
    offset: number;
}

/** Scale steps of a bench scope: 1, 2, 5 times a power of ten */
export function nextScaleStep(perDiv: number, direction: 1 | -1) {
    const exponent = Math.floor(Math.log10(perDiv));
    const candidates: number[] = [];
    for (let e = exponent - 1; e <= exponent + 1; ++e) {
        for (const m of [1, 2, 5]) {
            candidates.push(m * Math.pow(10, e));
        }
    }
    const tolerance = perDiv * 1e-6;
    return direction > 0 ? candidates.find((c) => c > perDiv + tolerance) :
        [...candidates].reverse().find((c) => c < perDiv - tolerance);
}

/**
 * New scale of a channel, keeping the value at height `y` (default: the middle of the screen, as bench scopes expand
 * about the centre) where it is
 */
export function rescaleChannel(config: TraceConfig, perDiv: number, height: number, y: number = height / 2): ChannelScale {
    const anchor = yToValue(config, y, height);
    const offset = anchor - (height - y) / height * NUM_VERTICAL_DIVS * perDiv;
    return {offset, perDiv};
}

/** Moves a channel by dy pixels (negative: up) */
export function moveChannel(config: TraceConfig, dy: number, height: number): ChannelScale {
    return {offset: config.visualOffset + dy / height * NUM_VERTICAL_DIVS * config.perDiv, perDiv: config.perDiv};
}

function clampView(view: ScopeView, width: number, history: number): ScopeView {
    const maxSpp = Math.max(1, history / Math.max(1, width));
    const samplesPerPixel = Math.max(MIN_SAMPLES_PER_PIXEL, Math.min(maxSpp, view.samplesPerPixel));
    // Not further back than the oldest sample that is kept
    const maxPan = Math.max(0, history - width * samplesPerPixel);
    const panSamples = Math.max(0, Math.min(maxPan, view.panSamples));
    // Close to the default: snap to it, so "back to default" is exact after zooming in and out again
    const snap = (value: number, target: number) => Math.abs(value - target) < 1e-6 ? target : value;
    return {
        panSamples: panSamples < 0.5 ? 0 : panSamples,
        samplesPerPixel: snap(samplesPerPixel, 1),
    };
}

/** Time zoom by a factor (> 1: zoom out), keeping the sample under x where it is */
export function zoomTime(view: ScopeView, factor: number, x: number, width: number, history: number): ScopeView {
    const anchor = xToSample(x, width, view);
    const samplesPerPixel = view.samplesPerPixel * factor;
    // Zooming back out to one sample per pixel or more: snap to exactly 1 on the way
    const crossesOne = (view.samplesPerPixel - 1) * (samplesPerPixel - 1) < 0;
    const spp = crossesOne ? 1 : samplesPerPixel;
    return clampView({...view, panSamples: anchor - (width - x) * spp, samplesPerPixel: spp}, width, history);
}

/** Moves the picture in time by pixels (positive dx: older samples come into view) */
export function panBy(view: ScopeView, dx: number, width: number, history: number): ScopeView {
    return clampView({...view, panSamples: view.panSamples + dx * view.samplesPerPixel}, width, history);
}

export function withClampedView(view: ScopeView, width: number, history: number) {
    return clampView(view, width, history);
}

/** Moves the picture so the sample `fromRight` is in the middle of the screen */
export function centreOn(view: ScopeView, fromRight: number, width: number, history: number): ScopeView {
    return clampView({...view, panSamples: fromRight - width * view.samplesPerPixel / 2}, width, history);
}
