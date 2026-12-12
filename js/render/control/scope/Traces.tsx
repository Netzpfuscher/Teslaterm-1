import {CanvasComponent} from "./CanvasComponent";
import {CursorState, valueToY} from "./Measurements";
import {cssColor, NUM_VERTICAL_DIVS, OscilloscopeTrace, TraceConfig} from "./Trace";

const PIXELS_PER_HORIZONTAL_DIV = 100;

export interface TraceProps {
    traces: OscilloscopeTrace[];
    // Trigger point of a held picture, in samples (pixels) from the right edge
    markerFromRight?: number;
    // Trigger level, drawn as a dashed line in the channel's colour
    level?: {config: TraceConfig, value: number};
    // Measurement cursors (Measurements.tsx)
    cursors?: CursorState;
    // Called with the drawing width (= samples on the screen) when it changes
    onWidth?: (width: number) => void;
}

function drawCursors(ctx: CanvasRenderingContext2D, width: number, height: number, props: TraceProps) {
    const cursors = props.cursors;
    if (!cursors) {
        return;
    }
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 3]);
    ctx.font = '11px ' + (cssColor('--tt-font-mono', 'monospace') || 'monospace');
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
            const x = width - fromRight;
            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
            label('X' + (i + 1), Math.min(x + 2, width - 26), 14, color);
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
            label('Y' + (i + 1), 4, Math.max(13, Math.min(height - 3, y - 3)), color);
        });
    }
    ctx.restore();
}

function drawTriggerMarks(ctx: CanvasRenderingContext2D, width: number, height: number, props: TraceProps) {
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    if (props.level) {
        const {config, value} = props.level;
        const y = height - (value - config.visualOffset) / config.perDiv * height / NUM_VERTICAL_DIVS;
        ctx.strokeStyle = config.wavecolor;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
    }
    if (props.markerFromRight !== undefined) {
        const x = width - props.markerFromRight;
        ctx.strokeStyle = cssColor('--tt-accent', '#ff7000');
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
    }
    ctx.restore();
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

function drawTrace(
    config: TraceConfig, data: number[], ctx: CanvasRenderingContext2D, width: number, height: number,
) {
    if (data.length === 0) {
        return;
    }

    const dataOffset = width - (data.length - 1);
    const path = () => {
        ctx.beginPath();
        for (let x = width; x >= 0 && x >= dataOffset; --x) {
            const valueDivs = (data[x - dataOffset] - config.visualOffset) / config.perDiv;
            const valuePixels = valueDivs * height / NUM_VERTICAL_DIVS;
            // Canvas coords have 0 at the top, so we need to invert here
            const y = height - valuePixels;
            if (x === width) {
                ctx.moveTo(x, y);
            } else {
                ctx.lineTo(x, y);
            }
        }
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = config.wavecolor;

    ctx.lineWidth = 2;
    path();
    ctx.stroke();

    // Emphasize the newest sample with a small glowing endpoint.
    const last = data[data.length - 1];
    const lastValue = (last - config.visualOffset) / config.perDiv;
    const lastY = height - lastValue * height / NUM_VERTICAL_DIVS;
    ctx.fillStyle = config.wavecolor;
    ctx.beginPath();
    ctx.arc(width, lastY, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

export function Traces(props: TraceProps) {
    return <CanvasComponent
        render={(ctx, width, height) => {
            const horizontalLines = uniformGrid(NUM_VERTICAL_DIVS);
            const verticalLines: number[] = [0];
            for (let x = width - PIXELS_PER_HORIZONTAL_DIV; x > 0; x -= PIXELS_PER_HORIZONTAL_DIV) {
                verticalLines.push(x / width);
            }
            verticalLines.push(1);
            verticalLines.sort();
            drawGrid(ctx, width, height, verticalLines, horizontalLines, true);
            for (const trace of props.traces) {
                drawTrace(trace.config, trace.data, ctx, width, height);
            }
            drawTriggerMarks(ctx, width, height, props);
            drawCursors(ctx, width, height, props);
            props.onWidth?.(width);
        }}
        renderDeps={[props]}
    />;
}
