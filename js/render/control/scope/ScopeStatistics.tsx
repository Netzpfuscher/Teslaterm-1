import React, {CSSProperties} from "react";
import {TTComponent} from "../../TTComponent";
import {OscilloscopeTrace, TraceConfig, TraceStats} from "./Trace";

interface SingleStatProps {
    stat: TraceStats;
    config: TraceConfig;
}

class SingleTraceStats extends TTComponent<SingleStatProps, {}> {
    private format(value: number) {
        return Number.isFinite(value) ? value.toFixed(2) : "—";
    }

    public render(): React.ReactNode {
        const dotStyle: CSSProperties = {
            backgroundColor: this.props.config.wavecolor,
            boxShadow: `0 0 8px ${this.props.config.wavecolor}`,
        };
        return <div className={'tt-scope-stat-card'}>
            <div className={'tt-scope-stat-heading'}>
                <span className={'tt-scope-channel-dot'} style={dotStyle}/>
                <span className={'tt-scope-stat-name'}>{this.props.config.name}</span>
            </div>
            <div className={'tt-scope-stat-values'}>
                <span><b>MIN</b> {this.format(this.props.stat.min)}</span>
                <span><b>MAX</b> {this.format(this.props.stat.max)}</span>
                <span><b>RMS</b> {this.format(this.props.stat.rms)}</span>
            </div>
        </div>;
    }
}

export interface StatisticsProps {
    traces: OscilloscopeTrace[];
    clearStats: () => any;
}

export class ScopeStatistics extends TTComponent<StatisticsProps, {}> {
    public render(): React.ReactNode {
        return <div
            className={'tt-scope-stats'}
            title={'Click to reset trace statistics'}
            onClick={(ev) => {
                ev.stopPropagation();
                this.props.clearStats();
            }}
        >
            {this.props.traces.length === 0
                ? <span className={'tt-scope-stats-empty'}>No active channels</span>
                : this.props.traces.map((t, i) =>
                    <SingleTraceStats stat={t.stats} config={t.config} key={i}/>,
                )}
        </div>;
    }
}
