import React, {useEffect, useRef, useState} from "react";

/** Reads a number as typed; a comma counts as the decimal separator (German keyboards) */
export function parseNumber(text: string) {
    const trimmed = text.trim().replace(',', '.');
    return trimmed === '' ? NaN : Number(trimmed);
}

function shown(value: number) {
    return String(+value.toFixed(6));
}

export interface NumberFieldProps {
    value: number;
    onCommit: (v: number) => any;
    unit?: string;
    // Arrow up/down step (default 1)
    step?: number;
    min?: number;
    max?: number;
    disabled?: boolean;
    label: string;
    className?: string;
}

/**
 * Number input that commits on Enter, when leaving the field, and when the field goes away with an edit pending (e.g.
 * another block is selected: the edit still goes to the block it was typed for). Accepts "," as decimal separator;
 * arrow up/down step the value, Escape restores it.
 */
export function NumberField(props: NumberFieldProps) {
    const [text, setText] = useState(shown(props.value));
    const editing = useRef(false);
    const latest = useRef({props, text});
    latest.current = {props, text};
    useEffect(() => {
        if (!editing.current) {
            setText(shown(props.value));
        }
    }, [props.value]);
    const clamp = (v: number) => Math.min(props.max ?? Infinity, Math.max(props.min ?? -Infinity, v));
    const commit = () => {
        const {props: p, text: t} = latest.current;
        editing.current = false;
        const v = parseNumber(t);
        if (Number.isFinite(v) && clamp(v) !== p.value) {
            p.onCommit(clamp(v));
        } else {
            setText(shown(p.value));
        }
    };
    // An edit that is still pending when the field goes away
    useEffect(() => () => {
        if (editing.current) {
            commit();
        }
    }, []);
    return <span className={'tt-vi-number ' + (props.className || '')}>
        <input
            className={'form-control form-control-sm'}
            type={'text'}
            inputMode={'decimal'}
            aria-label={props.label}
            value={text}
            disabled={props.disabled}
            onChange={(ev) => {
                editing.current = true;
                setText(ev.target.value);
            }}
            onBlur={() => editing.current && commit()}
            onKeyDown={(ev) => {
                if (ev.key === 'Enter') {
                    commit();
                } else if (ev.key === 'Escape') {
                    editing.current = false;
                    setText(shown(props.value));
                } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
                    const current = parseNumber(text);
                    const step = (props.step ?? 1) * (ev.key === 'ArrowUp' ? 1 : -1) * (ev.shiftKey ? 10 : 1);
                    const next = clamp((Number.isFinite(current) ? current : props.value) + step);
                    editing.current = false;
                    setText(shown(next));
                    if (next !== props.value) {
                        props.onCommit(next);
                    }
                    ev.preventDefault();
                }
            }}
        />
        {props.unit && <span className={'tt-unit'}>{props.unit}</span>}
    </span>;
}
