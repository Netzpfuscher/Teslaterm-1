import React, {CSSProperties, useEffect, useRef, useState} from "react";
import {Placement} from "react-bootstrap/types";
import {Hint, Icon} from "../TTWidgets";
import {CoilStatus, statusIcon} from "./CoilModel";

/**
 * True if a click came from the keyboard (Enter/Space on a focused button). Buttons that start output ignore those:
 * starting output never happens from a stray key.
 */
export function isKeyboardClick(ev: React.MouseEvent) {
    return ev.detail === 0;
}

export interface HoldButtonProps {
    holdMs: number;
    onComplete: () => any;
    // A click that was released too early, e.g. to show "hold the button" hint
    onTooShort?: () => any;
    className?: string;
    // Direction the fill grows in
    fill?: 'up' | 'right';
    hint?: React.ReactNode;
    placement?: Placement;
    disabled?: boolean;
    label?: string;
    children: React.ReactNode;
}

/** Button that has to be held down until the fill completes (deliberate actions like arming) */
export function HoldButton(props: HoldButtonProps) {
    const [progress, setProgress] = useState(0);
    const timer = useRef<number>(undefined);
    const start = useRef(0);
    const stop = (completed: boolean) => {
        if (timer.current !== undefined) {
            window.clearInterval(timer.current);
            timer.current = undefined;
            if (!completed && Date.now() - start.current < 300) {
                props.onTooShort?.();
            }
        }
        setProgress(0);
    };
    useEffect(() => () => stop(true), []);
    const fillStyle: CSSProperties = props.fill === 'up' ?
        {height: `${progress}%`, left: 0, right: 0, bottom: 0} :
        {width: `${progress}%`, left: 0, top: 0, bottom: 0};
    return <Hint hint={props.hint} placement={props.placement}>
        <button
            type={'button'}
            className={'tt-hold ' + (props.className || '')}
            disabled={props.disabled}
            aria-label={props.label}
            onPointerDown={(ev) => {
                if (ev.button !== 0) {
                    return;
                }
                start.current = Date.now();
                window.clearInterval(timer.current);
                timer.current = window.setInterval(() => {
                    const p = Math.min(100, (Date.now() - start.current) / props.holdMs * 100);
                    if (p >= 100) {
                        stop(true);
                        props.onComplete();
                    } else {
                        setProgress(p);
                    }
                }, 25);
            }}
            onPointerUp={() => stop(false)}
            onPointerLeave={() => stop(false)}
            onKeyDown={(ev) => {
                // Never arm from the keyboard
                if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    props.onTooShort?.();
                }
            }}
        >
            <span className={'tt-hold-fill'} style={fillStyle}/>
            <span className={'tt-hold-content'}>{props.children}</span>
        </button>
    </Hint>;
}

export interface FaderProps {
    label: string;
    value: number;
    min: number;
    max: number;
    // Double-click resets to this value
    defaultValue: number;
    onChange: (value: number) => any;
    // Value text under the fader
    format: (value: number) => string;
    // Live output, 0..1 of the range; shown as a meter next to the fader
    meter?: number;
    // A meter of its own next to the fader instead (e.g. an LED level meter)
    meterElement?: React.ReactNode;
    // Second line under the value, e.g. "real 200 µs"
    real?: string;
    // The real value is limited by the master
    realLimited?: boolean;
    color?: string;
    disabled?: boolean;
    hint?: React.ReactNode;
    step?: number;
    // Return false to refuse a double-click reset (e.g. it would raise the output while armed)
    allowReset?: (current: number, target: number) => boolean;
}

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

// Mouse wheel on a fader: one notch moves it by this part of its range (Shift: by its smallest step)
const WHEEL_NOTCH_FRACTION = 0.02;
// Pixel scrolling (touchpads): this many pixels count as one notch
const WHEEL_PIXELS_PER_NOTCH = 100;

/**
 * The mouse wheel moves the fader while the mouse is over it. A native listener, since React's wheel listener is passive
 * and couldn't keep the page from scrolling.
 */
export function useWheel(props: Pick<FaderProps, 'disabled' | 'max' | 'min' | 'onChange' | 'step' | 'value'>) {
    const latest = useRef(props);
    latest.current = props;
    const element = useRef<HTMLElement | null>(null);
    const pixels = useRef(0);
    const listener = useRef((ev: WheelEvent) => {
        const p = latest.current;
        if (p.disabled || p.max <= p.min) {
            return;
        }
        ev.preventDefault();
        let notches: number;
        if (ev.deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
            pixels.current += ev.deltaY;
            notches = Math.trunc(pixels.current / WHEEL_PIXELS_PER_NOTCH);
            pixels.current -= notches * WHEEL_PIXELS_PER_NOTCH;
            if (notches === 0 && Math.abs(ev.deltaY) >= WHEEL_PIXELS_PER_NOTCH / 2) {
                notches = Math.sign(ev.deltaY);
                pixels.current = 0;
            }
        } else {
            notches = Math.sign(ev.deltaY);
        }
        if (notches === 0) {
            return;
        }
        const step = p.step || 1;
        const perNotch = ev.shiftKey ? step : Math.max(step, Math.round((p.max - p.min) * WHEEL_NOTCH_FRACTION / step) * step);
        // Wheel up raises the value
        const target = clamp(Math.round((p.value - notches * perNotch) / step) * step, p.min, p.max);
        if (target !== p.value) {
            p.onChange(target);
        }
    });
    return (node: HTMLElement | null) => {
        element.current?.removeEventListener('wheel', listener.current);
        element.current = node;
        node?.addEventListener('wheel', listener.current, {passive: false});
    };
}

/** What faders and knobs share: wheel, double-click reset and the arrow keys */
function useFaderBasics(props: FaderProps) {
    const wheelRef = useWheel(props);
    return {
        ref: wheelRef,
        onDoubleClick: () => {
            if (!props.disabled && (props.allowReset?.(props.value, props.defaultValue) ?? true)) {
                props.onChange(props.defaultValue);
            }
        },
        onKeyDown: (ev: React.KeyboardEvent) => {
            if (props.disabled) {
                return;
            }
            const step = (props.step || 1) * (ev.shiftKey ? 10 : 1);
            if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') {
                props.onChange(clamp(props.value + step, props.min, props.max));
                ev.preventDefault();
            } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') {
                props.onChange(clamp(props.value - step, props.min, props.max));
                ev.preventDefault();
            }
        },
    };
}

// Dragging a level control with Shift held moves it this many times finer
const DRAG_FINE_FACTOR = 10;
// The pointer has to move this far before a level control follows it, so a click or a double-click never changes
// the value
const DRAG_DEAD_ZONE = 3;
// Knob: dragging this many pixels (up or to the right) turns it through its whole range
const KNOB_PIXELS_FULL_RANGE = 200;

/**
 * Dragging a level control (fader or knob). The value follows how far the pointer moved since it went down, starting
 * from the value it had, never where the pointer went down: a click alone changes nothing, wherever it lands. These
 * controls set output levels of a Tesla coil, so a slip of the mouse must not jump one to a far value.
 * Mouse, touch and pen all arrive as pointer events (the elements have touch-action: none).
 * @param travel how far the pointer moved in the control's direction, in pixels (positive raises the value)
 * @param fullRange the distance in pixels that covers the whole range
 */
function useDrag(
    props: FaderProps, travel: (dx: number, dy: number) => number, fullRange: (element: HTMLElement) => number,
) {
    // Where the current stretch of the drag started (a new stretch starts when Shift is pressed or released)
    const drag = useRef<{x: number, y: number, value: number, fine: boolean, moved: boolean}>(undefined);
    const stop = () => drag.current = undefined;
    return {
        ...useFaderBasics(props),
        onPointerDown: (ev: React.PointerEvent) => {
            if (props.disabled || ev.button !== 0) {
                return;
            }
            // No text selection / native drag starting from the control (those cancel the pointer)
            ev.preventDefault();
            (ev.currentTarget as HTMLElement).focus({preventScroll: true});
            (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
            drag.current = {fine: ev.shiftKey, moved: false, value: props.value, x: ev.clientX, y: ev.clientY};
        },
        onPointerMove: (ev: React.PointerEvent) => {
            const d = drag.current;
            if (!d) {
                return;
            } else if (!(ev.buttons & 1) || props.disabled) {
                // The button was released without a pointerup reaching the control: don't follow the pointer any more
                stop();
                return;
            }
            const pixels = travel(ev.clientX - d.x, ev.clientY - d.y);
            if (!d.moved) {
                if (Math.abs(pixels) < DRAG_DEAD_ZONE) {
                    return;
                }
                // Start from here, so the value doesn't jump by the dead zone
                drag.current = {...d, moved: true, x: ev.clientX, y: ev.clientY};
                return;
            }
            if (d.fine !== ev.shiftKey) {
                drag.current = {fine: ev.shiftKey, moved: true, value: props.value, x: ev.clientX, y: ev.clientY};
                return;
            }
            const length = Math.max(1, fullRange(ev.currentTarget as HTMLElement));
            const perPixel = (props.max - props.min) / length / (d.fine ? DRAG_FINE_FACTOR : 1);
            const step = props.step || 1;
            const target = clamp(Math.round((d.value + pixels * perPixel) / step) * step, props.min, props.max);
            if (target !== props.value) {
                props.onChange(target);
            }
        },
        onPointerUp: stop,
        onPointerCancel: stop,
        onLostPointerCapture: stop,
    };
}

// What every fader's hint ends with
const FADER_DRAG_HINT = 'Drag to change it (hold Shift for fine steps), or use the mouse wheel. A click alone changes ' +
    'nothing.';

function percent(props: FaderProps) {
    return props.max > props.min ? clamp((props.value - props.min) / (props.max - props.min) * 100, 0, 100) : 0;
}

/**
 * Vertical fader with an optional live output meter, value and "real" line. Dragging moves it from where it is (see
 * useDrag); double-click resets.
 */
export function VFader(props: FaderProps) {
    // Up raises; the handle travels the height of the track, so a grabbed handle stays under the pointer
    const handlers = useDrag(props, (dx, dy) => -dy, (track) => track.getBoundingClientRect().height);
    const p = percent(props);
    const color = props.color || 'var(--tt-accent)';
    return <div className={'tt-vfader' + (props.disabled ? ' tt-disabled' : '')}>
        <div className={'tt-fader-label'}>{props.label}</div>
        <Hint hint={props.hint ? <>{props.hint} {FADER_DRAG_HINT}</> : FADER_DRAG_HINT} placement={'top'}>
            <div className={'tt-vfader-body'}>
                <div
                    className={'tt-vfader-track'}
                    role={'slider'}
                    tabIndex={props.disabled ? -1 : 0}
                    aria-label={props.label}
                    aria-valuemin={props.min}
                    aria-valuemax={props.max}
                    aria-valuenow={props.value}
                    {...handlers}
                >
                    <div className={'tt-vfader-groove'}/>
                    <div className={'tt-vfader-level'} style={{background: color, height: `${p}%`}}/>
                    <div className={'tt-vfader-cap'} style={{bottom: `${p}%`}}/>
                </div>
                {props.meterElement}
                {props.meter !== undefined && props.meterElement === undefined &&
                    <div className={'tt-vfader-meter'} role={'img'} aria-label={'Live output'}>
                        <div style={{background: color, height: `${clamp(props.meter, 0, 1) * 100}%`}}/>
                    </div>}
            </div>
        </Hint>
        <div className={'tt-fader-value'} onDoubleClick={handlers.onDoubleClick}>{props.format(props.value)}</div>
        {props.real !== undefined &&
            <div className={'tt-fader-real' + (props.realLimited ? ' tt-limited' : '')}>{props.real}</div>}
    </div>;
}

// The knob's arc: 270 degrees, open at the bottom
const KNOB_ARC = 'M9.27 34.73A18 18 0 1 1 34.73 34.73';
const KNOB_SWEEP_DEGREES = 270;

/**
 * A fader as a rotary knob, for where there is no room for faders (FaderBank). Same value, range, steps, wheel, keys and
 * double-click reset as VFader; it is turned by dragging (see useDrag) and never jumps to where it was clicked. The
 * small knobs of the track list (MusicPanel.tsx) are turned the same way.
 */
export function FaderKnob(props: FaderProps) {
    const handlers = useDrag(props, (dx, dy) => dx - dy, () => KNOB_PIXELS_FULL_RANGE);
    const p = percent(props);
    const color = props.color || 'var(--tt-accent)';
    const turnHint = 'Drag up or right to turn it up, down or left to turn it down (hold Shift for fine steps), or use ' +
        'the mouse wheel. A click alone changes nothing.';
    return <div className={'tt-fknob' + (props.disabled ? ' tt-disabled' : '')}>
        <div className={'tt-fader-label'}>{props.label}</div>
        <Hint hint={props.hint ? <>{props.hint} {turnHint}</> : turnHint} placement={'top'}>
            <div className={'tt-fknob-body'}>
                <div
                    className={'tt-fknob-dial'}
                    role={'slider'}
                    tabIndex={props.disabled ? -1 : 0}
                    aria-label={props.label}
                    aria-valuemin={props.min}
                    aria-valuemax={props.max}
                    aria-valuenow={props.value}
                    aria-valuetext={props.format(props.value)}
                    {...handlers}
                >
                    <svg viewBox={'0 0 44 44'} aria-hidden={true}>
                        <path d={KNOB_ARC} className={'tt-fknob-arc-bg'}/>
                        <path d={KNOB_ARC} className={'tt-fknob-arc'} stroke={color} pathLength={100}
                            strokeDasharray={`${p} 100`}/>
                        <circle cx={22} cy={22} r={12.5} className={'tt-fknob-cap'}/>
                        <line x1={22} y1={11.5} x2={22} y2={17.5} className={'tt-fknob-pointer'} stroke={color}
                            transform={`rotate(${(p / 100 - 0.5) * KNOB_SWEEP_DEGREES} 22 22)`}/>
                    </svg>
                </div>
                {props.meterElement}
                {props.meter !== undefined && props.meterElement === undefined &&
                    <div className={'tt-vfader-meter'} role={'img'} aria-label={'Live output'}>
                        <div style={{background: color, height: `${clamp(props.meter, 0, 1) * 100}%`}}/>
                    </div>}
            </div>
        </Hint>
        <Hint hint={props.real === undefined ? undefined : props.realLimited ?
            `Held back at the moment: ${props.real}` : props.real}>
            <div className={'tt-fader-value' + (props.realLimited ? ' tt-limited' : '')}
                onDoubleClick={handlers.onDoubleClick}>{props.format(props.value)}</div>
        </Hint>
    </div>;
}

export interface HFaderProps extends FaderProps {
    unit?: string;
    // Marks on the track, e.g. the limits of the selected coils
    marks?: Array<{value: number, color: string, title: string}>;
}

/** Horizontal fader with a big value readout */
export function HFader(props: HFaderProps) {
    const handlers = useDrag(props, (dx) => dx, (track) => track.getBoundingClientRect().width);
    const p = percent(props);
    const range = props.max - props.min;
    return <div className={'tt-hfader' + (props.disabled ? ' tt-disabled' : '')}>
        <div className={'tt-hfader-head'}>
            <Hint hint={props.hint ? <>{props.hint} {FADER_DRAG_HINT}</> : FADER_DRAG_HINT}>
                <span className={'tt-hfader-label'}>{props.label}</span>
            </Hint>
            <span className={'tt-hfader-value'} onDoubleClick={handlers.onDoubleClick}>
                {props.format(props.value)} {props.unit && <span className={'tt-unit'}>{props.unit}</span>}
            </span>
        </div>
        <div
            className={'tt-hfader-track'}
            role={'slider'}
            tabIndex={props.disabled ? -1 : 0}
            aria-label={props.label}
            aria-valuemin={props.min}
            aria-valuemax={props.max}
            aria-valuenow={props.value}
            {...handlers}
        >
            <div className={'tt-hfader-level'} style={{width: `${p}%`, background: props.color}}/>
            {(props.marks || []).map((mark, i) => range > 0 && <div
                key={i}
                className={'tt-hfader-mark'}
                title={mark.title}
                style={{left: `${clamp((mark.value - props.min) / range * 100, 0, 100)}%`, background: mark.color}}
            />)}
            <div className={'tt-hfader-cap'} style={{left: `${p}%`}}/>
        </div>
    </div>;
}

/** Combined coil status: icon + text pill (fader strips, coil tab header) */
export function StatusPill(props: {status: CoilStatus}) {
    return <Hint hint={props.status.reason}>
        <span className={'tt-status-pill'} style={{background: props.status.color}}>
            <Icon name={statusIcon(props.status.shape)}/>{props.status.label}
        </span>
    </Hint>;
}

export interface ArcGaugeProps {
    name: string;
    value: number;
    min: number;
    max: number;
    unit?: string;
    // Decimal places the value has (its resolution); fewer are shown for large values. Without: 1, none from 100 on
    decimals?: number;
    // Outline / tint
    color: string;
    // Colour of the arc; defaults to color
    arcColor?: string;
    coilName?: string;
}

// At most this many digits in a gauge's number
const GAUGE_DIGITS = 4;

function gaugeDecimals(value: number, decimals: number | undefined) {
    const magnitude = Math.abs(value);
    if (decimals === undefined) {
        return magnitude >= 100 ? 0 : 1;
    }
    const integerDigits = magnitude >= 1 ? Math.floor(Math.log10(magnitude)) + 1 : 1;
    return Math.max(0, Math.min(decimals, GAUGE_DIGITS - integerDigits));
}

/** Semicircle gauge */
export function ArcGauge(props: ArcGaugeProps) {
    const range = props.max - props.min;
    const p = range > 0 ? clamp((props.value - props.min) / range * 100, 0, 100) : 0;
    const shown = props.value.toFixed(gaugeDecimals(props.value, props.decimals));
    return <div className={'tt-arc-gauge'} style={{borderColor: props.color}}>
        <svg viewBox={'0 0 120 68'} role={'img'} aria-label={props.name}>
            <path d={'M10 62A50 50 0 0 1 110 62'} className={'tt-arc-bg'}/>
            <path
                d={'M10 62A50 50 0 0 1 110 62'}
                stroke={props.arcColor || props.color}
                className={'tt-arc-value'}
                pathLength={100}
                strokeDasharray={`${p} 100`}
            />
        </svg>
        <div className={'tt-arc-value-text'}>{shown}{props.unit ? ' ' + props.unit : ''}</div>
        <div className={'tt-arc-name'}>{props.name}</div>
        {props.coilName && <div className={'tt-arc-coil'} style={{color: props.color}}>{props.coilName}</div>}
    </div>;
}
