import React, {CSSProperties, KeyboardEvent, useContext, useEffect, useRef, useState} from "react";
import {Button, Modal, OverlayTrigger, Tooltip} from "react-bootstrap";
import {Placement} from "react-bootstrap/types";
import {OverlayContainerContext} from "./PopOutWindow";

/** A Bootstrap Icons glyph, see https://icons.getbootstrap.com for names (without the "bi-" prefix). */
export function Icon(props: {name: string, className?: string, style?: CSSProperties}) {
    return <i className={`bi bi-${props.name} ${props.className || ''}`} style={props.style} aria-hidden={true}/>;
}

export interface HintProps {
    hint: React.ReactNode;
    children: React.ReactNode;
    placement?: Placement;
    className?: string;
    style?: CSSProperties;
    // Keeps the explanation away for now (while the children are being dragged)
    suppress?: boolean;
}

/**
 * Shows an explanation when hovering the children. The children are wrapped in a span, so this also works for disabled
 * buttons (which do not fire mouse events themselves).
 */
export function Hint(props: HintProps) {
    // In a pop-out window the tooltip must open in that window
    const container = useContext(OverlayContainerContext);
    if (!props.hint) {
        if (props.className || props.style) {
            return <span className={'tt-hint-anchor ' + (props.className || '')} style={props.style}>
                {props.children}
            </span>;
        }
        return <>{props.children}</>;
    }
    return <OverlayTrigger
        container={container}
        placement={props.placement || 'top'}
        show={props.suppress ? false : undefined}
        delay={{hide: 0, show: 350}}
        overlay={(overlayProps) => <Tooltip {...overlayProps} className={'tt-hint'}>{props.hint}</Tooltip>}
    >
        <span className={'tt-hint-anchor ' + (props.className || '')} style={props.style}>{props.children}</span>
    </OverlayTrigger>;
}

export interface IconButtonProps {
    icon: string;
    hint: React.ReactNode;
    onClick: (ev: React.MouseEvent) => any;
    disabled?: boolean;
    active?: boolean;
    danger?: boolean;
    className?: string;
    placement?: Placement;
    // Accessible name; defaults to the hint if that is a string
    label?: string;
}

/** Small borderless button showing only an icon, always with a hover explanation. */
export function IconButton(props: IconButtonProps) {
    const label = props.label || (typeof props.hint === 'string' ? props.hint : undefined);
    const classes = ['tt-icon-btn'];
    if (props.active) { classes.push('tt-icon-btn-active'); }
    if (props.danger) { classes.push('tt-icon-btn-danger'); }
    if (props.className) { classes.push(props.className); }
    return <Hint hint={props.hint} placement={props.placement}>
        <button
            type={'button'}
            className={classes.join(' ')}
            onClick={(ev) => {
                ev.stopPropagation();
                props.onClick(ev);
            }}
            disabled={props.disabled}
            aria-label={label}
        >
            <Icon name={props.icon}/>
        </button>
    </Hint>;
}

export interface InlineRenameProps {
    value: string;
    editing: boolean;
    onCommit: (newValue: string) => any;
    onStopEditing: () => any;
    className?: string;
}

/**
 * A name that can be edited in place, like a file in a file manager: when editing starts the whole name is selected,
 * Enter or clicking elsewhere saves it, Escape keeps the old name.
 */
export function InlineRename(props: InlineRenameProps) {
    const [draft, setDraft] = useState(props.value);
    const inputRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (props.editing) {
            setDraft(props.value);
            // Wait for the input to be rendered
            setTimeout(() => {
                inputRef.current?.focus();
                inputRef.current?.select();
            });
        }
    }, [props.editing]);
    if (!props.editing) {
        return <span className={'tt-inline-name ' + (props.className || '')}>{props.value}</span>;
    }
    const commit = () => {
        const trimmed = draft.trim();
        if (trimmed.length > 0 && trimmed !== props.value) {
            props.onCommit(trimmed);
        }
        props.onStopEditing();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
            ev.preventDefault();
            commit();
        } else if (ev.key === 'Escape') {
            ev.preventDefault();
            props.onStopEditing();
        }
    };
    return <input
        ref={inputRef}
        className={'form-control form-control-sm tt-inline-rename ' + (props.className || '')}
        value={draft}
        onChange={(ev) => setDraft(ev.target.value)}
        onKeyDown={onKeyDown}
        onBlur={commit}
        onClick={(ev) => ev.stopPropagation()}
        aria-label={'New name'}
    />;
}

export interface ConfirmRequest {
    title: string;
    body: React.ReactNode;
    confirmLabel: string;
    danger?: boolean;
}

/**
 * Hook for "are you sure?" dialogs.
 * @return the dialog element to render, and a function that shows the dialog and resolves to the user's choice
 */
export function useConfirm(): [React.JSX.Element, (request: ConfirmRequest) => Promise<boolean>] {
    const [state, setState] = useState<{request: ConfirmRequest, resolve: (ok: boolean) => void}>();
    // In a pop-out window the dialog must open in that window
    const container = useContext(OverlayContainerContext);
    const close = (ok: boolean) => {
        state?.resolve(ok);
        setState(undefined);
    };
    const dialog = <Modal
        show={state !== undefined}
        onHide={() => close(false)}
        centered
        className={'tt-confirm'}
        container={container}
    >
        <Modal.Header closeButton>
            <Modal.Title>{state?.request.title}</Modal.Title>
        </Modal.Header>
        <Modal.Body>{state?.request.body}</Modal.Body>
        <Modal.Footer>
            <Button variant={'outline-secondary'} onClick={() => close(false)}>Cancel</Button>
            <Button variant={state?.request.danger ? 'danger' : 'primary'} onClick={() => close(true)} autoFocus>
                {state?.request.confirmLabel}
            </Button>
        </Modal.Footer>
    </Modal>;
    const ask = (request: ConfirmRequest) => new Promise<boolean>((resolve) => setState({request, resolve}));
    return [dialog, ask];
}

/**
 * State that is kept in the browser storage of this computer (layout choices like panel widths). Falls back to
 * `initial` if the storage is unavailable or holds something unreadable.
 */
export function useStoredState<T>(key: string, initial: T): [T, (value: T) => any] {
    const [value, setValue] = useState<T>(() => {
        try {
            const stored = localStorage.getItem(key);
            return stored === null ? initial : JSON.parse(stored);
        } catch {
            return initial;
        }
    });
    const set = (next: T) => {
        setValue(next);
        try {
            localStorage.setItem(key, JSON.stringify(next));
        } catch {
            // Layout choices are a convenience only
        }
    };
    return [value, set];
}

export interface ResizeHandleProps {
    width: number;
    setWidth: (width: number) => any;
    min: number;
    max: number;
    label: string;
    // Which side of the resized element the handle is on (dragging away from the element makes it wider)
    side?: 'left' | 'right';
    // Double-click resets to this width
    defaultWidth?: number;
    className?: string;
}

/** A thin vertical strip that changes a width by dragging (or with the arrow keys) */
export function ResizeHandle(props: ResizeHandleProps) {
    const drag = useRef<{x: number, width: number}>(undefined);
    const sign = props.side === 'left' ? -1 : 1;
    const clamp = (w: number) => Math.round(Math.min(props.max, Math.max(props.min, w)));
    return <div
        className={'tt-resize-handle ' + (props.className || '')}
        role={'separator'}
        aria-orientation={'vertical'}
        aria-label={props.label}
        aria-valuenow={props.width}
        aria-valuemin={props.min}
        aria-valuemax={props.max}
        tabIndex={0}
        title={props.label + (props.defaultWidth ? '. Double-click resets it.' : '')}
        onPointerDown={(ev) => {
            if (ev.button !== 0) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            ev.currentTarget.setPointerCapture(ev.pointerId);
            drag.current = {width: props.width, x: ev.clientX};
        }}
        onPointerMove={(ev) => {
            if (drag.current && !(ev.buttons & 1)) {
                drag.current = undefined;
            } else if (drag.current) {
                props.setWidth(clamp(drag.current.width + sign * (ev.clientX - drag.current.x)));
            }
        }}
        onPointerUp={() => drag.current = undefined}
        onPointerCancel={() => drag.current = undefined}
        onLostPointerCapture={() => drag.current = undefined}
        onDoubleClick={() => props.defaultWidth !== undefined && props.setWidth(props.defaultWidth)}
        onKeyDown={(ev) => {
            const step = ev.shiftKey ? 50 : 10;
            if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
                ev.preventDefault();
                const direction = (ev.key === 'ArrowRight' ? 1 : -1) * sign;
                props.setWidth(clamp(props.width + direction * step));
            }
        }}
    />;
}
