import React, {useRef, useState} from "react";
import {BlockMap} from "../../../common/vms/VMS";
import {noteName} from "../../../common/vms/VMSUnits";
import {Hint} from "../../TTWidgets";

export interface RangeBarProps {
    maps: BlockMap[];
    selected: number;
    select: (index: number) => any;
    // Note the preview is playing right now
    playingNote?: number;
    readOnly: boolean;
    beginGesture: () => any;
    // Moves the boundary between two adjacent ranges: the right one starts at firstNote
    moveBoundary: (left: number, right: number, firstNote: number) => any;
    endGesture: () => any;
}

const NOTES = 128;

/** All note ranges of a program on one bar from MIDI note 0 to 127 */
export function RangeBar(props: RangeBarProps) {
    const bar = useRef<HTMLDivElement>(null);
    const [drag, setDrag] = useState<{left: number, right: number}>();
    const noteAt = (clientX: number) => {
        const rect = bar.current.getBoundingClientRect();
        return Math.round((clientX - rect.left) / rect.width * NOTES);
    };
    const boundaries: Array<{left: number, right: number, note: number}> = [];
    props.maps.forEach((a, i) => props.maps.forEach((b, j) => {
        if (a.options.endNote + 1 === b.options.startNote) {
            boundaries.push({left: i, note: b.options.startNote, right: j});
        }
    }));
    return <div
        className={'tt-vrange'}
        ref={bar}
        onPointerMove={(ev) => {
            if (!drag) {
                return;
            }
            const left = props.maps[drag.left].options;
            const right = props.maps[drag.right].options;
            const note = Math.min(right.endNote, Math.max(left.startNote + 1, noteAt(ev.clientX)));
            if (note !== right.startNote) {
                props.moveBoundary(drag.left, drag.right, note);
            }
        }}
        onPointerUp={() => {
            if (drag) {
                props.endGesture();
            }
            setDrag(undefined);
        }}
    >
        {Array.from({length: 11}, (_, octave) => <span
            key={octave}
            className={'tt-vrange-tick'}
            style={{left: `${octave * 12 / NOTES * 100}%`}}
        >{noteName(octave * 12)}</span>)}
        {props.maps.map((map, i) => {
            const {startNote, endNote} = map.options;
            return <Hint key={i} hint={`Range ${i + 1}: ${noteName(startNote)} to ${noteName(endNote)}. Click to edit.`}>
                <button
                    type={'button'}
                    className={'tt-vrange-seg' + (i === props.selected ? ' tt-vrange-seg-on' : '')}
                    style={{left: `${startNote / NOTES * 100}%`, width: `${(endNote - startNote + 1) / NOTES * 100}%`}}
                    onClick={() => props.select(i)}
                >{noteName(startNote)}–{noteName(endNote)}</button>
            </Hint>;
        })}
        {props.playingNote !== undefined && <span
            className={'tt-vrange-playing'}
            style={{left: `${(props.playingNote + 0.5) / NOTES * 100}%`}}
            title={`Playing ${noteName(props.playingNote)}`}
        />}
        {!props.readOnly && boundaries.map((b) => <Hint key={`${b.left}-${b.right}`}
            hint={'Drag to move the border between the two ranges'}>
            <span
                className={'tt-vrange-split'}
                style={{left: `${b.note / NOTES * 100}%`}}
                onPointerDown={(ev) => {
                    ev.stopPropagation();
                    bar.current.setPointerCapture(ev.pointerId);
                    props.beginGesture();
                    setDrag({left: b.left, right: b.right});
                }}
            />
        </Hint>)}
    </div>;
}
