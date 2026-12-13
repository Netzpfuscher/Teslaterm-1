import React, {useRef} from "react";
import {Hint} from "../../TTWidgets";
import {CanvasComponent} from "./CanvasComponent";
import {RAW_SECONDS, TELEMETRY_RATE} from "./ScopeMemory";
import {centreOn, samplesPerPixel, ScopeView} from "./ScopeView";
import {BASE_DIVISIONS, cssColor, OscilloscopeTrace} from "./Trace";
import {formatDuration} from "./Trigger";

/*
 * The whole sample memory as a thin strip above the screen (as bench scopes show their memory): every channel squeezed
 * to the strip's width, the part on the screen bright between brackets, the rest dimmed. Click or drag in it to move
 * the screen there.
 */

export interface MemoryOverviewProps {
    traces: OscilloscopeTrace[];
    view: ScopeView;
    // Width of the screen in pixels (the view is in samples per screen pixel)
    screenWidth: number;
    // Samples in the memory
    history: number;
    setView: (view: ScopeView) => void;
    markerFromRight?: number;
}

function draw(ctx: CanvasRenderingContext2D, width: number, height: number, props: MemoryOverviewProps) {
    const history = Math.max(1, props.history);
    const toX = (fromRight: number) => width - fromRight / history * width;
    ctx.save();
    for (const trace of props.traces) {
        // Always the channel's full range, whatever scale the screen shows
        const span = trace.config.basePerDiv * BASE_DIVISIONS || 1;
        const y = (value: number) => {
            const relative = (value - trace.config.baseOffset) / span;
            return height - 2 - Math.max(0, Math.min(1, relative)) * (height - 4);
        };
        ctx.strokeStyle = trace.config.wavecolor;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1;
        ctx.beginPath();
        let started = false;
        for (let x = width; x >= 0; --x) {
            const newer = Math.max(0, Math.round((width - x) / width * history));
            const older = Math.max(newer, Math.round((width - x + 1) / width * history) - 1);
            if (newer >= trace.history) {
                break;
            }
            const stats = trace.spanFromRight(newer, older);
            if (!stats) {
                continue;
            }
            if (started) {
                ctx.lineTo(x, y(stats.max));
            } else {
                ctx.moveTo(x, y(stats.max));
                started = true;
            }
            if (stats.min !== stats.max) {
                ctx.lineTo(x, y(stats.min));
            }
        }
        ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // The part on the screen: bright between brackets, the rest dimmed
    const newest = props.view.panSamples;
    const oldest = newest + props.screenWidth * samplesPerPixel(props.view, props.screenWidth);
    const left = Math.max(0, toX(oldest));
    const right = Math.min(width, toX(newest));
    ctx.fillStyle = cssColor('--tt-scope-bg', '#0f1012');
    ctx.globalAlpha = 0.62;
    ctx.fillRect(0, 0, left, height);
    ctx.fillRect(right, 0, width - right, height);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = cssColor('--tt-scope-text', '#e8e8e8');
    ctx.lineWidth = 1.5;
    const bracket = (x: number, direction: number) => {
        ctx.beginPath();
        ctx.moveTo(x + direction * 5, 1);
        ctx.lineTo(x, 1);
        ctx.lineTo(x, height - 1);
        ctx.lineTo(x + direction * 5, height - 1);
        ctx.stroke();
    };
    bracket(Math.round(left) + 0.75, 1);
    bracket(Math.round(right) - 0.75, -1);
    if (props.markerFromRight !== undefined) {
        const x = toX(props.markerFromRight);
        ctx.fillStyle = cssColor('--tt-accent', '#ff7000');
        ctx.beginPath();
        ctx.moveTo(x - 4, 0);
        ctx.lineTo(x + 4, 0);
        ctx.lineTo(x, 6);
        ctx.closePath();
        ctx.fill();
    }
    ctx.restore();
}

export function MemoryOverview(props: MemoryOverviewProps) {
    const ref = useRef<HTMLDivElement>(null);
    const drag = useRef<{offset: number} | undefined>();
    const fromRightAt = (clientX: number) => {
        const rect = ref.current.getBoundingClientRect();
        return (rect.right - clientX) / Math.max(1, rect.width) * Math.max(1, props.history);
    };
    const visible = props.screenWidth * samplesPerPixel(props.view, props.screenWidth);
    const move = (clientX: number) => {
        const centre = fromRightAt(clientX) + (drag.current?.offset ?? 0);
        props.setView(centreOn(props.view, centre, props.screenWidth, props.history));
    };
    // At the UD3's fixed rate: the measured rate wobbles a little, and the times would jump with it
    const seconds = (samples: number) => samples / TELEMETRY_RATE;
    const hint = `Memory: ${formatDuration(seconds(props.history))} (${props.history} samples per channel). ` +
        `The newest ${formatDuration(RAW_SECONDS)} are kept at full resolution, older values as the lowest ` +
        'and highest value of every 16 samples, so no peak is lost. The bright part between the brackets is on the ' +
        'screen: click or drag here to move there.';
    return <div className={'tt-scope-memory'}>
        <Hint hint={hint}>
            <span className={'tt-scope-memory-label'}>
                <span className={'tt-scope-box-tag'}>M</span>
                <span className={'tt-mono'}>{formatDuration(seconds(props.history))}</span>
            </span>
        </Hint>
        <div
            ref={ref}
            className={'tt-scope-memory-strip'}
            aria-label={'Memory overview'}
            onPointerDown={(ev) => {
                if (ev.button !== 0) {
                    return;
                }
                const centre = props.view.panSamples + visible / 2;
                const at = fromRightAt(ev.clientX);
                // Grabbing the bracketed part moves it from where it was grabbed; elsewhere it jumps there
                drag.current = {offset: Math.abs(at - centre) <= visible / 2 ? centre - at : 0};
                try {
                    ref.current.setPointerCapture(ev.pointerId);
                } catch (_) {
                    // The drag still works while the mouse is over the strip
                }
                move(ev.clientX);
                ev.preventDefault();
            }}
            onPointerMove={(ev) => drag.current && move(ev.clientX)}
            onPointerUp={() => drag.current = undefined}
            onLostPointerCapture={() => drag.current = undefined}
        >
            <CanvasComponent render={(ctx, width, height) => draw(ctx, width, height, props)} renderDeps={[props]}/>
        </div>
    </div>;
}
