import React, {useEffect, useState} from "react";
import {BlockMap, KnownValue} from "../../../common/vms/VMS";
import {formatDisplay, targetInfo} from "../../../common/vms/VMSUnits";
import {PreviewEngine, VOICE_VALUE_ORDER} from "../preview/PreviewEngine";

// Always shown; the other values only if a block of the map changes them
const FIXED = [KnownValue.volume, KnownValue.frequency, KnownValue.onTime];
// The engine reports about every 21 ms: about 3 s of history in the small graphs
const HISTORY = 140;
const GRAPH_W = 64;
const GRAPH_H = 16;

interface Histories {
    [value: number]: number[];
}

function Sparkline(props: {points: number[]}) {
    const {points} = props;
    if (points.length < 2) {
        return <svg className={'tt-vov-graph'} width={GRAPH_W} height={GRAPH_H}/>;
    }
    // Zero stays at the bottom: a flat line (also one with rounding noise around 0, e.g. -0.000001) must not be
    // stretched over the whole height. Only values clearly below zero move the bottom down.
    const low = Math.min(...points);
    const high = Math.max(...points);
    const tolerance = 1e-3 * Math.max(1, Math.abs(low), Math.abs(high));
    const min = low < -tolerance ? low : 0;
    const max = Math.max(high, 0, min + tolerance);
    const x = (i: number) => (i + HISTORY - points.length) / (HISTORY - 1) * GRAPH_W;
    const y = (v: number) => {
        const fraction = Math.max(0, Math.min(1, (v - min) / (max - min)));
        return GRAPH_H - 1 - fraction * (GRAPH_H - 2);
    };
    return <svg className={'tt-vov-graph'} width={GRAPH_W} height={GRAPH_H} aria-hidden={true}>
        <polyline points={points.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}/>
    </svg>;
}

/**
 * Overlay in the bottom left corner of the block graph: the values the VMS sets on the newest previewed voice right
 * now (the last note started; ud3synth_voice_values), with
 * a small graph of the last seconds. Volume, frequency and ontime are always shown, other values if the map's blocks
 * change them.
 */
export function VoiceOverlay(props: {engine?: PreviewEngine, map: BlockMap}) {
    const [current, setCurrent] = useState<number[]>();
    const [history, setHistory] = useState<Histories>({});
    useEffect(() => {
        if (!props.engine) {
            return;
        }
        const unsubscribe = props.engine.subscribe((state) => {
            setCurrent(state.values);
            setHistory((old) => {
                const next: Histories = {};
                VOICE_VALUE_ORDER.forEach((value, i) => {
                    const points = old[value] || [];
                    next[value] = [...points.slice(-(HISTORY - 1)), state.values ? state.values[i] / 1e6 : 0];
                });
                return next;
            });
        });
        return () => {
            unsubscribe();
        };
    }, [props.engine]);
    if (!props.engine) {
        return null;
    }
    const changed = new Set(props.map.blocks.map((b) => b.target as KnownValue));
    const shown = VOICE_VALUE_ORDER.filter((v) => FIXED.includes(v) || changed.has(v));
    return <div className={'tt-vov'} aria-label={'Values of the previewed note'}>
        {shown.map((value) => {
            const info = targetInfo(value);
            const model = current ? current[VOICE_VALUE_ORDER.indexOf(value)] / 1e6 : undefined;
            return <div className={'tt-vov-row'} key={value}>
                <span className={'tt-vov-name'}>{info.name}</span>
                <span className={'tt-vov-value'}>{model === undefined ? '–' : formatDisplay(info, model)}</span>
                <Sparkline points={history[value] || []}/>
            </div>;
        })}
    </div>;
}
