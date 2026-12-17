import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {ParsedEvent} from "../../common/FlightRecorderTypes";
import {FRFilter} from "./EventFilter";
import {FREventRow, messageText} from "./FREventRow";

export interface EventListProps {
    filter: FRFilter;
    events: ParsedEvent[];
    endTime: number;
}

// A long recording has tens of thousands of events. Only the rows in (and near) the visible part of the list are in
// the page; spacers above and below stand in for the others. Rows have different heights (terminal output, UD3 info,
// long messages wrap), so each row's height is estimated until it has been shown once, then the measured height is
// used. These numbers match the .tt-fr-row styles in styles/theme.css.
const LINE_PX = 18;
const ROW_EXTRA_PX = 9;
const CHAR_PX = 7.2;
const FIXED_COLUMNS_PX = 92 + 150 + 92;
const CELL_PADDING_PX = 16;
// Rows rendered beyond the visible part (each way)
const OVERSCAN_PX = 600;

export function shouldShowEvent(filter: FRFilter, ev: ParsedEvent) {
    if (!filter.selectedTypes[ev.type]) {
        return false;
    } else if (ev.toUD3 && !filter.showToUD3) {
        return false;
    } else if (!ev.toUD3 && !filter.showToTT) {
        return false;
    }
    return true;
}

/** Length of each line of the message column of an event: the description, then any multi-line text below it */
function messageLineLengths(ev: ParsedEvent): number[] {
    const {desc, below} = messageText(ev);
    const lengths = [desc.length];
    if (below !== undefined) {
        const lines = below.split('\n');
        if (lines.length > 1 && lines[lines.length - 1] === '') {
            // A <pre> doesn't show a line after the last newline
            lines.pop();
        }
        for (const line of lines) {
            lengths.push(line.length);
        }
    }
    return lengths;
}

/** Index of the last entry of the ascending offsets that is <= value */
function findRow(offsets: Float64Array, rows: number, value: number) {
    let low = 0;
    let high = rows - 1;
    while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (offsets[mid] <= value) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    return Math.max(0, low);
}

/** First position in the ascending list of event numbers whose event number is >= eventIndex */
function lowerBound(list: Int32Array, eventIndex: number) {
    let low = 0;
    let high = list.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (list[mid] < eventIndex) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low;
}

interface Anchor {
    // Event at the top edge of the list, and how far into that row the top edge is
    eventIndex: number;
    intoRow: number;
}

export function FREventList(props: EventListProps) {
    const scroller = useRef<HTMLDivElement>(null);
    const rowsBox = useRef<HTMLDivElement>(null);
    const [view, setView] = useState({top: 0, height: 0});
    const [width, setWidth] = useState(0);
    const [measureVersion, setMeasureVersion] = useState(0);

    const lineLengths = useMemo(() => props.events.map(messageLineLengths), [props.events]);
    // Measured row heights by event number (0: not measured yet). Invalid after a width change.
    const measured = useMemo(() => new Float64Array(props.events.length), [props.events, width]);
    const estimated = useMemo(() => {
        const charsPerLine = Math.max(10, (width - FIXED_COLUMNS_PX - CELL_PADDING_PX) / CHAR_PX);
        const result = new Float64Array(lineLengths.length);
        for (let i = 0; i < lineLengths.length; ++i) {
            let lines = 0;
            for (const length of lineLengths[i]) {
                lines += Math.max(1, Math.ceil(length / charsPerLine));
            }
            result[i] = ROW_EXTRA_PX + LINE_PX * lines;
        }
        return result;
    }, [lineLengths, width]);
    const shown = useMemo(() => {
        const result: number[] = [];
        for (let i = 0; i < props.events.length; ++i) {
            if (shouldShowEvent(props.filter, props.events[i])) {
                result.push(i);
            }
        }
        return Int32Array.from(result);
    }, [props.events, props.filter]);
    // offsets[i]: top of the i-th shown row; offsets[shown.length]: height of all rows
    const offsets = useMemo(() => {
        const result = new Float64Array(shown.length + 1);
        for (let i = 0; i < shown.length; ++i) {
            const event = shown[i];
            result[i + 1] = result[i] + (measured[event] || estimated[event]);
        }
        return result;
    }, [shown, measured, estimated, measureVersion]);
    const total = offsets[shown.length];

    // When the rows change (other filter, other width, other file), keep the event at the top edge where it was
    const anchor = useRef<Anchor>({eventIndex: 0, intoRow: 0});
    const layoutKey = useRef({events: props.events, shown, width});
    const pendingScroll = useRef<number | undefined>(undefined);
    let top = view.top;
    const last = layoutKey.current;
    if (last.events !== props.events) {
        anchor.current = {eventIndex: 0, intoRow: 0};
        top = 0;
        pendingScroll.current = 0;
    } else if (last.shown !== shown || last.width !== width) {
        const position = lowerBound(shown, anchor.current.eventIndex);
        if (position >= shown.length) {
            top = Math.max(0, total - view.height);
        } else {
            const intoRow = shown[position] === anchor.current.eventIndex ? anchor.current.intoRow : 0;
            top = Math.max(0, Math.min(offsets[position] + intoRow, total - view.height));
        }
        pendingScroll.current = top;
    }
    layoutKey.current = {events: props.events, shown, width};

    const anchorPosition = findRow(offsets, shown.length, top);
    if (shown.length > 0) {
        anchor.current = {eventIndex: shown[anchorPosition], intoRow: top - offsets[anchorPosition]};
    }
    const first = findRow(offsets, shown.length, top - OVERSCAN_PX);
    let end = first;
    const bottom = top + view.height + OVERSCAN_PX;
    while (end < shown.length && offsets[end] < bottom) {
        ++end;
    }

    // After each render: measure the rows that are in the page, and keep the view steady when rows above the top
    // edge turned out higher or lower than estimated
    useLayoutEffect(() => {
        const element = scroller.current;
        const box = rowsBox.current;
        if (!element || !box || element.clientHeight === 0) {
            // Hidden (another tab is open): nothing can be measured or scrolled. A pending scroll position is set
            // when the list is shown again (size observer below).
            return;
        }
        if (pendingScroll.current !== undefined) {
            element.scrollTop = pendingScroll.current;
            pendingScroll.current = undefined;
            if (element.scrollTop !== view.top) {
                setView({top: element.scrollTop, height: element.clientHeight});
            }
        }
        let changed = false;
        let shift = 0;
        for (const child of box.children) {
            const position = Number((child as HTMLElement).dataset.pos);
            if (!Number.isInteger(position)) {
                continue;
            }
            const event = shown[position];
            const height = child.getBoundingClientRect().height;
            if (height <= 0 || event === undefined) {
                continue;
            }
            const used = measured[event] || estimated[event];
            if (Math.abs(height - used) > 0.5) {
                if (position < anchorPosition) {
                    shift += height - used;
                }
                changed = true;
            }
            measured[event] = height;
        }
        if (shift !== 0) {
            element.scrollTop += shift;
        }
        if (changed) {
            setMeasureVersion((v) => v + 1);
        }
    });

    // Follow scrolling (at most once per frame) and size changes
    useEffect(() => {
        const element = scroller.current;
        if (!element) {
            return;
        }
        let frame = 0;
        const update = () => {
            frame = 0;
            setView((old) => (old.top === element.scrollTop && old.height === element.clientHeight)
                ? old
                : {top: element.scrollTop, height: element.clientHeight});
        };
        const onScroll = () => {
            if (!frame) {
                frame = requestAnimationFrame(update);
            }
        };
        const observer = new ResizeObserver(() => {
            // Hidden: keep the last width, the rows haven't changed
            if (element.clientWidth > 0) {
                setWidth((old) => Math.abs(old - element.clientWidth) < 1 ? old : element.clientWidth);
            }
            if (pendingScroll.current !== undefined && element.clientHeight > 0) {
                element.scrollTop = pendingScroll.current;
                pendingScroll.current = undefined;
            }
            update();
        });
        observer.observe(element);
        element.addEventListener('scroll', onScroll, {passive: true});
        update();
        return () => {
            observer.disconnect();
            element.removeEventListener('scroll', onScroll);
            if (frame) {
                cancelAnimationFrame(frame);
            }
        };
    }, []);

    const rows: React.JSX.Element[] = [];
    for (let position = first; position < end; ++position) {
        const event = shown[position];
        rows.push(<FREventRow
            key={event}
            position={position}
            event={props.events[event]}
            endTime={props.endTime}
        />);
    }
    return <div className={'tt-fr-list'}>
        <div className={'tt-fr-list-head'}>
            <div className={'tt-fr-row'}>
                <div className={'tt-fr-cell'} title={'Seconds before the end of the recording'}>Time</div>
                <div className={'tt-fr-cell'}>Type</div>
                <div className={'tt-fr-cell'} title={'TT: Teslaterm (this program). UD3: the coil\'s controller'}>
                    Direction
                </div>
                <div className={'tt-fr-cell'}>Message</div>
            </div>
        </div>
        <div
            className={'tt-fr-list-scroll'}
            ref={scroller}
            tabIndex={0}
            aria-label={'Events of the recording'}
        >
            <div className={'tt-fr-list-rows'} style={{height: total}} ref={rowsBox}>
                <div style={{height: offsets[first]}}/>
                {rows}
            </div>
            {shown.length === 0 && <div className={'tt-fr-list-empty'}>
                {props.events.length === 0
                    ? 'No events in this recording'
                    : 'No event matches the filter. Tick more types or directions on the left.'}
            </div>}
        </div>
    </div>;
}

export function countShownEvents(filter: FRFilter, events: ParsedEvent[]) {
    let count = 0;
    for (const event of events) {
        if (shouldShowEvent(filter, event)) {
            ++count;
        }
    }
    return count;
}
