import React, {useEffect, useState} from "react";
import {Hint} from "../../TTWidgets";
import {NumericTelemetryMetadata} from "../../../common/TelemetryTypes";
import {TraceConfig, traceLetter} from './Trace';

export interface ScopeSettingsProps {
    configs: TraceConfig[];
    // Names of the channels that are not drawn
    hidden?: Set<string>;
    toggle?: (name: string) => any;
    // Latest value of each channel, by name
    latest?: Map<string, number>;
    // Numeric telemetry sources available for assignment
    sources?: NumericTelemetryMetadata[];
    // Selected source name per channel index
    selected?: string[];
    onSelectSource?: (channel: number, sourceName: string) => any;
}

/** Channel list next to the plot: colour, letter, scale; click to show or hide a channel */
export function ScopeSettings(props: ScopeSettingsProps) {
    const [menu, setMenu] = useState<{channel: number, x: number, y: number}>();
    useEffect(() => {
        if (!menu) return undefined;
        const close = () => setMenu(undefined);
        window.addEventListener('click', close);
        return () => window.removeEventListener('click', close);
    }, [menu]);
    return <aside className={'tt-scope-settings'}>
        <div className={'tt-scope-settings-title'}>Channels</div>
        {props.configs.length === 0 && <div className={'tt-scope-empty'}>Waiting for traces…</div>}
        {props.configs.map((cfg, channel) => {
            const hidden = props.hidden?.has(cfg.name);
            const latest = props.latest?.get(cfg.name);
            return <Hint key={`${channel}-${cfg.name}`} hint={props.toggle ? (hidden ? 'Click to show this channel' :
                'Click to hide this channel') : undefined} placement={'left'}>
                <button
                    type={'button'}
                    className={'tt-scope-channel-card' + (hidden ? ' tt-scope-channel-hidden' : '')}
                    aria-pressed={!hidden}
                    onClick={() => props.toggle?.(cfg.name)}
                    onContextMenu={(ev) => {
                        if ((props.sources?.length || 0) > 0) {
                            ev.preventDefault();
                            setMenu({channel, x: ev.clientX, y: ev.clientY});
                        }
                    }}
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
        {menu && <div
            className={'tt-scope-source-menu'}
            style={{left: menu.x, top: menu.y}}
            onClick={(ev) => ev.stopPropagation()}
        >
            <div className={'tt-scope-source-heading'}>Channel {menu.channel + 1} source</div>
            {(props.sources || []).map((source) => <button
                type={'button'}
                key={source.id}
                className={'tt-scope-source-item' + (props.selected?.[menu.channel] === source.name ? ' active' : '')}
                onClick={() => {
                    props.onSelectSource?.(menu.channel, source.name);
                    setMenu(undefined);
                }}
            >
                <span>{source.name}</span>
                <span className={'tt-scope-source-unit'}>{source.unit}</span>
            </button>)}
        </div>}
    </aside>;
}
