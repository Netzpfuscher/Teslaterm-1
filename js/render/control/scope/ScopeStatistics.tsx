import React from "react";
import {measuredFrom, OscilloscopeTrace} from "./Trace";

export interface StatisticsProps {
    traces: OscilloscopeTrace[];
    clearStats: () => any;
}

function format(value: number | undefined) {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2);
}

/** MIN / MAX / RMS per channel since the last reset; click to reset */
export function ScopeStatistics(props: StatisticsProps) {
    return <div
        className={'tt-scope-stats'}
        title={'Minimum, maximum and RMS since the last reset. Click to reset them.'}
        onClick={(ev) => {
            ev.stopPropagation();
            props.clearStats();
        }}
    >
        {props.traces.length === 0 && <span className={'tt-scope-stats-empty'}>No active channels</span>}
        {props.traces.map((trace) => ({stats: measuredFrom(trace.memory.statsSinceReset()), trace})).map(({trace, stats}) =>
            <div className={'tt-scope-stat-card'} key={trace.config.name}>
            <div className={'tt-scope-stat-heading'}>
                <span className={'tt-scope-stat-swatch'} style={{background: trace.config.wavecolor}}/>
                <span className={'tt-scope-stat-name'}>{trace.config.name}</span>
            </div>
            <div className={'tt-scope-stat-values'}>
                <span><b>MIN</b><span style={{color: trace.config.wavecolor}}>{format(stats?.min)}</span></span>
                <span><b>MAX</b><span style={{color: trace.config.wavecolor}}>{format(stats?.max)}</span></span>
                <span><b>RMS</b><span style={{color: trace.config.wavecolor}}>{format(stats?.rms)}</span></span>
            </div>
        </div>)}
    </div>;
}
