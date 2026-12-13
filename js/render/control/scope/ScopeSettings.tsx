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
    // Numeric telemetry values the scope can show
    sources?: NumericTelemetryMetadata[];
    // Values shown, by channel slot (undefined: a free slot)
    shown?: Array<string | undefined>;
    // Shows a value in a new channel, or removes it from the scope
    onToggleSource?: (sourceName: string) => any;
    // Newest recorded value of a source (shown in the picker)
    sourceLatest?: (sourceName: string) => number | undefined;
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

/** Newest value as the channel boxes show it */
function formatLatest(value: number, unit: string) {
    return `${value.toFixed(Math.abs(value) >= 100 ? 0 : 1)} ${unit}`;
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
    cfg: TraceConfig, settings: ScopeSettingsProps, openMenu?: (ev: React.MouseEvent) => void, onRemove?: () => void,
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
                'top)'}>
                <span className={'tt-scope-channel-name'}>{cfg.name}</span>
                {latest !== undefined && <span className={'tt-mono tt-scope-channel-value'}>
                    {formatLatest(latest, cfg.unit)}
                </span>}
                {props.onRemove && <Hint hint={'Remove this trace from the scope. The value keeps being recorded: ' +
                    'add it again with Traces and its past is still there.'}>
                    <button type={'button'} className={'tt-scope-tile-btn tt-scope-tile-remove'}
                        aria-label={'Remove ' + cfg.name + ' from the scope'}
                        onClick={(ev) => {
                            ev.stopPropagation();
                            props.onRemove();
                        }}>
                        <Icon name={'x-lg'}/>
                    </button>
                </Hint>}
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

interface SourceMenu {
    view: Window;
    left: number;
    // Either the top edge (opens downwards) or the bottom edge (opens upwards), and the room it has
    top?: number;
    bottom?: number;
    maxHeight: number;
}

/** Where the trace picker opens: at the mouse (right-click) or below / above the button that opened it */
function placeMenu(ev: React.MouseEvent): SourceMenu {
    const view = ev.view as unknown as Window;
    const anchor = ev.type === 'contextmenu' ?
        {bottom: ev.clientY, left: ev.clientX, top: ev.clientY} :
        (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const left = Math.max(4, Math.min(anchor.left, view.innerWidth - 260));
    const below = view.innerHeight - anchor.bottom - 8;
    const above = anchor.top - 8;
    if (below >= 240 || below >= above) {
        return {left, maxHeight: below, top: anchor.bottom + 2, view};
    }
    return {bottom: view.innerHeight - anchor.top + 2, left, maxHeight: above, view};
}

/** Channel boxes: number tag in the channel's colour, name, scale and the newest value; click to show or hide */
export function ScopeSettings(props: ScopeSettingsProps) {
    // Trace picker (Traces button or right-click a channel; registered telemetry only). `view`: the window it opened in
    // (the scope can be popped out)
    const [menu, setMenu] = useState<SourceMenu>();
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
    const canPick = (props.sources?.length || 0) > 0 && !!props.onToggleSource;
    const bar = props.variant === 'bar';
    const openMenu = canPick ? (ev: React.MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        setMenu(placeMenu(ev));
    } : undefined;
    return <aside className={'tt-scope-settings' + (bar ? ' tt-scope-channel-bar' : '')}>
        {!bar && <div className={'tt-scope-settings-title'}>Channels</div>}
        {props.configs.length === 0 && <div className={'tt-scope-empty'}>
            {canPick ? 'No traces shown: add values with Traces' : 'Waiting for traces…'}
        </div>}
        {props.configs.map((cfg) => {
            if (bar) {
                return <ChannelTile key={`${cfg.id}-${cfg.name}`} cfg={cfg} settings={props} openMenu={openMenu}
                    onRemove={canPick ? () => props.onToggleSource(cfg.name) : undefined}/>;
            }
            const hidden = props.hidden?.has(cfg.name);
            const latest = props.latest?.get(cfg.name);
            const hint = [
                props.toggle ? (hidden ? 'Click to show this channel.' : 'Click to hide this channel.') : undefined,
                canPick ? 'Right-click to choose which UD3 values the scope shows.' : undefined,
            ].filter((part) => part).join(' ');
            return <Hint key={`${cfg.id}-${cfg.name}`} hint={hint || undefined} placement={bar ? 'top' : 'left'}>
                <button
                    type={'button'}
                    className={'tt-scope-channel-card' + (hidden ? ' tt-scope-channel-hidden' : '') +
                        (props.selectedChannel === cfg.name ? ' tt-scope-channel-selected' : '')}
                    style={{'--tt-channel-color': cfg.wavecolor} as React.CSSProperties}
                    aria-pressed={!hidden}
                    onClick={() => props.toggle?.(cfg.name)}
                    onContextMenu={openMenu}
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
                        {formatLatest(latest, cfg.unit)}
                    </span>}
                </button>
            </Hint>;
        })}
        {canPick && <Hint hint={'Choose which UD3 values the scope shows, as many as you like: each one gets its own ' +
            'channel. Every value is recorded all the time, so a value added after an event comes with its past.'}>
            <button type={'button'} className={'tt-scope-traces-btn'} onClick={openMenu}
                aria-haspopup={'menu'} aria-expanded={!!menu}>
                <Icon name={'plus-lg'}/> Traces
            </button>
        </Hint>}
        {menu && <div
            ref={menuRef}
            className={'dropdown-menu show tt-scope-source-menu'}
            style={{bottom: menu.bottom, left: menu.left, maxHeight: menu.maxHeight, top: menu.top}}
            role={'menu'}
            onContextMenu={(ev) => ev.preventDefault()}
        >
            <div className={'dropdown-header'}>Traces on the scope</div>
            <div className={'tt-scope-source-note'}>Tick as many values as you like. All values are recorded: one you
                add comes with its past.</div>
            {(props.sources || []).map((source) => {
                const latest = props.sourceLatest?.(source.name);
                const on = !!props.shown?.includes(source.name);
                // The channel that shows this value
                const shownIn = props.configs.filter((cfg) => cfg.name === source.name);
                return <button
                    type={'button'}
                    key={source.id}
                    role={'menuitemcheckbox'}
                    aria-checked={on}
                    className={'dropdown-item' + (on ? ' tt-scope-source-on' : '')}
                    onClick={() => props.onToggleSource?.(source.name)}
                >
                    <span className={'tt-scope-source-name'}>
                        <Icon name={on ? 'check-square-fill' : 'square'}/>
                        {shownIn.map((cfg) => <span key={cfg.id} className={'tt-scope-source-tag'}
                            style={{background: cfg.wavecolor}} title={'Channel ' + channelLabel(cfg)}>
                            {channelLabel(cfg)}
                        </span>)}
                        {source.name}
                    </span>
                    <span className={'tt-mono tt-scope-source-unit'}>
                        {latest !== undefined ? formatLatest(latest, source.unit) : source.unit}
                    </span>
                </button>;
            })}
        </div>}
    </aside>;
}
