import React from "react";
import {Hint} from "../../TTWidgets";
import {TraceConfig, traceLetter} from './Trace';

export interface ScopeSettingsProps {
    configs: TraceConfig[];
    // Names of the channels that are not drawn
    hidden?: Set<string>;
    toggle?: (name: string) => any;
    // Latest value of each channel, by name
    latest?: Map<string, number>;
}

/** Channel list next to the plot: colour, letter, scale; click to show or hide a channel */
export function ScopeSettings(props: ScopeSettingsProps) {
    return <aside className={'tt-scope-settings'}>
        <div className={'tt-scope-settings-title'}>Channels</div>
        {props.configs.length === 0 && <div className={'tt-scope-empty'}>Waiting for traces…</div>}
        {props.configs.map((cfg) => {
            const hidden = props.hidden?.has(cfg.name);
            const latest = props.latest?.get(cfg.name);
            return <Hint key={cfg.name} hint={props.toggle ? (hidden ? 'Click to show this channel' :
                'Click to hide this channel') : undefined} placement={'left'}>
                <button
                    type={'button'}
                    className={'tt-scope-channel-card' + (hidden ? ' tt-scope-channel-hidden' : '')}
                    aria-pressed={!hidden}
                    onClick={() => props.toggle?.(cfg.name)}
                >
                    <span className={'tt-scope-channel-letter'} style={{background: cfg.wavecolor}}>
                        {traceLetter(cfg.name)}
                    </span>
                    <span className={'tt-scope-channel-copy tt-grow'}>
                        <span className={'tt-scope-channel-name'}>{cfg.name}</span>
                        <span className={'tt-scope-channel-meta'} style={{color: cfg.wavecolor}}>
                            {cfg.perDiv.toFixed(cfg.perDiv < 10 ? 2 : 0)} {cfg.unit}/div
                        </span>
                    </span>
                    {latest !== undefined && <span className={'tt-mono'}>
                        {latest.toFixed(Math.abs(latest) >= 100 ? 0 : 1)} {cfg.unit}
                    </span>}
                </button>
            </Hint>;
        })}
    </aside>;
}
