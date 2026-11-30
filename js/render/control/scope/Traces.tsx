import {CanvasComponent} from "./CanvasComponent";
import {NUM_VERTICAL_DIVS, OscilloscopeTrace, TraceConfig} from "./Trace";

const PIXELS_PER_HORIZONTAL_DIV = 100;

export interface TraceProps {
    traces: OscilloscopeTrace[];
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
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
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
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.20)';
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
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.beginPath();
    ctx.moveTo(xMin, centre);
    ctx.lineTo(xMax, centre);
    ctx.stroke();

    // The critical edge is the most recent sample; make it the visual anchor.
    const critical = rightIsCritical ? verticalLines[verticalLines.length - 1] : verticalLines[0];
    ctx.save();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
    ctx.shadowColor = 'rgba(34, 211, 238, 0.5)';
    ctx.shadowBlur = 8;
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

    // A soft glow for smaller traces; skip it for very long buffers to keep
    // the panel responsive.
    if (data.length < 4000) {
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 3;
        ctx.shadowColor = config.wavecolor;
        ctx.shadowBlur = 10;
        path();
        ctx.stroke();
        ctx.restore();
    }

    ctx.lineWidth = 1.6;
    path();
    ctx.stroke();

    // Emphasize the newest sample with a small glowing endpoint.
    const last = data[data.length - 1];
    const lastValue = (last - config.visualOffset) / config.perDiv;
    const lastY = height - lastValue * height / NUM_VERTICAL_DIVS;
    ctx.fillStyle = config.wavecolor;
    ctx.shadowColor = config.wavecolor;
    ctx.shadowBlur = 8;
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
        }}
        renderDeps={[props]}
    />;
}
