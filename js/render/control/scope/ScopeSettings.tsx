import React, {CSSProperties} from "react";
import {TTComponent} from "../../TTComponent";
import {TraceConfig} from './Trace'

class TraceSettings extends TTComponent<TraceConfig, {}> {
    render(): React.ReactNode {
        const dotStyle: CSSProperties = {
            backgroundColor: this.props.wavecolor,
            boxShadow: `0 0 10px ${this.props.wavecolor}`,
        };
        return <div className={'tt-scope-channel-card'}>
            <span className={'tt-scope-channel-dot'} style={dotStyle}/>
            <div className={'tt-scope-channel-copy'}>
                <div className={'tt-scope-channel-name'}>{this.props.name}</div>
                <div className={'tt-scope-channel-meta'}>
                    {this.props.perDiv.toFixed(2)} {this.props.unit} / div
                </div>
            </div>
        </div>;
    }
}

export interface ScopeSettingsProps {
    configs: TraceConfig[];
}

export class ScopeSettings extends TTComponent<ScopeSettingsProps, {}> {
    render(): React.ReactNode {
        return <aside className={'tt-scope-settings'}>
            <div className={'tt-scope-settings-title'}>Channels</div>
            {this.props.configs.length === 0
                ? <div className={'tt-scope-empty'}>Waiting for traces…</div>
                : this.props.configs.map((cfg, i) => <TraceSettings {...cfg} key={i}/>)}
        </aside>;
    }
}
