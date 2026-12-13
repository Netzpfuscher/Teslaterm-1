import React, {useEffect, useRef, useState} from "react";
import {Hint, Icon} from "../../TTWidgets";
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
    // Selected channel (by name): its box is highlighted; clicking a box selects its channel
    selectedChannel?: string;
    onSelectChannel?: (name: string) => any;
    // Vertical scale per channel (bar only): zoom in 1-2-5 steps (direction 1: more per division), offset, reset
    onZoom?: (name: string, direction: 1 | -1) => any;
    onOffset?: (name: string, offset: number) => any;
    onResetScale?: (name: string) => any;
}

/** A number with three significant digits, without trailing zeros (62.5, 50, 0.2) */
export function formatScale(value: number) {
    if (!Number.isFinite(value)) {
        return '–';
    }
    return String(Number(value.toPrecision(3)));
}

/** Calls onStep(+1 / -1) for each wheel notch over the element (not passive: the page must not scroll) */
function useWheelSteps(onStep: (direction: 1 | -1) => void) {
    const ref = useRef<HTMLElement>(null);
    const latest = useRef(onStep);
    latest.current = onStep;
    useEffect(() => {
        const element = ref.current;
        if (!element) {
            return undefined;
        }
        let accumulated = 0;
        const onWheel = (ev: WheelEvent) => {
            ev.preventDefault();
            accumulated += ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaY;
            while (Math.abs(accumulated) >= 60) {
                latest.current(accumulated > 0 ? 1 : -1);
                accumulated -= Math.sign(accumulated) * 100;
            }
        };
        element.addEventListener('wheel', onWheel, {passive: false});
        return () => element.removeEventListener('wheel', onWheel);
    }, []);
    return ref;
}

/** Offset field: shows the channel's offset, takes a new one on Enter or when leaving the field */
function OffsetInput(props: {value: number, step: number, unit: string, onCommit: (value: number) => void}) {
    const [text, setText] = useState<string>();
    const commit = () => {
        const value = Number.parseFloat(text ?? '');
        if (text !== undefined && Number.isFinite(value)) {
            props.onCommit(value);
        }
        setText(undefined);
    };
    return <span className={'tt-scope-tile-offset'}>
        <input
            className={'form-control form-control-sm'}
            aria-label={'Offset'}
            type={'number'}
            step={formatScale(props.step)}
            value={text ?? formatScale(props.value)}
            onChange={(ev) => {
                const value = Number.parseFloat(ev.target.value);
                // The arrows of the field step at once; typing waits for Enter
                if (text === undefined && Number.isFinite(value)) {
                    props.onCommit(value);
                } else {
                    setText(ev.target.value);
                }
            }}
            onKeyDown={(ev) => {
                if (ev.key === 'Enter') {
                    commit();
                } else if (ev.key === 'Escape') {
                    setText(undefined);
                } else if (ev.key.length === 1 || ev.key === 'Backspace' || ev.key === 'Delete') {
                    setText((old) => old ?? formatScale(props.value));
                }
            }}
            onBlur={commit}
        />
        <span className={'tt-scope-tile-unit'}>{props.unit}</span>
    </span>;
}

function ChannelTile(props: {
    cfg: TraceConfig, settings: ScopeSettingsProps, openMenu?: (ev: React.MouseEvent) => void,
}) {
    const {cfg, settings} = props;
    const hidden = settings.hidden?.has(cfg.name);
    const latest = settings.latest?.get(cfg.name);
    const selected = settings.selectedChannel === cfg.name;
    const zoom = (direction: 1 | -1) => settings.onZoom?.(cfg.name, direction);
    const wheelRef = useWheelSteps(zoom);
    return <div
        className={'tt-scope-channel-card tt-scope-channel-tile' + (hidden ? ' tt-scope-channel-hidden' : '') +
            (selected ? ' tt-scope-channel-selected' : '')}
        style={{'--tt-channel-color': cfg.wavecolor} as React.CSSProperties}
        onClick={() => settings.onSelectChannel?.(cfg.name)}
        onContextMenu={props.openMenu}
    >
        <Hint hint={hidden ? 'Hidden: click to show this channel' : 'Click to hide this channel'}>
            <button
                type={'button'}
                className={'tt-scope-channel-letter'}
                style={{background: cfg.wavecolor}}
                aria-pressed={!hidden}
                aria-label={(hidden ? 'Show ' : 'Hide ') + cfg.name}
                onClick={(ev) => {
                    ev.stopPropagation();
                    settings.toggle?.(cfg.name);
                }}
            >{hidden ? <Icon name={'eye-slash'}/> : channelLabel(cfg)}</button>
        </Hint>
        <span className={'tt-scope-channel-copy tt-grow'}>
            <span className={'tt-scope-channel-row'} title={'Click to select this channel (its zero tag comes to the ' +
                'top)' + (props.openMenu ? '. Right-click to choose which UD3 value it shows.' : '')}>
                <span className={'tt-scope-channel-name'}>{cfg.name}</span>
                {latest !== undefined && <span className={'tt-mono tt-scope-channel-value'}>
                    {latest.toFixed(Math.abs(latest) >= 100 ? 0 : 1)} {cfg.unit}
                </span>}
            </span>
            <span className={'tt-scope-channel-row tt-scope-tile-controls'}>
                <Hint hint={'Zoom out: more per division (1-2-5 steps)'}>
                    <button type={'button'} className={'tt-scope-tile-btn'} aria-label={'Zoom out ' + cfg.name}
                        onClick={() => zoom(1)}><Icon name={'zoom-out'}/></button>
                </Hint>
                <Hint hint={'Scale of this channel per division (a bigger window shows more divisions). Zooming keeps the ' +
                    'channel\'s zero tag in place. The mouse wheel here zooms too; Ctrl+wheel in the picture zooms ' +
                    'the selected channel.'}>
                    <span ref={wheelRef as React.RefObject<HTMLSpanElement>} className={'tt-scope-tile-scale'}
                        style={{color: cfg.wavecolor}}>
                        {formatScale(cfg.perDiv)} {cfg.unit}/div
                    </span>
                </Hint>
                <Hint hint={'Zoom in: less per division (1-2-5 steps)'}>
                    <button type={'button'} className={'tt-scope-tile-btn'} aria-label={'Zoom in ' + cfg.name}
                        onClick={() => zoom(-1)}><Icon name={'zoom-in'}/></button>
                </Hint>
                <Hint hint={'Offset: the value at the bottom edge of the screen. You can also drag the channel\'s ' +
                    'zero tag (left edge of the picture), or drag the picture up or down while the channel is selected.'}>
                    <span>
                        <OffsetInput
                            value={cfg.visualOffset}
                            step={cfg.perDiv / 5}
                            unit={cfg.unit}
                            onCommit={(value) => settings.onOffset?.(cfg.name, value)}
                        />
                    </span>
                </Hint>
                {!cfg.isDefaultScale && <Hint hint={'Back to the default scale and offset of this channel (its full ' +
                    'range over the screen)'}>
                    <button type={'button'} className={'tt-scope-tile-btn'} aria-label={'Reset scale of ' + cfg.name}
                        onClick={() => settings.onResetScale?.(cfg.name)}>
                        <Icon name={'arrow-counterclockwise'}/>
                    </button>
                </Hint>}
            </span>
        </span>
    </div>;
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
            const openMenu = canPick ? (ev: React.MouseEvent) => {
                ev.preventDefault();
                const view = ev.view as unknown as Window;
                // Keep the menu on the screen
                setMenu({
                    channel: cfg.id, view,
                    x: Math.max(4, Math.min(ev.clientX, view.innerWidth - 230)),
                    y: Math.max(4, Math.min(ev.clientY, view.innerHeight - 300)),
                });
            } : undefined;
            if (bar) {
                return <ChannelTile key={`${cfg.id}-${cfg.name}`} cfg={cfg} settings={props} openMenu={openMenu}/>;
            }
            const hidden = props.hidden?.has(cfg.name);
            const latest = props.latest?.get(cfg.name);
            const hint = [
                props.toggle ? (hidden ? 'Click to show this channel.' : 'Click to hide this channel.') : undefined,
                canPick ? 'Right-click to choose which UD3 value it shows.' : undefined,
            ].filter((part) => part).join(' ');
            return <Hint key={`${cfg.id}-${cfg.name}`} hint={hint || undefined} placement={bar ? 'top' : 'left'}>
                <button
                    type={'button'}
                    className={'tt-scope-channel-card' + (hidden ? ' tt-scope-channel-hidden' : '') +
                        (props.selectedChannel === cfg.name ? ' tt-scope-channel-selected' : '')}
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
