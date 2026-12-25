import {CanvasComponent} from "./CanvasComponent";
import {CursorState} from "./Measurements";
import {DEFAULT_VIEW, divisionsFor, samplesPerPixel, sampleToX, ScopeView, valueToY, xToSample} from "./ScopeView";
import {channelLabel, cssColor, OscilloscopeTrace, TraceConfig} from "./Trace";

/*
 * The scope screen: graticule (an even number of divisions of about the same size each way, dotted, with a ticked
 * centre cross), the traces from the sample memory,
 * and the markers at the edges as on a bench scope: each channel's zero level as a numbered tag on the left, the
 * trigger level as a "T" tag on the right and the trigger point as a "T" at the top.
 */

export interface TraceProps {
    traces: OscilloscopeTrace[];
    // Trigger point, in samples from the newest sample
    markerFromRight?: number;
    // Trigger level, drawn as a dashed line in the channel's colour with a tag on the right edge
    level?: {config: TraceConfig, value: number};
    // Measurement cursors (Measurements.tsx)
    cursors?: CursorState;
    // Zoom and scroll (ScopeView.ts); default: one sample per pixel, newest at the right edge
    view?: ScopeView;
    // Called with the drawing size when it changes
    onSize?: (width: number, height: number) => void;
    // Name of the selected channel: drawn on top, its zero tag outlined
    selected?: string;
}

/** The scope's font for numbers and tags on its canvases (also used by the Tune view) */
export function monoFont(size: number) {
    return `${size}px ${cssColor('--tt-font-mono', 'monospace') || 'monospace'}`;
}

// Size of a tag: height across the pointer, length of the pointer
const TAG_HEIGHT = 13;
const TAG_TIP = 5;
// The channel tags' tip: just right of the left edge
const CHANNEL_TAG_X = 20;

/** A small tag with a pointer, as bench scopes mark levels and positions at the edge of the screen */
export function drawTag(
    ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string,
    pointing: 'left' | 'right' | 'down',
) {
    ctx.save();
    ctx.font = monoFont(10);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const w = Math.max(14, ctx.measureText(text).width + 6);
    const h = TAG_HEIGHT;
    const tip = TAG_TIP;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (pointing === 'right') {
        // Body left of x, tip at x
        ctx.moveTo(x - w - tip, y - h / 2);
        ctx.lineTo(x - tip, y - h / 2);
        ctx.lineTo(x, y);
        ctx.lineTo(x - tip, y + h / 2);
        ctx.lineTo(x - w - tip, y + h / 2);
    } else if (pointing === 'left') {
        ctx.moveTo(x + w + tip, y - h / 2);
        ctx.lineTo(x + tip, y - h / 2);
        ctx.lineTo(x, y);
        ctx.lineTo(x + tip, y + h / 2);
        ctx.lineTo(x + w + tip, y + h / 2);
    } else {
        // Body above y, tip at y
        ctx.moveTo(x - w / 2, y - h - tip);
        ctx.lineTo(x + w / 2, y - h - tip);
        ctx.lineTo(x + w / 2, y - tip);
        ctx.lineTo(x, y);
        ctx.lineTo(x - w / 2, y - tip);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = cssColor('--tt-scope-bg', '#0f1012');
    const cx = pointing === 'right' ? x - tip - w / 2 : pointing === 'left' ? x + tip + w / 2 : x;
    const cy = pointing === 'down' ? y - tip - h / 2 : y;
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
}

export function drawGraticule(ctx: CanvasRenderingContext2D, width: number, height: number) {
    const columns = divisionsFor(width);
    const rows = divisionsFor(height);
    const divX = width / columns;
    const divY = height / rows;
    const px = (v: number) => Math.round(v) + 0.5;
    ctx.save();
    ctx.lineWidth = 1;
    // Dotted division lines
    ctx.strokeStyle = cssColor('--tt-scope-border-strong', '#3a3f47');
    ctx.setLineDash([1, 3]);
    ctx.beginPath();
    for (let i = 1; i < columns; ++i) {
        ctx.moveTo(px(i * divX), 0);
        ctx.lineTo(px(i * divX), height);
    }
    for (let i = 1; i < rows; ++i) {
        ctx.moveTo(0, px(i * divY));
        ctx.lineTo(width, px(i * divY));
    }
    ctx.stroke();
    ctx.setLineDash([]);
    // Centre cross with ticks every fifth of a division
    ctx.strokeStyle = cssColor('--tt-scope-muted', '#a3a3a3');
    ctx.globalAlpha = 0.45;
    const cx = px(width / 2);
    const cy = px(height / 2);
    ctx.beginPath();
    ctx.moveTo(0, cy);
    ctx.lineTo(width, cy);
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, height);
    for (let i = 1; i < columns * 5; ++i) {
        const x = px(i * divX / 5);
        const len = i % 5 === 0 ? 5 : 3;
        ctx.moveTo(x, cy - len);
        ctx.lineTo(x, cy + len);
        // Ticks along the top and bottom edges
        ctx.moveTo(x, 0);
        ctx.lineTo(x, len);
        ctx.moveTo(x, height);
        ctx.lineTo(x, height - len);
    }
    for (let i = 1; i < rows * 5; ++i) {
        const y = px(i * divY / 5);
        const len = i % 5 === 0 ? 5 : 3;
        ctx.moveTo(cx - len, y);
        ctx.lineTo(cx + len, y);
        ctx.moveTo(0, y);
        ctx.lineTo(len, y);
        ctx.moveTo(width, y);
        ctx.lineTo(width - len, y);
    }
    ctx.stroke();
    ctx.restore();
}

function drawCursors(ctx: CanvasRenderingContext2D, width: number, height: number, props: TraceProps) {
    const cursors = props.cursors;
    const view = props.view || DEFAULT_VIEW;
    if (!cursors) {
        return;
    }
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 3]);
    ctx.font = monoFont(11);
    const label = (text: string, x: number, y: number, color: string) => {
        const w = ctx.measureText(text).width + 6;
        ctx.fillStyle = cssColor('--tt-scope-panel', '#111318');
        ctx.fillRect(x, y - 11, w, 14);
        ctx.fillStyle = color;
        ctx.fillText(text, x + 3, y);
    };
    if (cursors.time) {
        const color = cssColor('--tt-scope-cursor', cssColor('--tt-accent', '#ff7000'));
        cursors.time.forEach((fromRight, i) => {
            const x = sampleToX(fromRight, width, view);
            if (x < 0 || x > width) {
                return;
            }
            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
            label('X' + (i + 1), Math.min(x + 2, width - 26), 30, color);
        });
    }
    const levelTrace = cursors.level && props.traces.find((t) => t.config.name === cursors.level.channel);
    if (levelTrace) {
        const color = levelTrace.config.wavecolor;
        cursors.level.values.forEach((value, i) => {
            const y = valueToY(levelTrace.config, value, height);
            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(width, y);
            ctx.stroke();
            label('Y' + (i + 1), 26, Math.max(13, Math.min(height - 3, y - 3)), color);
        });
    }
    ctx.restore();
}

function drawTriggerMarks(ctx: CanvasRenderingContext2D, width: number, height: number, props: TraceProps) {
    const view = props.view || DEFAULT_VIEW;
    const accent = cssColor('--tt-accent', '#ff7000');
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    if (props.level) {
        const {config, value} = props.level;
        const y = valueToY(config, value, height);
        ctx.strokeStyle = config.wavecolor;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        drawTag(ctx, 'T', width - 1, Math.max(7, Math.min(height - 7, y)), accent, 'left');
    }
    if (props.markerFromRight !== undefined) {
        const x = sampleToX(props.markerFromRight, width, view);
        if (x >= 0 && x <= width) {
            ctx.strokeStyle = accent;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
        }
        drawTag(ctx, 'T', Math.max(10, Math.min(width - 10, x)), 19, accent, 'down');
    }
    ctx.restore();
}

/**
 * A channel tag turned to point up or down, for a zero above or below the screen: the tip on the edge, and only as
 * tall as the normal tag is high (the body is shortened to make room for the tip).
 */
function drawEdgeArrow(
    ctx: CanvasRenderingContext2D, text: string, height: number, color: string, pointing: 'up' | 'down',
) {
    const cx = CHANNEL_TAG_X - (14 + TAG_TIP) / 2;
    const half = TAG_HEIGHT / 2;
    const tipY = pointing === 'up' ? 0 : height;
    // From the tip into the screen
    const into = pointing === 'up' ? 1 : -1;
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx, tipY);
    ctx.lineTo(cx + half, tipY + into * TAG_TIP);
    ctx.lineTo(cx + half, tipY + into * TAG_HEIGHT);
    ctx.lineTo(cx - half, tipY + into * TAG_HEIGHT);
    ctx.lineTo(cx - half, tipY + into * TAG_TIP);
    ctx.closePath();
    ctx.fill();
    ctx.font = monoFont(9);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillStyle = cssColor('--tt-scope-bg', '#0f1012');
    // Centred a little past the middle: the short body alone is too low for the digit, the tip's base still has room
    ctx.fillText(text, cx, tipY + into * (TAG_HEIGHT / 2 + 0.5) + 0.5);
    ctx.restore();
}

/**
 * Where a channel's zero tag sits: exactly at its zero while that is on the screen (half the tag may be cut off at the
 * edge), else the middle of the arrow at the top or bottom edge
 */
export function zeroTagY(config: TraceConfig, height: number) {
    const y = valueToY(config, 0, height);
    return y < 0 ? TAG_HEIGHT / 2 : y > height ? height - TAG_HEIGHT / 2 : y;
}

/** 'up' / 'down' if a channel's zero is above / below the screen */
function zeroOffScreen(config: TraceConfig, height: number): 'up' | 'down' | undefined {
    const y = valueToY(config, 0, height);
    return y < 0 ? 'up' : y > height ? 'down' : undefined;
}

export const ZERO_TAG_WIDTH = 26;

/** The traces in drawing order: the selected channel last, so it is on top */
function inDrawingOrder(traces: OscilloscopeTrace[], selected?: string) {
    return [...traces.filter((t) => t.config.name !== selected), ...traces.filter((t) => t.config.name === selected)];
}

/**
 * Each channel's zero as a numbered tag at the left edge. Tags at the same level lie on top of each other, as on a
 * bench scope; the selected channel's is on top and outlined.
 */
function drawChannelTags(ctx: CanvasRenderingContext2D, height: number, props: TraceProps) {
    const view = props.view || DEFAULT_VIEW;
    for (const trace of inDrawingOrder(props.traces, props.selected)) {
        const y = zeroTagY(trace.config, height);
        const offScreen = zeroOffScreen(trace.config, height);
        const draw = () => offScreen ?
            drawEdgeArrow(ctx, channelLabel(trace.config), height, trace.config.wavecolor, offScreen) :
            drawTag(ctx, channelLabel(trace.config), CHANNEL_TAG_X, y, trace.config.wavecolor, 'right');
        if (trace.config.name === props.selected) {
            // Outline: the same tag a little larger in the screen's text colour behind it
            ctx.save();
            ctx.shadowColor = cssColor('--tt-scope-text', '#e8e8e8');
            ctx.shadowBlur = 0;
            for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
                ctx.shadowOffsetX = dx * 1.5;
                ctx.shadowOffsetY = dy * 1.5;
                draw();
            }
            ctx.restore();
        }
        draw();
    }
}

export type Interval = [number, number];

export function interpolate(position: number, interval: Interval) {
    return interval[0] + position * (interval[1] - interval[0]);
}

export function uniformGrid(size: number, interval: Interval = [0, 1]) {
    const result = new Array(Math.floor(size)).fill(0).map((_, i) => interpolate(i / size, interval));
    result.push(interpolate(1, interval));
    return result;
}

export function drawGrid(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    verticalLines: number[],
    horizontalLines: number[],
    rightIsCritical: boolean,
) {
    const yMin = horizontalLines[0] * height;
    const yMax = horizontalLines[horizontalLines.length - 1] * height;
    const xMin = verticalLines[0] * width;
    const xMax = verticalLines[verticalLines.length - 1] * width;

    ctx.save();
    ctx.lineCap = 'round';

    // Fine grid between the labelled divisions.
    ctx.strokeStyle = cssColor('--tt-scope-grid-fine', '#191b1f');
    ctx.lineWidth = 1;
    for (let i = 1; i < verticalLines.length; ++i) {
        const x = (verticalLines[i - 1] + verticalLines[i]) * 0.5 * width;
        ctx.beginPath();
        ctx.moveTo(x, yMin);
        ctx.lineTo(x, yMax);
        ctx.stroke();
    }
    for (let i = 1; i < horizontalLines.length; ++i) {
        const y = (horizontalLines[i - 1] + horizontalLines[i]) * 0.5 * height;
        ctx.beginPath();
        ctx.moveTo(xMin, y);
        ctx.lineTo(xMax, y);
        ctx.stroke();
    }

    // Major divisions.
    ctx.strokeStyle = cssColor('--tt-scope-grid', '#22252a');
    ctx.lineWidth = 1;
    verticalLines.forEach((line, i) => {
        if (i === 0 || i === verticalLines.length - 1) {
            return;
        }
        ctx.beginPath();
        ctx.moveTo(line * width, yMin);
        ctx.lineTo(line * width, yMax);
        ctx.stroke();
    });
    horizontalLines.forEach((line, i) => {
        if (i === 0 || i === horizontalLines.length - 1) {
            return;
        }
        ctx.beginPath();
        ctx.moveTo(xMin, line * height);
        ctx.lineTo(xMax, line * height);
        ctx.stroke();
    });

    // Zero / centre line.
    const centre = horizontalLines[Math.floor(horizontalLines.length / 2)] * height;
    ctx.strokeStyle = cssColor('--tt-scope-border-strong', '#3a3f47');
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(xMin, centre);
    ctx.lineTo(xMax, centre);
    ctx.stroke();

    ctx.setLineDash([]);
    // The critical edge is the most recent sample
    const critical = rightIsCritical ? verticalLines[verticalLines.length - 1] : verticalLines[0];
    ctx.save();
    ctx.strokeStyle = cssColor('--tt-scope-border-strong', '#3a3f47');
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(critical * width, yMin);
    ctx.lineTo(critical * width, yMax);
    ctx.stroke();
    ctx.restore();

    ctx.restore();
}

function drawTrace(trace: OscilloscopeTrace, ctx: CanvasRenderingContext2D, width: number, height: number,
    view: ScopeView) {
    const history = trace.history;
    if (history === 0) {
        return;
    }
    const config = trace.config;
    const y = (value: number) => valueToY(config, value, height);
    // Samples back from the newest one that are kept at full resolution; older ones only as min/max blocks
    const exactFromRight = trace.memory.total - 1 - trace.memory.oldestExact;
    const oldestFromRight = history - 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = config.wavecolor;
    const spp = samplesPerPixel(view, width);
    ctx.lineWidth = spp > 1 ? 1.25 : 1.75;

    ctx.beginPath();
    let started = false;
    const point = (x: number, value: number) => {
        if (started) {
            ctx.lineTo(x, y(value));
        } else {
            ctx.moveTo(x, y(value));
            started = true;
        }
    };
    // Columns: the lowest and highest sample of each pixel column, so short peaks still show (zoomed out, or where
    // only blocks are kept)
    const columns = (xFrom: number, xTo: number) => {
        for (let x = Math.ceil(xFrom); x >= Math.floor(xTo); --x) {
            const newer = Math.max(0, Math.round(xToSample(x, width, view)));
            const older = Math.max(newer, Math.round(xToSample(x - 1, width, view)) - 1);
            if (newer > oldestFromRight) {
                break;
            }
            const span = trace.spanFromRight(newer, older);
            if (!span) {
                continue;
            }
            point(x, span.max);
            if (span.min !== span.max) {
                point(x, span.min);
            }
        }
    };
    if (spp <= 1) {
        // Zoomed in (or 1:1): a line through every sample, one past each edge so the line reaches it
        const first = Math.max(0, Math.floor(view.panSamples) - 1);
        const last = Math.min(oldestFromRight, exactFromRight, Math.ceil(xToSample(0, width, view)) + 1);
        for (let fromRight = first; fromRight <= last; ++fromRight) {
            point(sampleToX(fromRight, width, view), trace.valueFromRight(fromRight));
        }
        if (exactFromRight < oldestFromRight) {
            columns(sampleToX(exactFromRight, width, view), 0);
        }
    } else {
        columns(width, 0);
    }
    ctx.stroke();

    if (spp < 1 / 4) {
        // Far zoomed in: dots on the samples themselves
        ctx.fillStyle = config.wavecolor;
        const first = Math.max(0, Math.floor(view.panSamples));
        const last = Math.min(oldestFromRight, exactFromRight, Math.ceil(xToSample(0, width, view)));
        for (let fromRight = first; fromRight <= last; ++fromRight) {
            ctx.beginPath();
            ctx.arc(sampleToX(fromRight, width, view), y(trace.valueFromRight(fromRight)), 2.5, 0, Math.PI * 2);
            ctx.fill();
        }
    } else if (view.panSamples === 0) {
        // The newest sample as a dot at the right edge
        ctx.fillStyle = config.wavecolor;
        ctx.beginPath();
        ctx.arc(width, y(trace.latest), 2.5, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

/** Where the memory goes from full resolution to blocks: a faint vertical line, so the coarser part is explained */
function drawResolutionEdge(ctx: CanvasRenderingContext2D, width: number, height: number, props: TraceProps) {
    const view = props.view || DEFAULT_VIEW;
    const trace = props.traces.find((t) => t.memory.oldestExact > t.memory.oldest);
    if (!trace) {
        return;
    }
    const x = sampleToX(trace.memory.total - 1 - trace.memory.oldestExact, width, view);
    if (x <= 0 || x >= width) {
        return;
    }
    ctx.save();
    ctx.strokeStyle = cssColor('--tt-scope-muted', '#a3a3a3');
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([2, 6]);
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, height);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.font = monoFont(10);
    ctx.fillStyle = cssColor('--tt-scope-muted', '#a3a3a3');
    ctx.textAlign = 'right';
    ctx.fillText('older: min/max', x - 4, height - 6);
    ctx.restore();
}

export function Traces(props: TraceProps) {
    return <CanvasComponent
        render={(ctx, width, height) => {
            const view = props.view || DEFAULT_VIEW;
            drawGraticule(ctx, width, height);
            drawResolutionEdge(ctx, width, height, props);
            for (const trace of inDrawingOrder(props.traces, props.selected)) {
                drawTrace(trace, ctx, width, height, view);
            }
            drawChannelTags(ctx, height, props);
            drawTriggerMarks(ctx, width, height, props);
            drawCursors(ctx, width, height, props);
            props.onSize?.(width, height);
        }}
        renderDeps={[props]}
    />;
}
