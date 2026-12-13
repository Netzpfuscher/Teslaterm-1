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
    // Vertical zoom about the middle of the picture, for all channels
    yZoom: number;
    // Vertical shift, in divisions (positive: the picture moves up)
    yPanDivs: number;
}

export const DEFAULT_VIEW: ScopeView = {panSamples: 0, samplesPerPixel: 1, yPanDivs: 0, yZoom: 1};

export const MIN_SAMPLES_PER_PIXEL = 1 / 20;
export const MIN_Y_ZOOM = 0.25;
export const MAX_Y_ZOOM = 50;

export function isDefaultView(view: ScopeView) {
    return view.samplesPerPixel === 1 && view.panSamples === 0 && view.yZoom === 1 && view.yPanDivs === 0;
}

export function sampleToX(fromRight: number, width: number, view: ScopeView) {
    return width - (fromRight - view.panSamples) / view.samplesPerPixel;
}

export function xToSample(x: number, width: number, view: ScopeView) {
    return (width - x) * view.samplesPerPixel + view.panSamples;
}

/** y pixel of a value of a channel */
export function valueToY(config: TraceConfig, value: number, height: number, view: ScopeView = DEFAULT_VIEW) {
    const divs = (value - config.visualOffset) / config.perDiv;
    const unzoomed = height - divs * height / NUM_VERTICAL_DIVS;
    const middle = height / 2;
    return middle + (unzoomed - middle) * view.yZoom - view.yPanDivs * height / NUM_VERTICAL_DIVS;
}

export function yToValue(config: TraceConfig, y: number, height: number, view: ScopeView = DEFAULT_VIEW) {
    const middle = height / 2;
    const unzoomed = middle + (y + view.yPanDivs * height / NUM_VERTICAL_DIVS - middle) / view.yZoom;
    return (height - unzoomed) / height * NUM_VERTICAL_DIVS * config.perDiv + config.visualOffset;
}

function clampView(view: ScopeView, width: number, history: number): ScopeView {
    const maxSpp = Math.max(1, history / Math.max(1, width));
    const samplesPerPixel = Math.max(MIN_SAMPLES_PER_PIXEL, Math.min(maxSpp, view.samplesPerPixel));
    // Not further back than the oldest sample that is kept
    const maxPan = Math.max(0, history - width * samplesPerPixel);
    const panSamples = Math.max(0, Math.min(maxPan, view.panSamples));
    const yZoom = Math.max(MIN_Y_ZOOM, Math.min(MAX_Y_ZOOM, view.yZoom));
    const yPanDivs = Math.max(-NUM_VERTICAL_DIVS * yZoom, Math.min(NUM_VERTICAL_DIVS * yZoom, view.yPanDivs));
    // Close to the default: snap to it, so "back to default" is exact after zooming in and out again
    const snap = (value: number, target: number) => Math.abs(value - target) < 1e-6 ? target : value;
    return {
        panSamples: panSamples < 0.5 ? 0 : panSamples,
        samplesPerPixel: snap(samplesPerPixel, 1),
        yPanDivs: snap(yPanDivs, 0),
        yZoom: snap(yZoom, 1),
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

/** Vertical zoom by a factor (> 1: zoom in), keeping the level under y where it is */
export function zoomLevel(
    view: ScopeView, factor: number, y: number, width: number, height: number, history: number,
): ScopeView {
    const divHeight = height / NUM_VERTICAL_DIVS;
    const middle = height / 2;
    // Unzoomed position of y: u = middle + (y + pan*div - middle) / zoom; keep it under y with the new zoom
    const unzoomed = middle + (y + view.yPanDivs * divHeight - middle) / view.yZoom;
    let yZoom = view.yZoom * factor;
    if ((view.yZoom - 1) * (yZoom - 1) < 0) {
        yZoom = 1;
    }
    const yPanDivs = (middle + (unzoomed - middle) * yZoom - y) / divHeight;
    return clampView({...view, yPanDivs, yZoom}, width, history);
}

/** Moves the picture by pixels (positive dx: towards older samples come into view) */
export function panBy(
    view: ScopeView, dx: number, dy: number, width: number, height: number, history: number,
): ScopeView {
    return clampView({
        ...view,
        panSamples: view.panSamples + dx * view.samplesPerPixel,
        yPanDivs: view.yPanDivs - dy / (height / NUM_VERTICAL_DIVS),
    }, width, history);
}

export function withClampedView(view: ScopeView, width: number, history: number) {
    return clampView(view, width, history);
}

/** Moves the picture so the sample `fromRight` is in the middle of the screen */
export function centreOn(view: ScopeView, fromRight: number, width: number, history: number): ScopeView {
    return clampView({...view, panSamples: fromRight - width * view.samplesPerPixel / 2}, width, history);
}
