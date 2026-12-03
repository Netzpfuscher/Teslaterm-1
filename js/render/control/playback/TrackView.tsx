import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {MediaState} from "../../../common/IPCConstantsToRenderer";
import {barAt, barStartMs, NOTE_FIELDS, SongTimeline} from "../../../common/SongTimeline";
import {Hint, Icon} from "../../TTWidgets";
import {actions} from "../Actions";
import {formatTime, isPlaying, positionNow} from "../ScreenModel";

/*
 * DAW-style track view (docs 02, "Track list"): a note lane next to each track, a bar ruler above, a playhead, and a
 * zoom bar below. The visible part of the song pages along with the playhead during playback.
 */

export interface TrackViewWindow {
    startMs: number;
    lengthMs: number;
}

// A position that moves out of view while stopped is shown this far into the view (part of its length)
const FOLLOW_EDGE_LATER = 0.85;
const FOLLOW_EDGE_EARLIER = 0.15;

// Bars shown when a song is loaded (or the whole song if it is shorter)
const DEFAULT_BARS = 16;
const MIN_LENGTH_MS = 500;

export function defaultWindow(timeline: SongTimeline | undefined): TrackViewWindow {
    if (!timeline || timeline.durationMs <= 0) {
        return {lengthMs: 10_000, startMs: 0};
    }
    const end = timeline.bars.length > DEFAULT_BARS ? timeline.bars[DEFAULT_BARS] : timeline.durationMs;
    return {lengthMs: end, startMs: 0};
}

function clampWindow(timeline: SongTimeline, view: TrackViewWindow): TrackViewWindow {
    const lengthMs = Math.max(MIN_LENGTH_MS, Math.min(timeline.durationMs, view.lengthMs));
    const startMs = Math.max(0, Math.min(timeline.durationMs - lengthMs, view.startMs));
    return {lengthMs, startMs};
}

/** Zooms by `factor` (> 1: show more), keeping the song position `centerMs` at the same place on screen */
export function zoomWindow(timeline: SongTimeline, view: TrackViewWindow, factor: number, centerMs?: number) {
    const center = centerMs ?? view.startMs + view.lengthMs / 2;
    const lengthMs = Math.max(MIN_LENGTH_MS, Math.min(timeline.durationMs, view.lengthMs * factor));
    const actualFactor = lengthMs / view.lengthMs;
    return clampWindow(timeline, {lengthMs, startMs: center - (center - view.startMs) * actualFactor});
}

/** CSS colour value of a token like "var(--tt-coil-1)" (canvas can't use CSS variables) */
export function resolveColor(element: Element, value: string) {
    const match = /^var\((--[\w-]+)\)$/.exec(value.trim());
    return match ? getComputedStyle(element).getPropertyValue(match[1]).trim() : value;
}

/** Re-renders when dark/light mode changes (the canvases read the colour tokens) */
function useThemeKey() {
    const [theme, setTheme] = useState(() => document.documentElement.getAttribute('data-bs-theme'));
    useEffect(() => {
        const observer = new MutationObserver(() => setTheme(document.documentElement.getAttribute('data-bs-theme')));
        observer.observe(document.documentElement, {attributeFilter: ['data-bs-theme', 'data-theme']});
        return () => observer.disconnect();
    }, []);
    return theme;
}

/** A canvas that matches its element size (incl. device pixel ratio) and redraws when the size or deps change */
function useCanvas(draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => any, deps: any[]) {
    const ref = useRef<HTMLCanvasElement>(null);
    const [size, setSize] = useState({height: 0, width: 0});
    useLayoutEffect(() => {
        const canvas = ref.current;
        if (!canvas) {
            return;
        }
        const observer = new ResizeObserver(() => setSize({height: canvas.clientHeight, width: canvas.clientWidth}));
        observer.observe(canvas);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas || size.width === 0 || size.height === 0) {
            return;
        }
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.round(size.width * ratio);
        canvas.height = Math.round(size.height * ratio);
        const ctx = canvas.getContext('2d');
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, size.width, size.height);
        draw(ctx, size.width, size.height);
    }, [size, ...deps]);
    return ref;
}

function drawBarLines(ctx: CanvasRenderingContext2D, timeline: SongTimeline, view: TrackViewWindow,
                      width: number, height: number, color: string) {
    ctx.fillStyle = color;
    for (const bar of timeline.bars) {
        if (bar < view.startMs || bar > view.startMs + view.lengthMs) {
            continue;
        }
        ctx.fillRect(Math.round((bar - view.startMs) / view.lengthMs * width), 0, 1, height);
    }
}

export interface NoteLaneProps {
    timeline: SongTimeline;
    channel: number;
    view: TrackViewWindow;
    // CSS colours: the first routed coil (note colour) and the second one (underline); none = not routed
    colors: string[];
}

/** The notes of one MIDI channel in the visible part of the song */
/** Program changes after the start: a dashed line with the program number (1-based, like the preset dropdown) */
function drawProgramChanges(ctx: CanvasRenderingContext2D, programs: Array<{ms: number, program: number}>,
                            view: TrackViewWindow, width: number, height: number, color: string) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.setLineDash([3, 3]);
    ctx.font = 'bold 10px sans-serif';
    ctx.textBaseline = 'top';
    for (const pc of programs) {
        if (pc.ms < view.startMs || pc.ms > view.startMs + view.lengthMs) {
            continue;
        }
        const x = Math.round((pc.ms - view.startMs) / view.lengthMs * width) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
        ctx.fillText(`P${pc.program + 1}`, x + 3, 1);
    }
    ctx.restore();
}

export function NoteLane(props: NoteLaneProps) {
    const theme = useThemeKey();
    const {timeline, channel, view, colors} = props;
    const notes = timeline.notes[channel] || [];
    const ref = useCanvas((ctx, width, height) => {
        const element = ref.current;
        drawBarLines(ctx, timeline, view, width, height, resolveColor(element, 'var(--tt-border)'));
        drawProgramChanges(ctx, timeline.programs?.[channel] || [], view, width, height,
            resolveColor(element, 'var(--tt-accent-text)'));
        if (notes.length === 0) {
            return;
        }
        let low = 127;
        let high = 0;
        for (let i = 0; i < notes.length; i += NOTE_FIELDS) {
            low = Math.min(low, notes[i + 2]);
            high = Math.max(high, notes[i + 2]);
        }
        const span = high - low + 1;
        const noteHeight = Math.max(2, Math.min(6, (height - 6) / span));
        const yOf = (note: number) => span === 1 ? (height - noteHeight) / 2 :
            3 + (high - note) / (span - 1) * (height - 6 - noteHeight);
        const main = colors.length > 0 ? resolveColor(element, colors[0]) : resolveColor(element, 'var(--tt-muted)');
        const second = colors.length > 1 ? resolveColor(element, colors[1]) : undefined;
        // SID notes played with noise: their own colour, the coil colour underneath
        const noisy = timeline.noisy?.[channel];
        const noiseColor = noisy ? resolveColor(element, NOISE_COLOR) : undefined;
        const end = view.startMs + view.lengthMs;
        ctx.globalAlpha = colors.length > 0 ? 1 : 0.5;
        for (let i = 0; i < notes.length; i += NOTE_FIELDS) {
            const start = notes[i];
            if (start > end) {
                break;
            }
            const stop = start + notes[i + 1];
            if (stop < view.startMs) {
                continue;
            }
            const x = (start - view.startMs) / view.lengthMs * width;
            const w = Math.max(1.5, notes[i + 1] / view.lengthMs * width - 0.5);
            const y = yOf(notes[i + 2]);
            if (noisy?.[i / NOTE_FIELDS]) {
                ctx.fillStyle = noiseColor;
                ctx.fillRect(x, y, w, noteHeight);
                ctx.fillStyle = main;
                ctx.fillRect(x, y + noteHeight, w, Math.min(2, noteHeight / 2 + 0.5));
                continue;
            }
            ctx.fillStyle = main;
            ctx.fillRect(x, y, w, noteHeight);
            if (second) {
                ctx.fillStyle = second;
                ctx.fillRect(x, y + noteHeight, w, Math.min(2, noteHeight / 2 + 0.5));
            }
        }
    }, [timeline, channel, view.startMs, view.lengthMs, colors.join(), theme]);
    return <canvas ref={ref} className={'tt-lane'} aria-hidden={true}/>;
}

/** A track's pan over time as a bar of its own under its note lane (tracks whose pan changes during the song) */
export function PanBar(props: {timeline: SongTimeline, channel: number, view: TrackViewWindow}) {
    const theme = useThemeKey();
    const {timeline, channel, view} = props;
    const pans = timeline.pans?.[channel] || [];
    // Time and pan under the mouse, for the hover text
    const [hover, setHover] = useState<string>();
    const ref = useCanvas((ctx, width, height) => {
        const element = ref.current;
        drawPanStrip(ctx, pans, view, width, height, resolveColor(element, 'var(--tt-text)'));
        // Label at the left end, on a chip so it can be read over any colour
        ctx.font = 'bold 9px sans-serif';
        ctx.textBaseline = 'middle';
        const labelW = ctx.measureText('PAN').width + 8;
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = resolveColor(element, 'var(--tt-sunken)');
        ctx.fillRect(0, 0, labelW, height);
        ctx.globalAlpha = 1;
        ctx.fillStyle = resolveColor(element, 'var(--tt-muted)');
        ctx.fillText('PAN', 4, height / 2 + 0.5);
    }, [timeline, channel, view.startMs, view.lengthMs, theme]);
    const hint = <>
        <b>Pan of this track over the song</b> (MIDI CC 10 from the file): blue = left, grey = centre, orange = right;
        thin lines mark the changes. Each coil plays the pan against its stereo position (coil tab, Quick settings).
        Right-click the track to record or draw the pan.
        {hover && <><br/>Here: {hover}</>}
    </>;
    return <Hint hint={hint} className={'tt-panbar-anchor'} placement={'bottom'}>
        <canvas
            ref={ref}
            className={'tt-panbar'}
            role={'img'}
            aria-label={'Pan of this track over time: blue left, grey centre, orange right'}
            onMouseMove={(ev) => {
                const rect = ev.currentTarget.getBoundingClientRect();
                const ms = view.startMs + (ev.clientX - rect.left) / rect.width * view.lengthMs;
                let pan = pans[0]?.ms <= ms ? pans[0].pan : 64;
                for (const p of pans) {
                    if (p.ms <= ms) {
                        pan = p.pan;
                    }
                }
                const offset = pan - 64;
                const where = offset === 0 ? 'centre' : `${Math.abs(offset)} ${offset < 0 ? 'left' : 'right'}`;
                setHover(`${formatTime(Math.max(0, ms))}, ${where}`);
            }}
            onMouseLeave={() => setHover(undefined)}
        />
    </Hint>;
}

/** Colour of a pan value: blue on the left, grey in the centre, orange on the right (the same in both themes) */
export function panColor(pan: number) {
    const side = (pan - 64) / 63.5;
    const hue = side < 0 ? 212 : 28;
    return `hsl(${hue}, ${Math.round(Math.min(1, Math.abs(side)) * 85)}%, 52%)`;
}

/** The pan of a track over time (the whole height of the canvas), with a tick at every change */
function drawPanStrip(ctx: CanvasRenderingContext2D, pans: Array<{ms: number, pan: number}>, view: TrackViewWindow,
                      width: number, height: number, tickColor: string) {
    const end = view.startMs + view.lengthMs;
    const x = (ms: number) => (ms - view.startMs) / view.lengthMs * width;
    let changesShown = 0;
    pans.forEach((p, i) => {
        const until = i + 1 < pans.length ? pans[i + 1].ms : Number.POSITIVE_INFINITY;
        if (until < view.startMs || p.ms > end) {
            return;
        }
        const from = Math.max(0, x(p.ms));
        const to = Math.min(width, x(Math.min(until, end)));
        ctx.fillStyle = panColor(p.pan);
        ctx.fillRect(from, 0, Math.max(1, to - from), height);
        if (i > 0 && p.ms >= view.startMs) {
            ++changesShown;
        }
    });
    // Ticks at the changes, as long as they don't run into each other
    if (changesShown > 0 && width / changesShown >= 6) {
        ctx.fillStyle = tickColor;
        ctx.globalAlpha = 0.5;
        pans.forEach((p, i) => {
            if (i > 0 && p.ms >= view.startMs && p.ms <= end) {
                ctx.fillRect(Math.round(x(p.ms)), 0, 1, height);
            }
        });
        ctx.globalAlpha = 1;
    }
}

// Drawing the pan: lane height, and how the mouse maps to the pan. Tall, and snapped to steps, so it doesn't need a
// precise hand: 128 px for the whole range, values in steps of 4, and a magnet at the centre and both ends
const PAN_DRAW_H = 128;
const PAN_DRAW_PAD = 8;
const PAN_SNAP = 4;
const PAN_MAGNET = 6;
// Drawn values at most this often (ms) and only when they change
const PAN_DRAW_STEP_MS = 25;

function panFromY(y: number, height: number) {
    return snapPan((y - PAN_DRAW_PAD) / (height - 2 * PAN_DRAW_PAD) * 127);
}

function snapPan(raw: number) {
    const clamped = Math.max(0, Math.min(127, raw));
    if (Math.abs(clamped - 64) <= PAN_MAGNET) {
        return 64;
    } else if (clamped <= PAN_MAGNET) {
        return 0;
    } else if (clamped >= 127 - PAN_MAGNET) {
        return 127;
    }
    return Math.max(0, Math.min(127, Math.round(clamped / PAN_SNAP) * PAN_SNAP));
}

/**
 * A track's pan as a tall curve to draw on (top: left, bottom: right). Dragging paints the pan over the time it covers;
 * releasing writes it into the file (onDrawn). Only while the song is stopped.
 */
export function PanDrawLane(props: {
    timeline: SongTimeline, channel: number, view: TrackViewWindow, filePan: number, enabled: boolean,
    onDrawn: (fromMs: number, toMs: number, points: Array<{ms: number, pan: number}>) => any,
}) {
    const theme = useThemeKey();
    const {timeline, channel, view} = props;
    const pans = timeline.pans?.[channel] ?? [{ms: 0, pan: props.filePan}];
    // The stroke being drawn: ms -> pan
    const stroke = useRef<Map<number, number>>(undefined);
    const last = useRef<{ms: number, pan: number}>(undefined);
    const [version, redraw] = useState(0);
    const ref = useCanvas((ctx, width, height) => {
        const element = ref.current;
        const text = resolveColor(element, 'var(--tt-muted)');
        const line = resolveColor(element, 'var(--tt-border)');
        const yOf = (pan: number) => PAN_DRAW_PAD + pan / 127 * (height - 2 * PAN_DRAW_PAD);
        const xOf = (ms: number) => (ms - view.startMs) / view.lengthMs * width;
        drawBarLines(ctx, timeline, view, width, height, line);
        // Guides: left, centre, right
        ctx.fillStyle = line;
        for (const pan of [0, 32, 64, 96, 127]) {
            ctx.fillRect(0, Math.round(yOf(pan)), width, pan === 64 ? 2 : 1);
        }
        ctx.fillStyle = text;
        ctx.font = '10px sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText('L', 4, yOf(0) + 6);
        ctx.fillText('C', 4, yOf(64) - 7);
        ctx.fillText('R', 4, yOf(127) - 6);
        // The pan as a step curve, coloured by side
        const curve = (list: Array<{ms: number, pan: number}>, alpha: number) => {
            ctx.globalAlpha = alpha;
            list.forEach((p, i) => {
                const until = i + 1 < list.length ? list[i + 1].ms : view.startMs + view.lengthMs;
                const x0 = Math.max(0, xOf(p.ms));
                const x1 = Math.min(width, xOf(until));
                if (x1 < 0 || x0 > width) {
                    return;
                }
                ctx.fillStyle = panColor(p.pan);
                ctx.fillRect(x0, yOf(p.pan) - 2, Math.max(1, x1 - x0), 4);
            });
            ctx.globalAlpha = 1;
        };
        const drawn = stroke.current;
        if (drawn && drawn.size > 0) {
            const keys = [...drawn.keys()].sort((a, b) => a - b);
            const from = keys[0];
            const to = keys[keys.length - 1];
            curve(pans.filter((p) => p.ms < from || p.ms > to), 0.35);
            curve(keys.map((ms) => ({ms, pan: drawn.get(ms)})), 1);
        } else {
            curve(pans, 1);
        }
    }, [timeline, channel, view.startMs, view.lengthMs, theme, props.filePan, version]);
    const at = (ev: React.PointerEvent<HTMLCanvasElement>) => {
        const rect = ev.currentTarget.getBoundingClientRect();
        const ms = view.startMs + (ev.clientX - rect.left) / rect.width * view.lengthMs;
        return {ms: Math.max(0, Math.round(ms)), pan: panFromY(ev.clientY - rect.top, rect.height)};
    };
    const paint = (point: {ms: number, pan: number}) => {
        const drawn = stroke.current;
        const previous = last.current ?? point;
        // Fill the time between two mouse events, so a fast drag leaves no gaps
        const from = Math.min(previous.ms, point.ms);
        const to = Math.max(previous.ms, point.ms);
        for (const ms of [...drawn.keys()]) {
            if (ms >= from && ms <= to) {
                drawn.delete(ms);
            }
        }
        for (let ms = from; ms <= to; ms += PAN_DRAW_STEP_MS) {
            const t = previous.ms === point.ms ? 1 : (ms - previous.ms) / (point.ms - previous.ms);
            drawn.set(ms, snapPan(previous.pan + (point.pan - previous.pan) * t));
        }
        drawn.set(point.ms, point.pan);
        last.current = point;
        redraw((n) => n + 1);
    };
    return <canvas
        ref={ref}
        className={'tt-lane tt-lane-draw' + (props.enabled ? '' : ' tt-lane-draw-off')}
        style={{height: PAN_DRAW_H}}
        onPointerDown={(ev) => {
            if (!props.enabled || ev.button !== 0) {
                return;
            }
            ev.stopPropagation();
            ev.currentTarget.setPointerCapture(ev.pointerId);
            stroke.current = new Map();
            last.current = undefined;
            paint(at(ev));
        }}
        onPointerMove={(ev) => {
            if (stroke.current) {
                paint(at(ev));
            }
        }}
        onPointerUp={() => {
            const drawn = stroke.current;
            stroke.current = undefined;
            last.current = undefined;
            if (!drawn || drawn.size === 0) {
                return;
            }
            const keys = [...drawn.keys()].sort((a, b) => a - b);
            // Only where the value changes
            const points: Array<{ms: number, pan: number}> = [];
            for (const ms of keys) {
                const pan = drawn.get(ms);
                if (points.length === 0 || points[points.length - 1].pan !== pan) {
                    points.push({ms, pan});
                }
            }
            props.onDrawn(keys[0], keys[keys.length - 1] + PAN_DRAW_STEP_MS, points);
            redraw((n) => n + 1);
        }}
    />;
}

// SID notes with noise (voice lanes and the noise lane): differs from every coil colour, in both themes
const NOISE_COLOR = 'var(--tt-text)';

/** SID noise channel: a mark wherever any voice plays noise (dimmed when the noise volume is 0) */
export function NoiseLane(props: {timeline: SongTimeline, view: TrackViewWindow, dim: boolean}) {
    const theme = useThemeKey();
    const {timeline, view, dim} = props;
    const ref = useCanvas((ctx, width, height) => {
        const element = ref.current;
        drawBarLines(ctx, timeline, view, width, height, resolveColor(element, 'var(--tt-border)'));
        ctx.fillStyle = resolveColor(element, NOISE_COLOR);
        ctx.globalAlpha = dim ? 0.35 : 0.85;
        const end = view.startMs + view.lengthMs;
        for (const [channel, flags] of Object.entries(timeline.noisy ?? {})) {
            const notes = timeline.notes[Number(channel)] || [];
            flags.forEach((noise, k) => {
                const start = notes[k * NOTE_FIELDS];
                const stop = start + notes[k * NOTE_FIELDS + 1];
                if (!noise || start > end || stop < view.startMs) {
                    return;
                }
                const x = (start - view.startMs) / view.lengthMs * width;
                const w = Math.max(1.5, (stop - start) / view.lengthMs * width - 0.5);
                ctx.fillRect(x, height * 0.3, w, height * 0.4);
            });
        }
    }, [timeline, view.startMs, view.lengthMs, dim, theme]);
    return <canvas ref={ref} className={'tt-lane'} aria-hidden={true}/>;
}

/** "1:05" */
function formatSeconds(seconds: number) {
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

/** Bar numbers (or times, for SID songs) above the lanes; click to jump there */
export function BarRuler(props: {timeline: SongTimeline, view: TrackViewWindow, media: MediaState}) {
    const {timeline, view} = props;
    const theme = useThemeKey();
    const ref = useCanvas((ctx, width, height) => {
        const element = ref.current;
        const text = resolveColor(element, 'var(--tt-muted)');
        const line = resolveColor(element, 'var(--tt-border-strong)');
        ctx.font = `11px ${getComputedStyle(element).fontFamily}`;
        ctx.textBaseline = 'middle';
        // Label every nth bar so the numbers don't overlap
        const visibleBars = timeline.bars.filter((b) => b >= view.startMs && b <= view.startMs + view.lengthMs);
        const pxPerBar = visibleBars.length > 1 ? width / visibleBars.length : width;
        // SID songs: the "bars" are seconds, labelled as times
        const steps = timeline.timeBased ? [1, 2, 5, 10, 15, 30, 60, 120, 300] : [1, 2, 4, 8, 16, 32, 64, 128];
        const every = steps.find((n) => n * pxPerBar >= (timeline.timeBased ? 36 : 28)) || 600;
        timeline.bars.forEach((bar, index) => {
            if (bar < view.startMs || bar > view.startMs + view.lengthMs) {
                return;
            }
            const x = Math.round((bar - view.startMs) / view.lengthMs * width);
            const labelled = index % every === 0;
            ctx.fillStyle = line;
            ctx.fillRect(x, labelled ? height * 0.35 : height * 0.65, 1, height);
            if (labelled) {
                ctx.fillStyle = text;
                ctx.fillText(timeline.timeBased ? formatSeconds(index) : String(index + 1), x + 3, height * 0.4);
            }
        });
    }, [timeline, view.startMs, view.lengthMs, theme]);
    const canSeek = !!props.media.canSeek;
    const what = timeline.timeBased ? 'Time in the song' : 'Bars of the song';
    return <Hint hint={canSeek ? what + '. Click to jump there.' : what} className={'tt-block'}>
        <canvas
            ref={ref}
            className={'tt-ruler' + (canSeek ? ' tt-ruler-seek' : '')}
            onClick={(ev) => {
                if (canSeek) {
                    const rect = ev.currentTarget.getBoundingClientRect();
                    actions.seekMedia(view.startMs + (ev.clientX - rect.left) / rect.width * view.lengthMs);
                }
            }}
        />
    </Hint>;
}

/**
 * The playhead over the lanes (positioned by animation frames, no re-render) and the paging: while playing, a
 * playhead past the visible part moves the view to the bar it is in.
 */
export function Playhead(props: {
    media: MediaState, timeline: SongTimeline, view: TrackViewWindow, lanes: React.RefObject<HTMLElement>,
    onPage: (startMs: number) => any,
    // While dragging over the lanes: the position under the pointer
    scrubMs?: number,
}) {
    const line = useRef<HTMLDivElement>(null);
    const latest = useRef(props);
    latest.current = props;
    const lastPosition = useRef<number>(undefined);
    useEffect(() => {
        let frame = 0;
        const update = () => {
            frame = requestAnimationFrame(update);
            const {media, view, lanes, timeline, onPage, scrubMs} = latest.current;
            const element = line.current;
            const area = lanes.current;
            const position = scrubMs ?? positionNow(media);
            if (!element || !area || position === undefined) {
                return;
            }
            const playing = isPlaying(media);
            const outside = position >= view.startMs + view.lengthMs || position < view.startMs;
            const moved = lastPosition.current !== undefined && position !== lastPosition.current;
            lastPosition.current = position;
            if (playing && outside) {
                onPage(barStartMs(timeline, barAt(timeline, position)));
            } else if (!playing && outside && moved && scrubMs === undefined) {
                // Moved out of view while stopped (jog wheel, keys, seek bar): the view follows, keeping the position
                // near the edge it left by
                const later = position >= view.startMs + view.lengthMs;
                onPage(position - view.lengthMs * (later ? FOLLOW_EDGE_LATER : FOLLOW_EDGE_EARLIER));
            }
            const fraction = (position - view.startMs) / view.lengthMs;
            const visible = fraction >= 0 && fraction <= 1 && (playing || position > 0 || scrubMs !== undefined);
            element.style.display = visible ? '' : 'none';
            element.style.left = `${area.offsetLeft + fraction * area.offsetWidth}px`;
            element.style.top = `${area.offsetTop}px`;
        };
        frame = requestAnimationFrame(update);
        return () => cancelAnimationFrame(frame);
    }, []);
    return <div ref={line} className={'tt-playhead'} aria-hidden={true}/>;
}

/** The cue point as a red line over the lanes (hidden while it is outside the visible part) */
export function CueLine(props: {
    media: MediaState, view: TrackViewWindow, lanes: React.RefObject<HTMLElement>,
    // The stop point instead of the cue point
    stop?: boolean,
}) {
    const line = useRef<HTMLDivElement>(null);
    const latest = useRef(props);
    latest.current = props;
    useEffect(() => {
        let frame = 0;
        const update = () => {
            frame = requestAnimationFrame(update);
            const {media, view, lanes} = latest.current;
            const element = line.current;
            const area = lanes.current;
            if (!element || !area) {
                return;
            }
            const cue = latest.current.stop ? media.stopMs : media.cueMs;
            const fraction = cue === undefined ? -1 : (cue - view.startMs) / view.lengthMs;
            element.style.display = fraction >= 0 && fraction <= 1 ? '' : 'none';
            element.style.left = `${area.offsetLeft + fraction * area.offsetWidth}px`;
            element.style.top = `${area.offsetTop}px`;
        };
        frame = requestAnimationFrame(update);
        return () => cancelAnimationFrame(frame);
    }, []);
    return <div ref={line} className={props.stop ? 'tt-cueline tt-stopline' : 'tt-cueline'} aria-hidden={true}/>;
}

/** −, +, Fit song, the visible bars, and an overview of the whole song with the visible part outlined */
export function ZoomBar(props: {
    timeline: SongTimeline, view: TrackViewWindow, setView: (view: TrackViewWindow) => any, media: MediaState,
}) {
    const {timeline, view, setView} = props;
    const theme = useThemeKey();
    const zoom = (factor: number) => setView(zoomWindow(timeline, view, factor));
    const firstBar = barAt(timeline, view.startMs);
    const lastBar = barAt(timeline, Math.max(view.startMs, view.startMs + view.lengthMs - 1));
    const overview = useCanvas((ctx, width, height) => {
        const element = overview.current;
        ctx.fillStyle = resolveColor(element, 'var(--tt-muted)');
        ctx.globalAlpha = 0.6;
        // Every note of every channel, one pixel high per pitch band
        for (const notes of Object.values(timeline.notes)) {
            for (let i = 0; i < notes.length; i += NOTE_FIELDS) {
                const x = notes[i] / timeline.durationMs * width;
                const w = Math.max(1, notes[i + 1] / timeline.durationMs * width);
                const y = (127 - notes[i + 2]) / 127 * (height - 2);
                ctx.fillRect(x, y, w, 1.5);
            }
        }
    }, [timeline, theme]);
    const dragging = useRef(false);
    const moveTo = (clientX: number) => {
        const rect = overview.current.getBoundingClientRect();
        const center = (clientX - rect.left) / rect.width * timeline.durationMs;
        setView(clampWindow(timeline, {lengthMs: view.lengthMs, startMs: center - view.lengthMs / 2}));
    };
    const left = view.startMs / timeline.durationMs * 100;
    const width = view.lengthMs / timeline.durationMs * 100;
    return <div className={'tt-zoombar'}>
        <Hint hint={'Zoom out: show more bars (− key, or Ctrl + mouse wheel over the notes)'}>
            <button type={'button'} className={'tt-chip-btn'} aria-label={'Zoom out'}
                disabled={view.lengthMs >= timeline.durationMs} onClick={() => zoom(2)}>
                <Icon name={'dash-lg'}/>
            </button>
        </Hint>
        <Hint hint={'Zoom in: show fewer bars (+ key, or Ctrl + mouse wheel over the notes)'}>
            <button type={'button'} className={'tt-chip-btn'} aria-label={'Zoom in'}
                disabled={view.lengthMs <= MIN_LENGTH_MS} onClick={() => zoom(0.5)}>
                <Icon name={'plus-lg'}/>
            </button>
        </Hint>
        <Hint hint={'Show the whole song'}>
            <button type={'button'} className={'tt-chip-btn'}
                onClick={() => setView({lengthMs: timeline.durationMs, startMs: 0})}>Fit song</button>
        </Hint>
        <span className={'tt-zoom-label'}>{timeline.timeBased ?
            `${formatSeconds(view.startMs / 1000)}–${formatSeconds((view.startMs + view.lengthMs) / 1000)}` :
            firstBar === lastBar ? `Bar ${firstBar}` : `Bars ${firstBar}–${lastBar}`}</span>
        <Hint hint={'Whole song: the outlined part is shown above. Click or drag to move it.'} className={'tt-overview-wrap'}>
            <div
                className={'tt-overview'}
                onPointerDown={(ev) => {
                    if (ev.button !== 0) {
                        return;
                    }
                    ev.preventDefault();
                    ev.currentTarget.setPointerCapture(ev.pointerId);
                    dragging.current = true;
                    moveTo(ev.clientX);
                }}
                onPointerMove={(ev) => {
                    if (dragging.current && !(ev.buttons & 1)) {
                        dragging.current = false;
                    } else if (dragging.current) {
                        moveTo(ev.clientX);
                    }
                }}
                onPointerUp={() => dragging.current = false}
                onPointerCancel={() => dragging.current = false}
                onLostPointerCapture={() => dragging.current = false}
            >
                <canvas ref={overview} className={'tt-overview-notes'} aria-hidden={true}/>
                <span className={'tt-overview-window'} style={{left: `${left}%`, width: `${width}%`}}/>
                {props.media.stopMs !== undefined && timeline.durationMs > 0 && <span
                    className={'tt-overview-cue tt-overview-stop'}
                    style={{left: `${Math.min(1, props.media.stopMs / timeline.durationMs) * 100}%`}}
                />}
                {props.media.cueMs !== undefined && timeline.durationMs > 0 && <span
                    className={'tt-overview-cue'}
                    style={{left: `${Math.min(1, props.media.cueMs / timeline.durationMs) * 100}%`}}
                />}
            </div>
        </Hint>
    </div>;
}

export {clampWindow};
