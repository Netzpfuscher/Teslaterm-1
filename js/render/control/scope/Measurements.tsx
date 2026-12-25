import React, {useEffect, useRef, useState} from "react";
import {Dropdown, Form} from "react-bootstrap";
import {TTDropdown} from "../../TTDropdown";
import {Hint, Icon} from "../../TTWidgets";
import {
    moveChannel, panBy, rescaleChannel, sampleToX, ScopeView, valueToY, xToSample, yToValue, zoomTime, ChannelScale,
} from "./ScopeView";
import {BLOCK} from "./ScopeMemory";
import {Measured, measuredFrom, OscilloscopeTrace} from "./Trace";
import {ZERO_TAG_WIDTH, zeroTagY} from "./Traces";

/*
 * Scope measurements and cursors. Positions in time are counted in samples from the newest sample (ScopeView.ts maps
 * them to pixels), so a cursor stays where it is on the screen while the picture rolls under it, like on a real
 * scope. Level cursors belong to one channel and are in its unit.
 */

export interface LevelCursors {
    channel: string;
    values: [number, number];
}

export interface CursorState {
    // X1, X2 in samples from the right edge; undefined: time cursors off
    time?: [number, number];
    level?: LevelCursors;
}

export type MeasureRange = 'cursors' | 'screen' | 'reset';

export type MeasurementKind = 'mean' | 'min' | 'max' | 'pp' | 'rms' | 'x1' | 'x2' | 'delta';

const MEASUREMENTS: Array<{kind: MeasurementKind, label: string, hint: string, needsCursors?: boolean}> = [
    {hint: 'Average value', kind: 'mean', label: 'Mean'},
    {hint: 'Lowest value', kind: 'min', label: 'Min'},
    {hint: 'Highest value', kind: 'max', label: 'Max'},
    {hint: 'Peak to peak: highest minus lowest value', kind: 'pp', label: 'Pk-Pk'},
    {hint: 'Root mean square of the values', kind: 'rms', label: 'RMS'},
    {hint: 'Value at time cursor X1', kind: 'x1', label: '@X1', needsCursors: true},
    {hint: 'Value at time cursor X2', kind: 'x2', label: '@X2', needsCursors: true},
    {hint: 'Change from X1 to X2 (value at X2 minus value at X1)', kind: 'delta', label: 'ΔX'},
];
const DEFAULT_MEASUREMENTS: MeasurementKind[] = ['mean', 'min', 'max', 'rms'];
const MEASUREMENT_STORAGE = 'tt-scope-measurements';
const RANGE_STORAGE = 'tt-scope-measure-range';

// How close (pixels) the mouse has to be to grab a cursor
const GRAB_DISTANCE = 7;

export interface MeasuredValues extends Measured {
    x1?: number;
    x2?: number;
    delta?: number;
}

export function valueAt(trace: OscilloscopeTrace, fromRight: number) {
    return trace.valueFromRight(fromRight);
}

/** screen: the oldest and the newest sample on the screen, in samples from the newest sample */
export function measure(
    trace: OscilloscopeTrace, range: MeasureRange, cursors: CursorState, screen: [number, number],
): MeasuredValues | undefined {
    let result: MeasuredValues | undefined;
    if (range === 'reset') {
        result = measuredFrom(trace.memory.statsSinceReset());
    } else if (range === 'cursors' && cursors.time) {
        result = measuredFrom(trace.spanFromRight(cursors.time[0], cursors.time[1]));
    } else {
        result = measuredFrom(trace.spanFromRight(screen[0], screen[1]));
    }
    if (result && cursors.time) {
        const x1 = valueAt(trace, cursors.time[0]);
        const x2 = valueAt(trace, cursors.time[1]);
        result = {...result, delta: x1 !== undefined && x2 !== undefined ? x2 - x1 : undefined, x1, x2};
    }
    return result;
}

/** approximate: measured from min/max blocks (older than the full-resolution memory), shown with "≈" */
export function formatValue(value: number | undefined, unit?: string, approximate?: boolean) {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    const magnitude = Math.abs(value);
    const text = (approximate ? '≈' : '') +
        (magnitude >= 1000 ? value.toFixed(0) : magnitude >= 100 ? value.toFixed(1) : value.toFixed(2));
    return unit ? `${text} ${unit}` : text;
}

/** A time: ms below a second, s below a minute, then m:ss.s (h:mm:ss from an hour on; the memory holds hours) */
export function formatSeconds(seconds: number | undefined) {
    if (seconds === undefined || !Number.isFinite(seconds)) {
        return '—';
    }
    const magnitude = Math.abs(seconds);
    if (magnitude < 1) {
        return `${(seconds * 1000).toFixed(0)} ms`;
    }
    if (magnitude < 60) {
        return `${seconds.toFixed(2)} s`;
    }
    const sign = seconds < 0 ? '-' : '';
    const h = Math.floor(magnitude / 3600);
    const m = Math.floor(magnitude / 60) % 60;
    const rest = magnitude % 60;
    const two = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${sign}${h}:${two(m)}:${two(Math.floor(rest))}` :
        `${sign}${m}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`;
}

function formatFrequency(hz: number | undefined) {
    return hz === undefined || !Number.isFinite(hz) ? '—' : hz >= 1 ? `${hz.toFixed(2)} Hz` : `${(hz * 1000).toFixed(0)} mHz`;
}

export function useMeasurementSettings() {
    const [kinds, setKinds] = useState<MeasurementKind[]>(() => {
        try {
            const saved = JSON.parse(localStorage.getItem(MEASUREMENT_STORAGE) || 'null');
            if (Array.isArray(saved) && saved.every((k) => MEASUREMENTS.some((m) => m.kind === k))) {
                return saved;
            }
        } catch (_) {
            // Ignore invalid local settings
        }
        return DEFAULT_MEASUREMENTS;
    });
    const [range, setRange] = useState<MeasureRange>(() => {
        const saved = localStorage.getItem(RANGE_STORAGE);
        return saved === 'cursors' || saved === 'screen' || saved === 'reset' ? saved : 'screen';
    });
    const toggleKind = (kind: MeasurementKind) => {
        const next = kinds.includes(kind) ? kinds.filter((k) => k !== kind) :
            MEASUREMENTS.map((m) => m.kind).filter((k) => k === kind || kinds.includes(k));
        setKinds(next);
        localStorage.setItem(MEASUREMENT_STORAGE, JSON.stringify(next));
    };
    const chooseRange = (r: MeasureRange) => {
        setRange(r);
        localStorage.setItem(RANGE_STORAGE, r);
    };
    return {chooseRange, kinds, range, toggleKind};
}

export type MeasurementSettings = ReturnType<typeof useMeasurementSettings>;

type CursorHandle = 'x0' | 'x1' | 'y0' | 'y1';

/**
 * Where the hover readout goes: next to the mouse, on the side of the window with more room. It is placed in the
 * window (position: fixed), so a small scope picture does not cut it off.
 */
export function hoverPopupStyle(clientX: number, clientY: number, view: Window): React.CSSProperties {
    const offset = 14;
    return {
        left: clientX,
        top: clientY,
        transform: `translate(${clientX > view.innerWidth / 2 ? `calc(-100% - ${offset}px)` : `${offset}px`}, ` +
            `${clientY > view.innerHeight / 2 ? `calc(-100% - ${offset}px)` : `${offset}px`})`,
    };
}

/**
 * Transparent layer over the scope canvas: drags the cursors, scrolls (drag) and zooms (wheel) the picture, and shows
 * the values of all channels at the mouse position. The cursor lines themselves are drawn on the canvas (Traces), so
 * they line up with the traces exactly.
 */
export function CursorOverlay(props: {
    cursors: CursorState, setCursors: (c: CursorState) => void, traces: OscilloscopeTrace[],
    view: ScopeView, setView: (v: ScopeView) => void, resetView: () => void, ticksPerSecond: number | undefined,
    // Samples in the memory: how far the picture can be zoomed out and scrolled back
    history: number,
    // Selected channel; a click on a trace or on a zero tag selects that channel. Dragging the picture up or down,
    // dragging a zero tag and Ctrl+wheel change the scale and offset of a channel (setScale).
    selected?: string, onSelect: (name: string) => void,
    setScale: (name: string, scale: ChannelScale) => void,
}) {
    const ref = useRef<HTMLDivElement>(null);
    // 'pan': drag the picture (in time; up/down moves the selected channel); 'zero': drag a channel's zero tag
    const [dragging, setDragging] = useState<CursorHandle | 'pan' | 'zero'>();
    const lastPan = useRef<{x: number, y: number}>();
    // The press: where it started (without moving it is a click, which selects a channel), what it drags and, for a
    // zero tag, which channel. A ref, so the release sees it even right after the press.
    const press = useRef<{x: number, y: number, mode: CursorHandle | 'pan' | 'zero', channel?: string}>();
    const [hover, setHover] = useState<'ew-resize' | 'ns-resize' | 'pointer'>();
    const [mouse, setMouse] = useState<{
        x: number, y: number, width: number, height: number, clientX: number, clientY: number,
    }>();
    const levelTrace = props.cursors.level ?
        props.traces.find((t) => t.config.name === props.cursors.level.channel) : undefined;
    const view = props.view;
    // The wheel listener is not passive (it has to stop the page from scrolling), so it is added by hand and reads
    // the newest props from here
    const latest = useRef(props);
    latest.current = props;
    useEffect(() => {
        const element = ref.current;
        const onWheel = (ev: WheelEvent) => {
            ev.preventDefault();
            const rect = element.getBoundingClientRect();
            const x = ev.clientX - rect.left;
            const y = ev.clientY - rect.top;
            const steps = (ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaY) / 100;
            const current = latest.current.view;
            if (ev.shiftKey) {
                // Scroll in time; up/away: back in time
                latest.current.setView(panBy(current, -steps * rect.width / 10, rect.width, latest.current.history));
            } else if (ev.ctrlKey || ev.altKey) {
                // Zoom the selected channel's levels about its zero tag
                const trace = latest.current.traces.find((t) => t.config.name === latest.current.selected);
                if (trace) {
                    const perDiv = trace.config.perDiv * Math.pow(1.25, steps);
                    latest.current.setScale(trace.config.name, rescaleChannel(trace.config, perDiv));
                }
            } else {
                latest.current.setView(zoomTime(current, Math.pow(1.25, steps), x, rect.width, latest.current.history));
            }
        };
        element.addEventListener('wheel', onWheel, {passive: false});
        return () => element.removeEventListener('wheel', onWheel);
    }, []);
    const grab = (x: number, y: number, width: number, height: number) => {
        let best: {which: CursorHandle, distance: number} | undefined;
        const consider = (which: CursorHandle, distance: number) => {
            if (distance <= GRAB_DISTANCE && (!best || distance < best.distance)) {
                best = {distance, which};
            }
        };
        if (props.cursors.time) {
            consider('x0', Math.abs(sampleToX(props.cursors.time[0], width, view) - x));
            consider('x1', Math.abs(sampleToX(props.cursors.time[1], width, view) - x));
        }
        if (props.cursors.level && levelTrace) {
            consider('y0', Math.abs(valueToY(levelTrace.config, props.cursors.level.values[0], height) - y));
            consider('y1', Math.abs(valueToY(levelTrace.config, props.cursors.level.values[1], height) - y));
        }
        return best?.which;
    };
    /**
     * Channels under the mouse: zero tags at the left edge, else traces within a few pixels. Several there (traces
     * crossing, tags on top of each other): the one after the selected one, so clicking again cycles through them.
     */
    const pick = (x: number, y: number, width: number, height: number) => {
        let hits: Array<{name: string, distance: number}> = [];
        if (x <= ZERO_TAG_WIDTH) {
            hits = props.traces.map((t) => ({distance: Math.abs(zeroTagY(t.config, height) - y), name: t.config.name}))
                .filter((hit) => hit.distance <= 7);
        }
        if (hits.length === 0) {
            for (const trace of props.traces) {
                // The samples around the mouse (both neighbours when zoomed in): the trace runs between their extremes
                const newer = Math.max(0, Math.floor(xToSample(x + 3, width, view)));
                const older = Math.max(newer, Math.ceil(xToSample(x - 3, width, view)));
                const span = trace.spanFromRight(newer, older);
                if (!span) {
                    continue;
                }
                const top = valueToY(trace.config, span.max, height);
                const bottom = valueToY(trace.config, span.min, height);
                const distance = y < top ? top - y : y > bottom ? y - bottom : 0;
                if (distance <= GRAB_DISTANCE) {
                    hits.push({distance, name: trace.config.name});
                }
            }
        }
        if (hits.length === 0) {
            return undefined;
        }
        hits.sort((a, b) => a.distance - b.distance);
        const current = hits.findIndex((hit) => hit.name === props.selected);
        return current >= 0 ? hits[(current + 1) % hits.length].name : hits[0].name;
    };
    const position = (ev: React.PointerEvent) => {
        const rect = ref.current.getBoundingClientRect();
        return {
            clientX: ev.clientX, clientY: ev.clientY, height: rect.height, width: rect.width,
            x: ev.clientX - rect.left, y: ev.clientY - rect.top,
        };
    };
    const move = (which: CursorHandle, x: number, y: number, width: number, height: number) => {
        if (which === 'x0' || which === 'x1') {
            const time: [number, number] = [...props.cursors.time];
            time[which === 'x0' ? 0 : 1] = Math.max(0, Math.round(xToSample(Math.max(0, Math.min(width, x)), width, view)));
            props.setCursors({...props.cursors, time});
        } else if (levelTrace) {
            const values: [number, number] = [...props.cursors.level.values];
            values[which === 'y0' ? 0 : 1] = yToValue(levelTrace.config, Math.max(0, Math.min(height, y)), height);
            props.setCursors({...props.cursors, level: {...props.cursors.level, values}});
        }
    };
    // Values of all channels at the mouse position
    let readout: React.ReactNode;
    if (mouse && dragging !== 'pan' && props.traces.length > 0) {
        const fromRight = Math.max(0, Math.round(xToSample(mouse.x, mouse.width, view)));
        const x = sampleToX(fromRight, mouse.width, view);
        const seconds = props.ticksPerSecond ? -fromRight / props.ticksPerSecond : undefined;
        const rows = props.traces.map((trace) => ({
            exact: trace.isExactFromRight(fromRight), trace, value: valueAt(trace, fromRight),
        }));
        if (rows.some((row) => row.value !== undefined)) {
            readout = <>
                <div className={'tt-scope-hover-line'} style={{left: x}}/>
                {rows.map(({trace, value}) => value !== undefined && <div
                    key={trace.config.name}
                    className={'tt-scope-hover-dot'}
                    style={{background: trace.config.wavecolor, left: x, top: valueToY(trace.config, value, mouse.height)}}
                />)}
                <div className={'tt-scope-hover'} style={hoverPopupStyle(mouse.clientX, mouse.clientY, ref.current?.ownerDocument.defaultView || window)}>
                    <div className={'tt-scope-hover-time'}>
                        {seconds === undefined ? `${fromRight} samples ago` : `t = ${formatSeconds(seconds)}`}
                    </div>
                    {rows.map(({trace, value, exact}) => <div className={'tt-scope-hover-row'} key={trace.config.name}>
                        <span className={'tt-scope-stat-swatch'} style={{background: trace.config.wavecolor}}/>
                        <span className={'tt-scope-hover-name'}>{trace.config.name}</span>
                        <span style={{color: trace.config.wavecolor}}>
                            {formatValue(value, trace.config.unit, !exact)}
                        </span>
                    </div>)}
                    {rows.some((row) => row.value !== undefined && !row.exact) && <div className={'tt-scope-hover-time'}>
                        ≈ older than the full-resolution memory: mean of {BLOCK} samples
                    </div>}
                </div>
            </>;
        }
    }
    return <div
        ref={ref}
        className={'tt-scope-cursor-layer'}
        style={{cursor: dragging === 'pan' ? 'grabbing' : dragging === 'zero' ? 'ns-resize' :
            dragging ? (dragging.startsWith('x') ? 'ew-resize' : 'ns-resize') : hover || 'crosshair'}}
        title={'Click a trace or a zero tag (left edge; an arrow at the top or bottom when that channel\'s zero is ' +
            'off the screen): select that channel · Drag a zero tag: move that channel · ' +
            'Wheel: zoom in time · Ctrl+wheel: zoom the selected channel · Drag: scroll in time (up/down: move the ' +
            'selected channel) · Shift+wheel: scroll · Double-click: back to the default scale'}
        onPointerDown={(ev) => {
            if (ev.button !== 0) {
                return;
            }
            const p = position(ev);
            const which = grab(p.x, p.y, p.width, p.height);
            // On a zero tag: drag the one on top (the selected channel when it is there)
            const tags = which || p.x > ZERO_TAG_WIDTH ? [] : props.traces.filter((t) =>
                Math.abs(zeroTagY(t.config, p.height) - p.y) <= 7).map((t) => t.config.name);
            const tag = tags.includes(props.selected) ? props.selected : tags[tags.length - 1];
            const mode = which || (tag ? 'zero' : 'pan');
            setDragging(mode);
            lastPan.current = {x: ev.clientX, y: ev.clientY};
            press.current = {channel: tag, mode, x: ev.clientX, y: ev.clientY};
            try {
                ref.current.setPointerCapture(ev.pointerId);
            } catch (_) {
                // No such pointer (any more): the drag still works while the mouse is over the picture
            }
            ev.preventDefault();
        }}
        onPointerMove={(ev) => {
            const p = position(ev);
            setMouse(p);
            const mode = press.current?.mode;
            if (mode === 'pan' || mode === 'zero') {
                const dx = ev.clientX - lastPan.current.x;
                const dy = ev.clientY - lastPan.current.y;
                lastPan.current = {x: ev.clientX, y: ev.clientY};
                // Up / down moves a channel: the dragged zero tag's, or the selected one when dragging the picture
                const channel = mode === 'zero' ? press.current.channel : props.selected;
                const trace = props.traces.find((t) => t.config.name === channel);
                if (dy !== 0 && trace) {
                    props.setScale(trace.config.name, moveChannel(trace.config, dy, p.height));
                }
                if (mode === 'pan' && dx !== 0) {
                    props.setView(panBy(view, dx, p.width, props.history));
                }
            } else if (mode) {
                move(mode, p.x, p.y, p.width, p.height);
            } else {
                const which = grab(p.x, p.y, p.width, p.height);
                setHover(which ? (which.startsWith('x') ? 'ew-resize' : 'ns-resize') :
                    p.x <= ZERO_TAG_WIDTH && pick(p.x, p.y, p.width, p.height) ? 'ns-resize' :
                    pick(p.x, p.y, p.width, p.height) ? 'pointer' : undefined);
            }
        }}
        onPointerUp={(ev) => {
            const down = press.current;
            press.current = undefined;
            if (down && (down.mode === 'pan' || down.mode === 'zero') &&
                Math.hypot(ev.clientX - down.x, ev.clientY - down.y) < 4) {
                const p = position(ev);
                const name = pick(p.x, p.y, p.width, p.height);
                if (name) {
                    props.onSelect(name);
                }
            }
            setDragging(undefined);
            if (ref.current.hasPointerCapture(ev.pointerId)) {
                ref.current.releasePointerCapture(ev.pointerId);
            }
        }}
        onLostPointerCapture={() => {
            press.current = undefined;
            setDragging(undefined);
        }}
        onPointerLeave={() => {
            if (!dragging) {
                setMouse(undefined);
            }
        }}
        onDoubleClick={props.resetView}
    >{readout}</div>;
}

function RangeButton(props: {value: MeasureRange, settings: MeasurementSettings, label: string, hint: string,
    disabled?: boolean}) {
    return <Hint hint={props.hint}>
        <button
            type={'button'}
            className={'tt-chip-btn' + (props.settings.range === props.value ? ' tt-chip-btn-on' : '')}
            aria-pressed={props.settings.range === props.value}
            disabled={props.disabled}
            onClick={() => props.settings.chooseRange(props.value)}
        >{props.label}</button>
    </Hint>;
}

/** Cursor switches, cursor readouts and the measurements per channel (below the scope picture) */
export function MeasurementPanel(props: {
    traces: OscilloscopeTrace[], cursors: CursorState, setCursors: (c: CursorState) => void,
    settings: MeasurementSettings, screen: [number, number], ticksPerSecond: number | undefined,
    // Height of the screen in pixels: the level cursors start at a quarter and three quarters of it
    screenHeight: number,
    clearStats: () => void,
    // Selected channel: its card is highlighted; clicking a card selects its channel
    selected?: string, onSelect?: (name: string) => void,
}) {
    const {cursors, settings, traces} = props;
    const levelTrace = cursors.level ? traces.find((t) => t.config.name === cursors.level.channel) : undefined;
    // Level cursors of a channel that is gone (hidden or switched): off
    useEffect(() => {
        if (cursors.level && !levelTrace && traces.length > 0) {
            props.setCursors({...cursors, level: undefined});
        }
    }, [cursors.level?.channel, traces.map((t) => t.config.name).join()]);
    const toggleTime = () => props.setCursors({
        ...cursors,
        time: cursors.time ? undefined : [
            Math.round(props.screen[0] + (props.screen[1] - props.screen[0]) * 2 / 3),
            Math.round(props.screen[0] + (props.screen[1] - props.screen[0]) / 3),
        ],
    });
    const setLevelChannel = (name: string | undefined) => {
        const trace = traces.find((t) => t.config.name === name);
        if (!trace) {
            props.setCursors({...cursors, level: undefined});
            return;
        }
        const value = (fraction: number) => yToValue(trace.config, props.screenHeight * (1 - fraction), props.screenHeight);
        props.setCursors({...cursors, level: {channel: name, values: [value(0.25), value(0.75)]}});
    };
    const seconds = (samples: number) => props.ticksPerSecond ? samples / props.ticksPerSecond : undefined;
    const dt = cursors.time ? seconds(cursors.time[0] - cursors.time[1]) : undefined;
    const shownKinds = MEASUREMENTS.filter((m) => settings.kinds.includes(m.kind) &&
        (!m.needsCursors && m.kind !== 'delta' || cursors.time));
    const rangeLabel = settings.range === 'cursors' && cursors.time ? 'between X1 and X2' :
        settings.range === 'reset' ? 'since the last reset' : 'on the screen';
    return <div className={'tt-scope-measure'}>
        <div className={'tt-scope-measure-bar'}>
            <Hint hint={'Two vertical cursors (X1, X2): drag them in the picture. Measures the time between them, ' +
                'the values there, and (range "Cursors") everything between them.'}>
                <button
                    type={'button'}
                    className={'tt-chip-btn' + (cursors.time ? ' tt-chip-btn-on' : '')}
                    aria-pressed={!!cursors.time}
                    onClick={toggleTime}
                ><Icon name={'distribute-horizontal'}/> X cursors</button>
            </Hint>
            <Hint hint={'Two horizontal cursors (Y1, Y2) on one channel, in its unit: drag them in the picture.'}>
                <select
                    className={'form-select form-select-sm tt-scope-select'}
                    value={cursors.level?.channel ?? ''}
                    onChange={(ev) => setLevelChannel(ev.target.value || undefined)}
                    aria-label={'Level cursors'}
                >
                    <option value={''}>Y cursors off</option>
                    {traces.map((t) => <option key={t.config.name} value={t.config.name}>
                        Y cursors: {t.config.name}
                    </option>)}
                </select>
            </Hint>
            <span className={'tt-scope-measure-readouts'}>
                {cursors.time && <>
                    <span><b>X1</b> {formatSeconds(seconds(-cursors.time[0]))}</span>
                    <span><b>X2</b> {formatSeconds(seconds(-cursors.time[1]))}</span>
                    <Hint hint={'Time from X1 to X2, and its inverse'}>
                        <span><b>ΔT</b> {formatSeconds(dt)} <b>1/ΔT</b> {formatFrequency(dt ? 1 / Math.abs(dt) : undefined)}</span>
                    </Hint>
                </>}
                {cursors.level && levelTrace && <>
                    <span><b>Y1</b> {formatValue(cursors.level.values[0], levelTrace.config.unit)}</span>
                    <span><b>Y2</b> {formatValue(cursors.level.values[1], levelTrace.config.unit)}</span>
                    <span><b>ΔY</b> {formatValue(cursors.level.values[1] - cursors.level.values[0],
                        levelTrace.config.unit)}</span>
                </>}
            </span>
            <span className={'tt-scope-measure-range'}>
                <span className={'tt-scope-measure-label'}>Measure</span>
                <span className={'tt-scope-measure-group'}>
                    <RangeButton value={'screen'} settings={settings} label={'Screen'}
                        hint={'Measure everything on the screen'}/>
                    <RangeButton value={'cursors'} settings={settings} label={'Cursors'} disabled={!cursors.time}
                        hint={'Measure between the time cursors X1 and X2 (switch them on first)'}/>
                    <RangeButton value={'reset'} settings={settings} label={'Since reset'}
                        hint={'Measure everything since the last reset (also what scrolled off the screen)'}/>
                </span>
                {settings.range === 'reset' && <Hint hint={'Start the "since reset" measurements again'}>
                    <button type={'button'} className={'tt-chip-btn'} aria-label={'Reset'} onClick={props.clearStats}>
                        <Icon name={'arrow-counterclockwise'}/>
                    </button>
                </Hint>}
                <TTDropdown
                    title={<><Icon name={'list-check'}/> Values</>}
                    ariaLabel={'Choose the measurements'}
                    variant={'outline-secondary'}
                    className={'tt-scope-measure-values'}
                    menuMinWidth={220}
                >
                    {MEASUREMENTS.map((m) => <Dropdown.ItemText key={m.kind}>
                        <Form.Check
                            type={'checkbox'}
                            id={'tt-measure-' + m.kind}
                            checked={settings.kinds.includes(m.kind)}
                            onChange={() => settings.toggleKind(m.kind)}
                            label={<span title={m.hint}>{m.label}{m.needsCursors || m.kind === 'delta' ?
                                ' (time cursors)' : ''}</span>}
                        />
                    </Dropdown.ItemText>)}
                </TTDropdown>
            </span>
        </div>
        {traces.length === 0 ? <span className={'tt-scope-stats-empty'}>No active channels</span> :
            <div className={'tt-scope-stats tt-scope-measure-cards'} aria-label={'Measured ' + rangeLabel}>
                {traces.map((trace) => {
                    const result = measure(trace, settings.range, cursors, props.screen);
                    const isSelected = trace.config.name === props.selected;
                    return <div
                        className={'tt-scope-stat-card' + (isSelected ? ' tt-scope-stat-card-selected' : '')}
                        key={trace.config.name}
                        style={{'--tt-channel-color': trace.config.wavecolor} as React.CSSProperties}
                        role={'button'}
                        tabIndex={0}
                        aria-pressed={isSelected}
                        title={'Click to select this channel (its zero mark comes to the top)'}
                        onClick={() => props.onSelect?.(trace.config.name)}
                        onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && props.onSelect?.(trace.config.name)}
                    >
                        <div className={'tt-scope-stat-heading'}>
                            <span className={'tt-scope-stat-swatch'} style={{background: trace.config.wavecolor}}/>
                            <span className={'tt-scope-stat-name'}>{trace.config.name}</span>
                            <span className={'tt-scope-stat-unit'}>{trace.config.unit}</span>
                        </div>
                        <div className={'tt-scope-stat-values'}>
                            {shownKinds.map((m) => <span key={m.kind} title={m.hint + ', measured ' + rangeLabel}>
                                <b>{m.label}</b>
                                <span style={{color: trace.config.wavecolor}}>
                                    {formatValue(result?.[m.kind], undefined, result && !result.exact &&
                                        !(m.kind === 'min' || m.kind === 'max' || m.kind === 'pp'))}
                                </span>
                            </span>)}
                        </div>
                    </div>;
                })}
            </div>}
    </div>;
}
