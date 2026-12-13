import {TraceConfig} from "./Trace";

/*
 * The graticule: divisions of about DIVISION_PX pixels, an even number across and an even number down (so the centre
 * cross lies on a division line). A bigger screen shows more divisions; the scale per division (time and each
 * channel's units) stays as set when the window is resized.
 */
export const DIVISION_PX = 60;

/** Number of divisions along a screen edge of `px` pixels: even, at least 2 */
export function divisionsFor(px: number) {
    return Math.max(2, 2 * Math.round(px / (2 * DIVISION_PX)));
}

/*
 * Zoom and scroll of the scope picture. Positions in time are counted in samples from the newest sample ("from
 * right"); the view maps them to pixels. The default view has about one sample per pixel with the newest sample at the
 * right edge, and each channel's own scale. `history` is the number of samples in the memory (ScopeMemory.ts): the
 * picture can be zoomed out and scrolled back as far as that.
 */
export interface ScopeView {
    // Samples per division of the time axis (the timebase; unchanged when the window is resized)
    samplesPerDiv: number;
    // Samples between the newest sample and the right edge (scrolled back in time)
    panSamples: number;
}

const DEFAULT_SAMPLES_PER_DIV = DIVISION_PX;

export const DEFAULT_VIEW: ScopeView = {panSamples: 0, samplesPerDiv: DEFAULT_SAMPLES_PER_DIV};

const MIN_SAMPLES_PER_PIXEL = 1 / 20;

export function isDefaultView(view: ScopeView) {
    return view.samplesPerDiv === DEFAULT_SAMPLES_PER_DIV && view.panSamples === 0;
}

/** Samples per pixel at a screen width: < 1 zoomed in, > 1 zoomed out */
export function samplesPerPixel(view: ScopeView, width: number) {
    return view.samplesPerDiv * divisionsFor(width) / Math.max(1, width);
}

function samplesPerDivFor(spp: number, width: number) {
    return spp * Math.max(1, width) / divisionsFor(width);
}

export function sampleToX(fromRight: number, width: number, view: ScopeView) {
    return width - (fromRight - view.panSamples) / samplesPerPixel(view, width);
}

export function xToSample(x: number, width: number, view: ScopeView) {
    return (width - x) * samplesPerPixel(view, width) + view.panSamples;
}

/*
 * Vertical: each channel has its own scale (units per division) and offset (the value at the bottom edge of the
 * screen), in its TraceConfig (perDiv, visualOffset); the default scale spreads its range over 8 divisions.
 */

/** Height of one division in pixels */
function divisionHeight(height: number) {
    return height / divisionsFor(height);
}

/** y pixel of a value of a channel */
export function valueToY(config: TraceConfig, value: number, height: number) {
    return height - (value - config.visualOffset) / config.perDiv * divisionHeight(height);
}

export function yToValue(config: TraceConfig, y: number, height: number) {
    return (height - y) / divisionHeight(height) * config.perDiv + config.visualOffset;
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
 * New scale of a channel, keeping its zero (and so its zero tag) where it is on the screen, as bench scopes scale about
 * a channel's ground marker. The zero's height depends only on offset / perDiv, so the offset scales with perDiv.
 */
export function rescaleChannel(config: TraceConfig, perDiv: number): ChannelScale {
    return {offset: config.visualOffset * perDiv / config.perDiv, perDiv};
}

/** Moves a channel by dy pixels (negative: up) */
export function moveChannel(config: TraceConfig, dy: number, height: number): ChannelScale {
    return {offset: config.visualOffset + dy / divisionHeight(height) * config.perDiv, perDiv: config.perDiv};
}

function clampView(view: ScopeView, width: number, history: number): ScopeView {
    if (width <= 0) {
        // Not shown (hidden tab): nothing to fit the view to
        return view;
    }
    // Zoomed out at most to the whole memory, but always at least as far as the default timebase
    const maxSpp = Math.max(1, history / width, samplesPerPixel(DEFAULT_VIEW, width));
    const spp = Math.max(MIN_SAMPLES_PER_PIXEL, Math.min(maxSpp, samplesPerPixel(view, width)));
    // Not further back than the oldest sample that is kept
    const maxPan = Math.max(0, history - width * spp);
    const panSamples = Math.max(0, Math.min(maxPan, view.panSamples));
    // Close to the default: snap to it, so "back to default" is exact after zooming in and out again
    const samplesPerDiv = samplesPerDivFor(spp, width);
    const snapped = Math.abs(samplesPerDiv - DEFAULT_SAMPLES_PER_DIV) < 1e-6 ? DEFAULT_SAMPLES_PER_DIV :
        spp === samplesPerPixel(view, width) ? view.samplesPerDiv : samplesPerDiv;
    return {
        panSamples: panSamples < 0.5 ? 0 : panSamples,
        samplesPerDiv: snapped,
    };
}

/** Time zoom by a factor (> 1: zoom out), keeping the sample under x where it is */
export function zoomTime(view: ScopeView, factor: number, x: number, width: number, history: number): ScopeView {
    const anchor = xToSample(x, width, view);
    const zoomed = view.samplesPerDiv * factor;
    // Passing the default timebase on the way: snap to it
    const crossesDefault = (view.samplesPerDiv - DEFAULT_SAMPLES_PER_DIV) * (zoomed - DEFAULT_SAMPLES_PER_DIV) < 0;
    const next: ScopeView = {...view, samplesPerDiv: crossesDefault ? DEFAULT_SAMPLES_PER_DIV : zoomed};
    return clampView({...next, panSamples: anchor - (width - x) * samplesPerPixel(next, width)}, width, history);
}

/** Moves the picture in time by pixels (positive dx: older samples come into view) */
export function panBy(view: ScopeView, dx: number, width: number, history: number): ScopeView {
    return clampView({...view, panSamples: view.panSamples + dx * samplesPerPixel(view, width)}, width, history);
}

export function withClampedView(view: ScopeView, width: number, history: number) {
    return clampView(view, width, history);
}

/** Moves the picture so the sample `fromRight` is in the middle of the screen */
export function centreOn(view: ScopeView, fromRight: number, width: number, history: number): ScopeView {
    return clampView({...view, panSamples: fromRight - width * samplesPerPixel(view, width) / 2}, width, history);
}
