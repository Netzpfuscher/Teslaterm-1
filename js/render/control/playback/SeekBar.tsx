import React, {useRef, useState} from "react";
import {MediaState} from "../../../common/IPCConstantsToRenderer";
import {Hint} from "../../TTWidgets";
import {actions} from "../Actions";
import {formatTime, positionNow} from "../ScreenModel";

/**
 * Full-width position bar. When the song supports it (MIDI), click or drag to jump: the bar follows the mouse while
 * dragging and the jump happens on release (each jump silences the coils briefly).
 */
export function SeekBar(props: {media: MediaState, className?: string}) {
    const {media} = props;
    const bar = useRef<HTMLDivElement>(null);
    const [drag, setDrag] = useState<number>();
    const duration = media.durationMs;
    const position = positionNow(media);
    const played = duration && position !== undefined ? Math.min(1, position / duration) : media.progressPercent / 100;
    const shown = drag ?? played;
    const canSeek = !!media.canSeek && !!duration;
    const fractionAt = (clientX: number) => {
        const rect = bar.current.getBoundingClientRect();
        return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    };
    return <Hint
        hint={canSeek ?
            'Position in the song. Click or drag to jump there (also while stopped or paused). Arrow keys: ±2 s, ' +
            'with Shift ±10 s.' :
            'Position in the song (SID files can\'t jump to a position)'}
        className={'tt-progress-wrap ' + (props.className || '')}
    >
        <div
            ref={bar}
            className={'tt-progress' + (canSeek ? ' tt-progress-seek' : '')}
            role={canSeek ? 'slider' : 'progressbar'}
            aria-label={'Song position'}
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={position}
            aria-valuetext={formatTime(position)}
            tabIndex={canSeek ? 0 : undefined}
            onPointerDown={(ev) => {
                if (canSeek) {
                    bar.current.setPointerCapture(ev.pointerId);
                    setDrag(fractionAt(ev.clientX));
                }
            }}
            onPointerMove={(ev) => {
                if (drag !== undefined && !(ev.buttons & 1)) {
                    setDrag(undefined);
                } else if (drag !== undefined) {
                    setDrag(fractionAt(ev.clientX));
                }
            }}
            onPointerUp={(ev) => {
                if (drag !== undefined) {
                    actions.seekMedia(fractionAt(ev.clientX) * duration);
                    setDrag(undefined);
                }
            }}
            onPointerCancel={() => setDrag(undefined)}
            onKeyDown={(ev) => {
                if (canSeek && position !== undefined && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
                    ev.preventDefault();
                    const step = (ev.shiftKey ? 10_000 : 2_000) * (ev.key === 'ArrowLeft' ? -1 : 1);
                    actions.seekMedia(Math.max(0, Math.min(duration, position + step)));
                }
            }}
        >
            <div className={'tt-progress-played'} style={{width: `${shown * 100}%`}}/>
            {media.stopMs !== undefined && duration > 0 && <span
                className={'tt-progress-stop'}
                style={{left: `${Math.min(1, media.stopMs / duration) * 100}%`}}
                title={'Stop point ' + formatTime(media.stopMs)}
            />}
            {media.cueMs !== undefined && duration > 0 && <span
                className={'tt-progress-cue'}
                style={{left: `${Math.min(1, media.cueMs / duration) * 100}%`}}
                title={'Cue point ' + formatTime(media.cueMs)}
            />}
            {drag !== undefined && <span className={'tt-progress-tip'} style={{left: `${drag * 100}%`}}>
                {formatTime(drag * duration)}
            </span>}
        </div>
    </Hint>;
}
