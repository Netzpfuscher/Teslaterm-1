import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {TunePoint, TuneState} from "../../../common/TuneTypes";
import {Hint, Icon} from "../../TTWidgets";
import {CanvasComponent} from "../scope/CanvasComponent";
import {hoverPopupStyle} from "../scope/Measurements";
import {divisionsFor} from "../scope/ScopeView";
import {cssColor} from "../scope/Trace";
import {drawGraticule, monoFont} from "../scope/Traces";
import {formatAmps, formatKHz, kHzText, niceStep, PeakInfo, SweepResult} from "./TuneLogic";

/*
 * The picture of the Tune view, in the look of the scope: the sweep as a spectrum analyser trace (frequency across,
 * primary current up) on the scope's graticule, the peaks the UD3 reported as markers with labels, and the coil's start
 * frequency as a marker that can be dragged. The frequency axis always shows exactly the sweep range: there is no zoom
 * or scroll. Below the picture: the track of the start frequency tag and the frequency axis, whose two ends are the
 * fields for the sweep range (given by the view).
 */

export interface TunePlotProps {
    sweep: TuneState;
    result: SweepResult;
    // What the frequency axis shows, in kHz
    axis: {startKHz: number, endKHz: number};
    // The curve was measured over another range than the axis shows: drawn grey, without its peaks
    outdated: boolean;
    // The coil's start frequency in kHz (undefined: not known)
    startFreq?: number;
    // Allowed values of the start frequency
    limits: {min: number, max: number};
    // The start frequency can be changed now
    canSet: boolean;
    // Sets the start frequency (the marker was dropped, a key step ended, "Use" on a peak)
    onSetStartFreq: (kHz: number) => void;
    // The fields at the two ends of the frequency axis
    rangeStart: React.ReactNode;
    rangeEnd: React.ReactNode;
    // Shown in the middle of an empty picture
    emptyNote?: string;
}

// The marker snaps to a peak within this many pixels (Shift: never)
const SNAP_PX = 8;
// The marker line can be grabbed this far from it
const GRAB_PX = 7;
// Arrow keys on the marker: the value is sent this long after the last step
const KEY_COMMIT_MS = 800;
// Share of the picture's height the highest value may reach (the rest is room for the peak labels)
const HEADROOM = 0.8;
// Size of a peak label (CSS: .tt-tune-peak)
const PEAK_LABEL_WIDTH = 138;
const PEAK_LABEL_HEIGHT = 40;
// Room the range fields take at the ends of the frequency axis, where no tick label is shown
const RANGE_FIELD_ROOM = 118;

const TRACE_TOKEN = '--tt-scope-i';

function measured(points: TunePoint[]) {
    return points.filter((p) => p);
}

export function TunePlot(props: TunePlotProps) {
    const {axis, sweep} = props;
    const [size, setSize] = useState({height: 300, width: 600});
    const layer = useRef<HTMLDivElement>(null);
    const [mouse, setMouse] = useState<{x: number, clientX: number, clientY: number}>();
    // The marker while it is dragged (or moved with the keys) and not sent yet
    const [drag, setDrag] = useState<{kHz: number, snapped: boolean, keys?: boolean}>();
    const dragging = useRef(false);
    const keyTimer = useRef<number>(undefined);
    const tag = useRef<HTMLDivElement>(null);
    const [tagWidth, setTagWidth] = useState(180);

    const span = Math.max(0.1, axis.endKHz - axis.startKHz);
    const xOf = (kHz: number) => (kHz - axis.startKHz) / span * size.width;
    const points = measured(sweep.points);
    const rows = divisionsFor(size.height);
    const columns = divisionsFor(size.width);
    const highest = points.reduce((most, p) => Math.max(most, p.amps), 0);
    const perDiv = Math.max(0.1, niceStep(highest / (rows * HEADROOM)));
    const yOf = (amps: number) => size.height - amps / perDiv * (size.height / rows);
    const peaks = props.outdated ? [] : props.result.peaks;

    const shownFreq = drag?.kHz ?? props.startFreq;
    const markerSide = shownFreq === undefined ? undefined :
        shownFreq < axis.startKHz ? 'below' : shownFreq > axis.endKHz ? 'above' : 'in';
    const markerX = shownFreq === undefined ? undefined : Math.max(0, Math.min(size.width, xOf(shownFreq)));

    useLayoutEffect(() => {
        const width = tag.current?.offsetWidth;
        if (width && Math.abs(width - tagWidth) > 1) {
            setTagWidth(width);
        }
    });
    useEffect(() => () => window.clearTimeout(keyTimer.current), []);

    const clampFreq = (kHz: number) => {
        const low = Math.max(props.limits.min, axis.startKHz);
        const high = Math.min(props.limits.max, axis.endKHz);
        return Math.round(Math.max(low, Math.min(high, kHz)) * 10) / 10;
    };
    /** The frequency under the pointer: on a peak when close to one (not with Shift), else in steps of 0.1 kHz */
    const freqAt = (clientX: number, free: boolean) => {
        const rect = layer.current.getBoundingClientRect();
        const x = clientX - rect.left;
        if (!free) {
            const near = peaks
                .map((peak) => ({distance: Math.abs(xOf(peak.kHz) - x), peak}))
                .filter(({distance}) => distance <= SNAP_PX)
                .sort((a, b) => a.distance - b.distance)[0];
            if (near) {
                return {kHz: clampFreq(near.peak.kHz), snapped: true};
            }
        }
        return {kHz: clampFreq(axis.startKHz + x / Math.max(1, size.width) * span), snapped: false};
    };
    const send = (kHz: number) => {
        if (props.startFreq === undefined || Math.abs(kHz - props.startFreq) > 0.049) {
            props.onSetStartFreq(kHz);
        }
    };
    const startDrag = (ev: React.PointerEvent) => {
        if (ev.button !== 0 || !props.canSet) {
            return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        ev.currentTarget.setPointerCapture(ev.pointerId);
        window.clearTimeout(keyTimer.current);
        dragging.current = true;
        setMouse(undefined);
        setDrag(freqAt(ev.clientX, ev.shiftKey));
    };
    const moveDrag = (ev: React.PointerEvent) => {
        if (dragging.current) {
            setDrag(freqAt(ev.clientX, ev.shiftKey));
        }
    };
    // The value is sent when the marker is let go, never on the way
    const endDrag = (ev: React.PointerEvent, cancelled = false) => {
        if (!dragging.current) {
            return;
        }
        dragging.current = false;
        if (!cancelled) {
            send(freqAt(ev.clientX, ev.shiftKey).kHz);
        }
        setDrag(undefined);
    };
    const dragHandlers = {
        onLostPointerCapture: (ev: React.PointerEvent) => endDrag(ev, true),
        onPointerCancel: (ev: React.PointerEvent) => endDrag(ev, true),
        onPointerMove: moveDrag,
        onPointerUp: (ev: React.PointerEvent) => endDrag(ev),
    };
    const nearMarker = (x: number) => markerX !== undefined && props.canSet && Math.abs(x - markerX) <= GRAB_PX;

    const commitKeys = (kHz: number) => {
        window.clearTimeout(keyTimer.current);
        setDrag(undefined);
        send(kHz);
    };
    const onTagKey = (ev: React.KeyboardEvent) => {
        if (!props.canSet || shownFreq === undefined || dragging.current) {
            return;
        }
        if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
            ev.preventDefault();
            ev.stopPropagation();
            const step = (ev.key === 'ArrowRight' ? 1 : -1) * (ev.shiftKey ? 1 : 0.1);
            const kHz = clampFreq(shownFreq + step);
            setDrag({kHz, keys: true, snapped: false});
            window.clearTimeout(keyTimer.current);
            keyTimer.current = window.setTimeout(() => commitKeys(kHz), KEY_COMMIT_MS);
        } else if (ev.key === 'Enter' && drag?.keys) {
            ev.preventDefault();
            commitKeys(drag.kHz);
        } else if (ev.key === 'Escape' && drag?.keys) {
            ev.preventDefault();
            ev.stopPropagation();
            window.clearTimeout(keyTimer.current);
            setDrag(undefined);
        }
    };

    // The measured point nearest to the mouse
    const hoverPoint = mouse && !drag && points.length > 0 ?
        points.reduce((best, p) => Math.abs(xOf(p.kHz) - mouse.x) < Math.abs(xOf(best.kHz) - mouse.x) ? p : best) :
        undefined;

    // Peak labels: above their peak, kept inside the picture; a label that would cover the one before it moves down
    const placed: Array<{peak: PeakInfo, left: number, top: number}> = [];
    for (const peak of peaks) {
        const x = xOf(peak.kHz);
        let left = x - PEAK_LABEL_WIDTH / 2;
        let top = yOf(peak.amps) - 14 - PEAK_LABEL_HEIGHT;
        if (top < 2) {
            // No room above the peak: next to it, on the side with more room
            top = Math.max(2, yOf(peak.amps) - PEAK_LABEL_HEIGHT / 2);
            left = x + 12 + PEAK_LABEL_WIDTH < size.width || x < size.width / 2 ? x + 12 : x - 12 - PEAK_LABEL_WIDTH;
        }
        left = Math.max(2, Math.min(size.width - PEAK_LABEL_WIDTH - 2, left));
        for (const other of placed) {
            if (Math.abs(other.left - left) < PEAK_LABEL_WIDTH + 4 && Math.abs(other.top - top) < PEAK_LABEL_HEIGHT + 2) {
                top = other.top + PEAK_LABEL_HEIGHT + 4;
            }
        }
        placed.push({left, peak, top: Math.min(top, Math.max(2, size.height - PEAK_LABEL_HEIGHT - 2))});
    }

    const render = (ctx: CanvasRenderingContext2D, width: number, height: number) => {
        if (width !== size.width || height !== size.height) {
            setSize({height, width});
        }
        const x = (kHz: number) => (kHz - axis.startKHz) / span * width;
        const y = (amps: number) => height - amps / perDiv * (height / rows);
        drawGraticule(ctx, width, height);
        const muted = cssColor('--tt-scope-muted', '#a3a3a3');
        const text = cssColor('--tt-scope-text', '#e8e8e8');
        // Current at each division line, and the scale in the corner
        ctx.save();
        ctx.font = monoFont(10);
        ctx.fillStyle = muted;
        ctx.textBaseline = 'bottom';
        const decimals = Number.isInteger(perDiv) ? 0 : Number.isInteger(Math.round(perDiv * 1000) / 100) ? 1 : 2;
        for (let row = 1; row < rows; ++row) {
            ctx.fillText(`${(row * perDiv).toFixed(decimals)} A`, 6, height - row * height / rows - 2);
        }
        ctx.textBaseline = 'top';
        ctx.fillText(`${perDiv.toFixed(decimals)} A/div · ${kHzText(span / columns)} kHz/div`, 6, 6);
        ctx.restore();

        const color = props.outdated ? muted : cssColor(TRACE_TOKEN, '#e861e8');
        if (points.length > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, width, height);
            ctx.clip();
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            if (!props.outdated) {
                // Soft fill below the curve, as on a spectrum analyser
                const fill = ctx.createLinearGradient(0, y(highest), 0, height);
                fill.addColorStop(0, `color-mix(in srgb, ${color} 34%, transparent)`);
                fill.addColorStop(1, `color-mix(in srgb, ${color} 4%, transparent)`);
                ctx.fillStyle = fill;
                ctx.beginPath();
                ctx.moveTo(x(points[0].kHz), height);
                points.forEach((p) => ctx.lineTo(x(p.kHz), y(p.amps)));
                ctx.lineTo(x(points[points.length - 1].kHz), height);
                ctx.closePath();
                ctx.fill();
            }
            ctx.strokeStyle = color;
            ctx.globalAlpha = props.outdated ? 0.55 : 1;
            ctx.lineWidth = 1.75;
            ctx.beginPath();
            points.forEach((p, i) => i === 0 ? ctx.moveTo(x(p.kHz), y(p.amps)) : ctx.lineTo(x(p.kHz), y(p.amps)));
            ctx.stroke();
            if (sweep.phase === 'sweeping') {
                // The newest point, as the scope marks its newest sample
                const newest = points[points.length - 1];
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.arc(x(newest.kHz), y(newest.amps), 2.5, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }
        // Peak markers: a small triangle above each peak (the recommended one in the "go" colour)
        for (const peak of peaks) {
            const px = x(peak.kHz);
            const py = y(peak.amps) - 4;
            ctx.save();
            ctx.fillStyle = peak.recommended ? cssColor('--tt-scope-live', '#5be37d') : text;
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(px - 5, py - 8);
            ctx.lineTo(px + 5, py - 8);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }
        // The start frequency: a line in the accent colour, as the scope's cursors
        if (markerX !== undefined) {
            const mx = Math.round(Math.max(1, Math.min(width - 1, markerX))) + 0.5;
            ctx.save();
            ctx.strokeStyle = cssColor('--tt-scope-cursor', cssColor('--tt-accent', '#ff7000'));
            ctx.lineWidth = drag ? 2 : 1.5;
            ctx.globalAlpha = markerSide === 'in' ? 1 : 0.6;
            ctx.setLineDash(markerSide === 'in' ? [6, 3] : [2, 4]);
            ctx.beginPath();
            ctx.moveTo(mx, 0);
            ctx.lineTo(mx, height);
            ctx.stroke();
            ctx.restore();
        }
    };

    // Tick labels of the frequency axis at the division lines, where the range fields leave room
    const ticks: Array<{x: number, kHz: number}> = [];
    // Every second line (the centre line is one of them): enough to read, and the numbers keep apart
    for (let column = 2; column < columns; column += 2) {
        const x = column * size.width / columns;
        if (x > RANGE_FIELD_ROOM && x < size.width - RANGE_FIELD_ROOM) {
            ticks.push({kHz: axis.startKHz + column * span / columns, x});
        }
    }

    const tagLeft = markerX === undefined ? 0 :
        Math.max(0, Math.min(size.width - tagWidth, markerX - tagWidth / 2));
    const tagText = shownFreq === undefined ? '' : `Start frequency ${formatKHz(shownFreq)}`;
    const tagHint = !props.canSet ?
        'The coil\'s start frequency: what the UD3 drives the coil with for the first cycles of each pulse, before ' +
        'the feedback takes over. It can\'t be changed right now.' :
        'The coil\'s start frequency: what the UD3 drives the coil with for the first cycles of each pulse, before ' +
        'the feedback takes over. Drag it to change it: it snaps onto the peaks (hold Shift to place it freely). Or ' +
        'click it and press ← / → for steps of 0.1 kHz (with Shift: 1 kHz). The new value is sent to the coil when ' +
        'you let go, not on the way.';
    return <div className={'tt-tune-plot'}>
        <div className={'tt-scope-canvas-panel tt-tune-canvas-panel'}>
            <CanvasComponent
                render={render}
                renderDeps={[sweep, props.result, axis.startKHz, axis.endKHz, props.outdated, markerX, markerSide,
                    !!drag, perDiv, size.width, size.height]}
            />
            <div
                ref={layer}
                className={'tt-scope-cursor-layer'}
                style={{cursor: drag && !drag.keys ? 'ew-resize' : mouse && nearMarker(mouse.x) ? 'ew-resize' : 'crosshair'}}
                onPointerDown={(ev) => {
                    const x = ev.clientX - ev.currentTarget.getBoundingClientRect().left;
                    if (nearMarker(x)) {
                        startDrag(ev);
                    }
                }}
                {...dragHandlers}
                onPointerMove={(ev) => {
                    if (dragging.current) {
                        moveDrag(ev);
                    } else {
                        const rect = ev.currentTarget.getBoundingClientRect();
                        setMouse({clientX: ev.clientX, clientY: ev.clientY, x: ev.clientX - rect.left});
                    }
                }}
                onPointerLeave={() => setMouse(undefined)}
            >
                {points.length === 0 && props.emptyNote && <div className={'tt-tune-empty'}>{props.emptyNote}</div>}
                {props.outdated && points.length > 0 && <div className={'tt-tune-outdated'}>
                    Grey: the last sweep ({formatKHz(sweep.info.startKHz)} to {formatKHz(sweep.info.endKHz)}), measured
                    before the range was changed
                </div>}
                {hoverPoint && <>
                    <div className={'tt-scope-hover-line'} style={{left: xOf(hoverPoint.kHz)}}/>
                    <div
                        className={'tt-scope-hover-dot'}
                        style={{
                            background: cssColor(TRACE_TOKEN, '#e861e8'),
                            left: xOf(hoverPoint.kHz),
                            top: yOf(hoverPoint.amps),
                        }}
                    />
                    <div
                        className={'tt-scope-hover'}
                        style={hoverPopupStyle(mouse.clientX, mouse.clientY, layer.current?.ownerDocument.defaultView || window)}
                    >
                        <div className={'tt-scope-hover-time'}>{formatKHz(hoverPoint.kHz)}</div>
                        <div className={'tt-scope-hover-row'}>
                            <span className={'tt-scope-stat-swatch'} style={{background: cssColor(TRACE_TOKEN, '#e861e8')}}/>
                            <span className={'tt-scope-hover-name'}>Primary current</span>
                            <span>{formatAmps(hoverPoint.amps)}</span>
                        </div>
                    </div>
                </>}
                {placed.map(({peak, left, top}) => <div
                    key={peak.index}
                    className={'tt-tune-peak' + (peak.recommended ? ' tt-tune-peak-recommended' : '')}
                    style={{left, top}}
                    onPointerDown={(ev) => ev.stopPropagation()}
                    onPointerMove={(ev) => {
                        ev.stopPropagation();
                        setMouse(undefined);
                    }}
                >
                    <div className={'tt-tune-peak-values'}>
                        <b>{formatKHz(peak.kHz)}</b><span>{formatAmps(peak.amps)}</span>
                    </div>
                    <div className={'tt-tune-peak-actions'}>
                        {peak.recommended ?
                            <Hint hint={props.result.peaks.length === 2 ?
                                'Recommended: the lower of the two peaks (the lower pole), the usual start frequency ' +
                                'of a coil with its secondary in place. If the coil runs badly there, try values ' +
                                'nearby or the upper peak.' :
                                'Recommended: the only clear peak of the sweep.'}>
                                <span className={'tt-tune-peak-note tt-tune-peak-rec'}>Recommended</span>
                            </Hint> :
                            peak.edge ?
                                <Hint hint={'This peak is at the very ' + (peak.edge === 'start' ? 'start' : 'end') +
                                    ' of the sweep range, so the resonance may be outside the range: widen the range ' +
                                    'and sweep again.'}>
                                    <span className={'tt-tune-peak-note tt-tune-peak-edge'}>
                                        <Icon name={'exclamation-triangle'}/> Range edge
                                    </span>
                                </Hint> :
                                <span className={'tt-tune-peak-note'}>Peak</span>}
                        <Hint hint={!props.canSet ? 'The start frequency can\'t be changed right now' :
                            `Use this peak: sets the coil's start frequency to ${formatKHz(peak.kHz)}. It is used ` +
                            'at once; "Save to EEPROM" keeps it when the UD3 is switched off.'}>
                            <button
                                type={'button'}
                                className={'tt-tune-peak-use'}
                                disabled={!props.canSet}
                                onClick={() => props.onSetStartFreq(peak.kHz)}
                            >Use</button>
                        </Hint>
                    </div>
                </div>)}
                {drag && markerX !== undefined && <div
                    className={'tt-tune-drag-readout'}
                    style={markerX > size.width / 2 ? {right: size.width - markerX + 8} : {left: markerX + 8}}
                >
                    <b>{formatKHz(drag.kHz)}</b>
                    <span>{drag.snapped ? 'on the peak' : drag.keys ? 'sent when you stop' : 'let go to send it'}</span>
                </div>}
            </div>
        </div>
        <div className={'tt-tune-marker-track'}>
            {markerX !== undefined && <>
                <span className={'tt-tune-marker-tip'} style={{left: Math.max(4, Math.min(size.width - 4, markerX))}}/>
                <Hint hint={tagHint} placement={'bottom'} className={'tt-tune-marker-anchor'} style={{left: tagLeft}}
                    suppress={!!drag}>
                    <div
                        ref={tag}
                        className={'tt-tune-marker-tag' + (drag ? ' tt-tune-marker-tag-moving' : '') +
                            (props.canSet ? '' : ' tt-tune-marker-tag-fixed')}
                        role={'slider'}
                        tabIndex={props.canSet ? 0 : -1}
                        aria-label={'Start frequency'}
                        aria-valuemin={axis.startKHz}
                        aria-valuemax={axis.endKHz}
                        aria-valuenow={shownFreq}
                        aria-valuetext={tagText}
                        onPointerDown={startDrag}
                        {...dragHandlers}
                        onKeyDown={onTagKey}
                        onBlur={() => drag?.keys && commitKeys(drag.kHz)}
                    >
                        {markerSide === 'below' && <Icon name={'caret-left-fill'}/>}
                        {tagText}
                        {markerSide === 'above' && <Icon name={'caret-right-fill'}/>}
                    </div>
                </Hint>
            </>}
        </div>
        <div className={'tt-tune-axis'}>
            <span className={'tt-tune-axis-end tt-tune-axis-start'}>{props.rangeStart}</span>
            {ticks.map((tick) => <span className={'tt-tune-axis-tick'} key={tick.x} style={{left: tick.x}}>
                {kHzText(tick.kHz)}
            </span>)}
            <span className={'tt-tune-axis-end tt-tune-axis-stop'}>{props.rangeEnd}</span>
        </div>
    </div>;
}
