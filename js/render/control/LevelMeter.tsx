import React, {useSyncExternalStore} from "react";
import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {LevelMeterState} from "../../common/SurfaceTypes";
import {processIPC} from "../ipc/IPCProvider";

/*
 * LED-style level meters, like the X-Touch's (main/media/mixer/LevelMeters.ts sends the levels when they change). Each
 * meter only re-renders when its number of lit segments changes.
 */

const SEGMENTS = 12;
// Segments from this one up are yellow, from RED_FROM up red
const YELLOW_FROM = 8;
const RED_FROM = 10;

let levels: LevelMeterState = {coils: {}, tracks: {}};
const listeners = new Set<() => any>();
let listening = false;

function subscribe(listener: () => any) {
    if (!listening) {
        listening = true;
        processIPC.on(IPC_CONSTANTS_TO_RENDERER.levelMeters, (state: LevelMeterState) => {
            levels = state;
            listeners.forEach((l) => l());
        });
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function litSegments(level: number | undefined) {
    return level && level > 0 ? Math.max(1, Math.min(SEGMENTS, Math.round(level * SEGMENTS))) : 0;
}

function Meter(props: {lit: number, label: string}) {
    const segments = [];
    for (let i = SEGMENTS - 1; i >= 0; --i) {
        const zone = i >= RED_FROM ? ' tt-led-red' : i >= YELLOW_FROM ? ' tt-led-yellow' : '';
        segments.push(<span key={i} className={'tt-led' + zone + (i < props.lit ? ' tt-led-on' : '')}/>);
    }
    return <div className={'tt-led-meter'} role={'meter'} aria-label={props.label} aria-valuemin={0}
        aria-valuemax={SEGMENTS} aria-valuenow={props.lit}>
        {segments}
    </div>;
}

/** Any value as an LED meter, 0..1 (the parent re-renders it) */
export function LedMeter(props: {level: number, label: string}) {
    return <Meter lit={litSegments(props.level)} label={props.label}/>;
}

/** A coil's level: its primary current averaged over 0.34 s, emulated from the preview while it plays on the PC */
export function CoilLevelMeter(props: {coil: CoilID}) {
    const lit = useSyncExternalStore(subscribe, () => litSegments(levels.coils[props.coil]));
    return <Meter lit={lit} label={'Primary current'}/>;
}
