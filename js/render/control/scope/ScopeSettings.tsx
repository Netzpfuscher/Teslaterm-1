import React, {useEffect, useRef, useState} from "react";
import {Hint} from "../../TTWidgets";
import {NumericTelemetryMetadata} from "../../../common/TelemetryTypes";
import {channelLabel, TraceConfig} from './Trace';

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
    // 'bar': channel boxes in a row below the screen (bench scope style); 'list': a column next to it
    variant?: 'bar' | 'list';
}

/** Channel boxes: number tag in the channel's colour, name, scale and the newest value; click to show or hide */
export function ScopeSettings(props: ScopeSettingsProps) {
    // Source picker (right-click a channel; registered telemetry only). `view`: the window it opened in (the scope can be
    // popped out)
    const [menu, setMenu] = useState<{channel: number, x: number, y: number, view: Window}>();
    const menuRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!menu) {
            return undefined;
        }
        const onDown = (ev: MouseEvent) => {
            if (!menuRef.current?.contains(ev.target as Node)) {
                setMenu(undefined);
            }
        };
        const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && setMenu(undefined);
        menu.view.addEventListener('mousedown', onDown, true);
        menu.view.addEventListener('keydown', onKey);
        return () => {
            menu.view.removeEventListener('mousedown', onDown, true);
            menu.view.removeEventListener('keydown', onKey);
        };
    }, [menu]);
    const canPick = (props.sources?.length || 0) > 0 && !!props.onSelectSource;
    const bar = props.variant === 'bar';
    return <aside className={'tt-scope-settings' + (bar ? ' tt-scope-channel-bar' : '')}>
        {!bar && <div className={'tt-scope-settings-title'}>Channels</div>}
        {props.configs.length === 0 && <div className={'tt-scope-empty'}>Waiting for traces…</div>}
        {props.configs.map((cfg) => {
            const hidden = props.hidden?.has(cfg.name);
            const latest = props.latest?.get(cfg.name);
            const hint = [
                props.toggle ? (hidden ? 'Click to show this channel.' : 'Click to hide this channel.') : undefined,
                canPick ? 'Right-click to choose which UD3 value it shows.' : undefined,
            ].filter((part) => part).join(' ');
            return <Hint key={`${cfg.id}-${cfg.name}`} hint={hint || undefined} placement={bar ? 'top' : 'left'}>
                <button
                    type={'button'}
                    className={'tt-scope-channel-card' + (hidden ? ' tt-scope-channel-hidden' : '')}
                    style={{'--tt-channel-color': cfg.wavecolor} as React.CSSProperties}
                    aria-pressed={!hidden}
                    onClick={() => props.toggle?.(cfg.name)}
                    onContextMenu={(ev) => {
                        if (canPick) {
                            ev.preventDefault();
                            const view = ev.view as unknown as Window;
                            // Keep the menu on the screen
                            setMenu({
                                channel: cfg.id, view,
                                x: Math.max(4, Math.min(ev.clientX, view.innerWidth - 230)),
                                y: Math.max(4, Math.min(ev.clientY, view.innerHeight - 300)),
                            });
                        }
                    }}
                >
                    <span className={'tt-scope-channel-letter'} style={{background: cfg.wavecolor}}>
                        {channelLabel(cfg)}
                    </span>
                    <span className={'tt-scope-channel-copy tt-grow'}>
                        <span className={'tt-scope-channel-name'}>{cfg.name}</span>
                        <span className={'tt-scope-channel-meta'} style={{color: cfg.wavecolor}}>
                            {cfg.perDiv.toFixed(cfg.perDiv < 10 ? 2 : 0)} {cfg.unit}/div
                        </span>
                    </span>
                    {latest !== undefined && <span className={'tt-mono tt-scope-channel-value'}>
                        {latest.toFixed(Math.abs(latest) >= 100 ? 0 : 1)} {cfg.unit}
                    </span>}
                </button>
            </Hint>;
        })}
        {menu && <div
            ref={menuRef}
            className={'dropdown-menu show tt-scope-source-menu'}
            style={{left: menu.x, maxHeight: menu.view.innerHeight - menu.y - 8, top: menu.y}}
            role={'menu'}
            onContextMenu={(ev) => ev.preventDefault()}
        >
            <div className={'dropdown-header'}>Channel {menu.channel + 1} shows</div>
            {(props.sources || []).map((source) => <button
                type={'button'}
                key={source.id}
                className={'dropdown-item' + (props.selected?.[menu.channel] === source.name ? ' active' : '')}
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
