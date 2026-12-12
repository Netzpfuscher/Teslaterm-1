import React, {useEffect, useRef, useState} from "react";
import {Dropdown, Form} from "react-bootstrap";
import {TTDropdown} from "../../TTDropdown";
import {Hint, Icon} from "../../TTWidgets";
import {NUM_VERTICAL_DIVS, OscilloscopeTrace, TraceConfig} from "./Trace";

/*
 * Scope measurements and cursors. Positions in time are counted in samples from the right edge of the display (the
 * newest sample; one sample per pixel), so a cursor stays where it is on the screen while the picture rolls under it,
 * like on a real scope. Level cursors belong to one channel and are in its unit.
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

export interface Measured {
    mean: number;
    min: number;
    max: number;
    pp: number;
    rms: number;
    x1?: number;
    x2?: number;
    delta?: number;
}

/** Index in trace.data of the sample this many samples from the right edge, undefined if there is none */
function sampleIndex(trace: OscilloscopeTrace, fromRight: number) {
    const index = trace.data.length - 1 - Math.round(fromRight);
    return index >= 0 && index < trace.data.length ? index : undefined;
}

export function valueAt(trace: OscilloscopeTrace, fromRight: number) {
    const index = sampleIndex(trace, fromRight);
    return index === undefined ? undefined : trace.data[index];
}

/** Measurements of the samples between two positions (samples from the right edge, both included) */
function measureSpan(trace: OscilloscopeTrace, fromRightA: number, fromRightB: number): Measured | undefined {
    const newest = Math.max(0, Math.round(Math.min(fromRightA, fromRightB)));
    const oldest = Math.round(Math.max(fromRightA, fromRightB));
    const last = trace.data.length - 1 - newest;
    const first = Math.max(0, trace.data.length - 1 - oldest);
    if (last < first) {
        return undefined;
    }
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let sum = 0;
    let squares = 0;
    for (let i = first; i <= last; ++i) {
        const v = trace.data[i];
        min = Math.min(min, v);
        max = Math.max(max, v);
        sum += v;
        squares += v * v;
    }
    const n = last - first + 1;
    return {max, mean: sum / n, min, pp: max - min, rms: Math.sqrt(squares / n)};
}

export function measure(
    trace: OscilloscopeTrace, range: MeasureRange, cursors: CursorState, screenSamples: number,
): Measured | undefined {
    let result: Measured | undefined;
    if (range === 'reset') {
        const stats = trace.stats;
        result = stats.samples > 0 ? {
            max: stats.max, mean: stats.mean, min: stats.min, pp: stats.max - stats.min, rms: stats.rms,
        } : undefined;
    } else if (range === 'cursors' && cursors.time) {
        result = measureSpan(trace, cursors.time[0], cursors.time[1]);
    } else {
        result = measureSpan(trace, 0, Math.max(0, screenSamples - 1));
    }
    if (result && cursors.time) {
        const x1 = valueAt(trace, cursors.time[0]);
        const x2 = valueAt(trace, cursors.time[1]);
        result = {...result, delta: x1 !== undefined && x2 !== undefined ? x2 - x1 : undefined, x1, x2};
    }
    return result;
}

export function formatValue(value: number | undefined, unit?: string) {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    const magnitude = Math.abs(value);
    const text = magnitude >= 1000 ? value.toFixed(0) : magnitude >= 100 ? value.toFixed(1) : value.toFixed(2);
    return unit ? `${text} ${unit}` : text;
}

export function formatSeconds(seconds: number | undefined) {
    if (seconds === undefined || !Number.isFinite(seconds)) {
        return '—';
    }
    return Math.abs(seconds) >= 1 ? `${seconds.toFixed(2)} s` : `${(seconds * 1000).toFixed(0)} ms`;
}

function formatFrequency(hz: number | undefined) {
    return hz === undefined || !Number.isFinite(hz) ? '—' : hz >= 1 ? `${hz.toFixed(2)} Hz` : `${(hz * 1000).toFixed(0)} mHz`;
}

/** y pixel of a value of a channel (as drawTrace draws it) */
export function valueToY(config: TraceConfig, value: number, height: number) {
    return height - (value - config.visualOffset) / config.perDiv * height / NUM_VERTICAL_DIVS;
}

function yToValue(config: TraceConfig, y: number, height: number) {
    return (height - y) / height * NUM_VERTICAL_DIVS * config.perDiv + config.visualOffset;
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

/**
 * Transparent layer over the scope canvas: drags the cursors. The cursor lines themselves are drawn on the canvas
 * (Traces), so they line up with the traces exactly.
 */
export function CursorOverlay(props: {
    cursors: CursorState, setCursors: (c: CursorState) => void, traces: OscilloscopeTrace[],
}) {
    const ref = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState<'x0' | 'x1' | 'y0' | 'y1'>();
    const [hover, setHover] = useState<'ew-resize' | 'ns-resize'>();
    const levelTrace = props.cursors.level ?
        props.traces.find((t) => t.config.name === props.cursors.level.channel) : undefined;
    const grab = (x: number, y: number, width: number, height: number) => {
        let best: {which: 'x0' | 'x1' | 'y0' | 'y1', distance: number} | undefined;
        const consider = (which: 'x0' | 'x1' | 'y0' | 'y1', distance: number) => {
            if (distance <= GRAB_DISTANCE && (!best || distance < best.distance)) {
                best = {distance, which};
            }
        };
        if (props.cursors.time) {
            consider('x0', Math.abs(width - props.cursors.time[0] - x));
            consider('x1', Math.abs(width - props.cursors.time[1] - x));
        }
        if (props.cursors.level && levelTrace) {
            consider('y0', Math.abs(valueToY(levelTrace.config, props.cursors.level.values[0], height) - y));
            consider('y1', Math.abs(valueToY(levelTrace.config, props.cursors.level.values[1], height) - y));
        }
        return best?.which;
    };
    const position = (ev: React.PointerEvent) => {
        const rect = ref.current.getBoundingClientRect();
        return {height: rect.height, width: rect.width, x: ev.clientX - rect.left, y: ev.clientY - rect.top};
    };
    const move = (which: 'x0' | 'x1' | 'y0' | 'y1', x: number, y: number, width: number, height: number) => {
        if (which === 'x0' || which === 'x1') {
            const time: [number, number] = [...props.cursors.time];
            time[which === 'x0' ? 0 : 1] = Math.round(Math.max(0, Math.min(width, width - x)));
            props.setCursors({...props.cursors, time});
        } else if (levelTrace) {
            const values: [number, number] = [...props.cursors.level.values];
            values[which === 'y0' ? 0 : 1] = yToValue(levelTrace.config, Math.max(0, Math.min(height, y)), height);
            props.setCursors({...props.cursors, level: {...props.cursors.level, values}});
        }
    };
    return <div
        ref={ref}
        className={'tt-scope-cursor-layer'}
        style={{cursor: dragging ? (dragging.startsWith('x') ? 'ew-resize' : 'ns-resize') : hover}}
        onPointerDown={(ev) => {
            const p = position(ev);
            const which = grab(p.x, p.y, p.width, p.height);
            if (which) {
                setDragging(which);
                ref.current.setPointerCapture(ev.pointerId);
                ev.preventDefault();
            }
        }}
        onPointerMove={(ev) => {
            const p = position(ev);
            if (dragging) {
                move(dragging, p.x, p.y, p.width, p.height);
            } else {
                const which = grab(p.x, p.y, p.width, p.height);
                setHover(which ? (which.startsWith('x') ? 'ew-resize' : 'ns-resize') : undefined);
            }
        }}
        onPointerUp={(ev) => {
            if (dragging) {
                ref.current.releasePointerCapture(ev.pointerId);
                setDragging(undefined);
            }
        }}
    />;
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

/** Cursor switches, cursor readouts and the measurement table (below the scope picture) */
export function MeasurementPanel(props: {
    traces: OscilloscopeTrace[], cursors: CursorState, setCursors: (c: CursorState) => void,
    settings: MeasurementSettings, screenSamples: number, ticksPerSecond: number | undefined,
    clearStats: () => void,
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
            Math.round(props.screenSamples * 2 / 3), Math.round(props.screenSamples / 3),
        ],
    });
    const setLevelChannel = (name: string | undefined) => {
        const trace = traces.find((t) => t.config.name === name);
        if (!trace) {
            props.setCursors({...cursors, level: undefined});
            return;
        }
        const span = trace.config.perDiv * NUM_VERTICAL_DIVS;
        const bottom = trace.config.visualOffset;
        props.setCursors({...cursors, level: {channel: name, values: [bottom + span * 0.25, bottom + span * 0.75]}});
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
            <div className={'tt-scope-measure-table-wrap'}><table className={'tt-scope-measure-table'}>
                <caption>Measured {rangeLabel}</caption>
                <thead><tr>
                    <th/>
                    {shownKinds.map((m) => <th key={m.kind} title={m.hint}>{m.label}</th>)}
                </tr></thead>
                <tbody>{traces.map((trace) => {
                    const result = measure(trace, settings.range, cursors, props.screenSamples);
                    return <tr key={trace.config.name}>
                        <th>
                            <span className={'tt-scope-stat-swatch'} style={{background: trace.config.wavecolor}}/>
                            {trace.config.name}
                        </th>
                        {shownKinds.map((m) => <td key={m.kind} style={{color: trace.config.wavecolor}}>
                            {formatValue(result?.[m.kind], trace.config.unit)}
                        </td>)}
                    </tr>;
                })}</tbody>
            </table></div>}
    </div>;
}
