import React, {useState} from "react";
import {Overlay, Popover} from "react-bootstrap";
import {CoilID} from "../../common/constants";
import {AlwaysOnTopButton} from "../PopOutControls";
import {PopOutWindow} from "../PopOutWindow";
import {Hint, Icon} from "../TTWidgets";
import {CoilInfo, coilColor, coilName, MeterValue, meterDecimals, meterUnit} from "./CoilModel";
import {ArcGauge} from "./Controls";
import {AlarmEntry, AlarmLevel, ScreenModel} from "./ScreenModel";

interface SidebarProps {
    side: 'left' | 'right';
    title: string;
    railIcon: React.ReactNode;
    railLabel: string;
    pinned: boolean;
    setPinned: (pinned: boolean) => any;
    headExtra?: React.ReactNode;
    children: React.ReactNode;
    // Size of its own window when undocked
    windowSize: {width: number, height: number};
}

/** Rail at the screen edge; slides out on hover, can be pinned so it pushes the content aside */
function Sidebar(props: SidebarProps) {
    const [hover, setHover] = useState(false);
    const [undocked, setUndocked] = useState(false);
    if (undocked) {
        // Only the rail stays at the edge; clicking it brings the panel back
        return <div className={`tt-sidebar tt-sidebar-${props.side}`}>
            <div className={'tt-sidebar-inner'}>
                <Hint hint={`${props.title} is in its own window. Click to bring it back here.`} placement={
                    props.side === 'left' ? 'right' : 'left'}>
                    <button type={'button'} className={'tt-sidebar-rail tt-sidebar-rail-btn'}
                        onClick={() => setUndocked(false)}>
                        {props.railIcon}
                        <span className={'tt-sidebar-rail-label'}>{props.railLabel} · own window</span>
                    </button>
                </Hint>
            </div>
            <PopOutWindow
                title={props.title}
                kind={'sidebar-' + props.side}
                width={props.windowSize.width}
                height={props.windowSize.height}
                onClose={() => setUndocked(false)}
            >
                <div className={'tt-sidebar-panel tt-popout-sidebar'}>
                    <div className={'tt-sidebar-head'}>
                        <span className={'tt-panel-title'}>{props.title}</span>
                        {props.headExtra}
                        <AlwaysOnTopButton/>
                        <Hint hint={'Back into the main window'}>
                            <button type={'button'} className={'tt-chip-btn'} onClick={() => setUndocked(false)}>
                                <Icon name={'box-arrow-in-down-left'}/> Dock
                            </button>
                        </Hint>
                    </div>
                    {props.children}
                </div>
            </PopOutWindow>
        </div>;
    }
    const open = hover || props.pinned;
    return <div
        className={`tt-sidebar tt-sidebar-${props.side}` + (props.pinned ? ' tt-sidebar-pinned' : '') +
            (open ? ' tt-sidebar-open' : '')}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
    >
        <div className={'tt-sidebar-inner'}>
            <div className={'tt-sidebar-rail'}>
                {props.railIcon}
                <span className={'tt-sidebar-rail-label'}>{props.railLabel}</span>
            </div>
            <div className={'tt-sidebar-panel'}>
                <div className={'tt-sidebar-head'}>
                    <span className={'tt-panel-title'}>{props.title}</span>
                    {props.headExtra}
                    <Hint hint={props.pinned ? 'Unpin: slide back in when the mouse leaves' :
                        'Pin in place: stays open and pushes the content aside'}>
                        <button
                            type={'button'}
                            className={'tt-chip-btn' + (props.pinned ? ' tt-chip-btn-accent' : '')}
                            aria-pressed={props.pinned}
                            onClick={() => props.setPinned(!props.pinned)}
                        ><Icon name={'pin-angle'}/>{props.pinned ? 'Pinned' : 'Pin'}</button>
                    </Hint>
                    <Hint hint={'Undock into its own window'}>
                        <button
                            type={'button'}
                            className={'tt-chip-btn'}
                            aria-label={'Undock'}
                            onClick={() => {
                                setUndocked(true);
                                setHover(false);
                            }}
                        ><Icon name={'box-arrow-up-right'}/></button>
                    </Hint>
                </div>
                {props.children}
            </div>
        </div>
    </div>;
}

const LEVEL_COLOR: {[level in AlarmLevel]: string} = {
    err: 'var(--tt-live-line)',
    info: 'var(--tt-off)',
    warn: 'var(--tt-warn-strong)',
};

export function AlarmSidebar(props: {
    model: ScreenModel, alarms: AlarmEntry[], clearInfo: () => any, clearAll: () => any, pinned: boolean,
    setPinned: (p: boolean) => any,
}) {
    const relevant = props.alarms.filter((a) => a.level !== 'info');
    return <Sidebar
        side={'left'}
        title={'Alarms'}
        windowSize={{height: 720, width: 420}}
        pinned={props.pinned}
        setPinned={props.setPinned}
        railLabel={'Alarms'}
        railIcon={<span className={'tt-rail-icon'}>
            <Icon name={'bell'}/>
            <span className={'tt-rail-count'} style={{background: alarmBadgeColor(props.alarms)}}>
                {relevant.length}
            </span>
        </span>}
        headExtra={<ClearButtons clearInfo={props.clearInfo} clearAll={props.clearAll}/>}
    >
        <AlarmList model={props.model} alarms={props.alarms}/>
    </Sidebar>;
}

export function AlarmList(props: {model: ScreenModel, alarms: AlarmEntry[]}) {
    const coilByID = (id: CoilID) => props.model.coils.find((c) => c.id === id);
    return <>
        {props.alarms.length === 0 && <div className={'tt-empty-note'}>Nothing happened yet.</div>}
        <div className={'tt-alarm-entries'}>
            {props.alarms.map((alarm, i) => {
                const coil = alarm.coil !== undefined ? coilByID(alarm.coil) : undefined;
                return <div className={'tt-alarm-entry'} key={i}>
                    <span className={'tt-dot'} style={{background: LEVEL_COLOR[alarm.level]}}/>
                    <div className={'tt-alarm-entry-body'}>
                        <div className={'tt-alarm-entry-meta'}>
                            <span className={'tt-mono'}>{alarm.time.toLocaleTimeString()}</span>
                            <span style={{color: coil ? coilColor(coil.index) : undefined}}>
                                {coil ? coilName(coil) : 'All coils'}
                            </span>
                        </div>
                        <div>{alarm.message}</div>
                    </div>
                </div>;
            })}
        </div>
    </>;
}

/** Colour of the alarm count badge: the worst alarm in the list */
export function alarmBadgeColor(alarms: AlarmEntry[]) {
    if (alarms.some((a) => a.level === 'err')) {
        return LEVEL_COLOR.err;
    } else if (alarms.some((a) => a.level === 'warn')) {
        return LEVEL_COLOR.warn;
    }
    return '';
}

function ClearButtons(props: {clearInfo: () => any, clearAll: () => any}) {
    return <span className={'tt-section-row'}>
        <Hint hint={'Remove all info entries, keep warnings and errors'}>
            <button type={'button'} className={'tt-chip-btn'} onClick={props.clearInfo}>Clear info</button>
        </Hint>
        <Hint hint={'Remove every entry, also warnings and errors (the coils keep their state: a set kill bit stays ' +
            'set)'}>
            <button type={'button'} className={'tt-chip-btn'} onClick={props.clearAll}>Clear all</button>
        </Hint>
    </span>;
}

/** Standard view: bell in the top bar that opens the alarm list */
export function AlarmBell(props: {model: ScreenModel, alarms: AlarmEntry[], clearInfo: () => any,
    clearAll: () => any}) {
    const [open, setOpen] = useState(false);
    const ref = React.useRef<HTMLButtonElement>(null);
    const relevant = props.alarms.filter((a) => a.level !== 'info');
    return <>
        <Hint hint={'Alarms and events'} placement={'bottom'}>
            <button
                type={'button'}
                ref={ref}
                className={'tt-bar-btn tt-bell'}
                aria-label={'Alarms'}
                onClick={() => setOpen(!open)}
            >
                <Icon name={'bell'}/>
                <span className={'tt-rail-count'} style={{background: alarmBadgeColor(props.alarms)}}>
                    {relevant.length}
                </span>
            </button>
        </Hint>
        <Overlay target={ref.current} show={open} placement={'bottom-end'} rootClose onHide={() => setOpen(false)}>
            <Popover className={'tt-alarm-popover'}>
                <Popover.Header>
                    <span className={'tt-section-row'}>
                        <span className={'tt-panel-title'}>Alarms</span>
                        <ClearButtons clearInfo={props.clearInfo} clearAll={props.clearAll}/>
                    </span>
                </Popover.Header>
                <Popover.Body><AlarmList model={props.model} alarms={props.alarms}/></Popover.Body>
            </Popover>
        </Overlay>
    </>;
}

function gaugeKey(meter: MeterValue) {
    return meter.config.name;
}

// The UD3's registered telemetry (newer firmware, meters with a unit) has every value, also the data rates and internal
// ones: only the gauges the old telemetry showed are on by default, the rest can be switched on in the gauge picker.
// Meters from the old telemetry (no unit) and Teslaterm's own are always on by default.
const DEFAULT_UD3_GAUGES = new Set([
    'Voltage', 'Temp1', 'Power', 'Current', 'Primary', 'Primary_RMS', 'Voices', 'Dutycycle',
]);

function shownByDefault(meter: MeterValue) {
    return meter.config.unit === undefined || DEFAULT_UD3_GAUGES.has(meter.config.name);
}

// Gauges Teslaterm knows itself (docs 02: real ontime, interrupter frequency, volume); the rest comes from the UD3
const REAL_ONTIME = 'Real ontime';
const INTERRUPTER_FREQUENCY = 'Interrupter frequency';
const VOLUME = 'Volume';

function virtualMeter(name: string, value: number, max: number): MeterValue {
    return {config: {max, meterId: -1, min: 0, name, scale: 1}, value};
}

/** The UD3's own meters plus the ones Teslaterm knows (what it sends as ontime, TR frequency and volume) */
function metersOf(model: ScreenModel, coil: CoilInfo): MeterValue[] {
    const result = coil.meters.filter((m) => m && m.config.name !== 'none');
    const sliders = coil.sliders;
    if (sliders) {
        result.push(virtualMeter(REAL_ONTIME, sliders.pw ?? 0, sliders.maxOntime || 1));
        result.push(virtualMeter(INTERRUPTER_FREQUENCY, sliders.bps, sliders.maxBPS || 1));
    }
    const coilVolume = model.mixer.coils[coil.id];
    const master = model.mixer.master;
    const volume = !coilVolume || coilVolume.muted || master.muted ? 0 :
        coilVolume.volumePercent * master.volumePercent / 100;
    result.push(virtualMeter(VOLUME, volume, 100));
    return result;
}

function displayName(name: string) {
    switch (name) {
        case 'Voltage': return 'Bus voltage';
        case 'Temp1': return 'Temperature';
        case 'Temp2': return 'Temperature 2';
        case 'Primary': return 'Primary peak current';
        case 'Primary_RMS': return 'Primary RMS current';
        case 'Current': return 'Supply current';
        case 'Dutycycle': return 'Duty cycle';
        // The mains breaker limiter: line current per phase, how far it has the primary current turned down (100 %:
        // not at all) and how warm its model of the breaker is (100 %: it stops the coil)
        case 'Grid_I': return 'Line current';
        case 'Grid_scale': return 'Breaker limiter';
        case 'Fuse': return 'Breaker heat';
        case 'Voices': return 'MIDI voices';
        case INTERRUPTER_FREQUENCY: return 'TR frequency';
        default: return name.replace(/_/g, ' ');
    }
}

// Units of Teslaterm's own gauges; the UD3's come from meterUnit
function virtualUnit(name: string) {
    switch (name) {
        case VOLUME: return '%';
        case REAL_ONTIME: return 'µs';
        case INTERRUPTER_FREQUENCY: return 'Hz';
        default: return '';
    }
}

function MeterGauge(props: {coil: CoilInfo, meter: MeterValue, showCoil: boolean}) {
    const {meter, coil} = props;
    const temp = meter.config.name.startsWith('Temp');
    const hot = temp && meter.config.max > 0 && meter.value >= 0.9 * meter.config.max;
    return <ArcGauge
        name={displayName(meter.config.name)}
        value={meter.value}
        min={meter.config.min}
        max={meter.config.max}
        unit={meter.config.meterId < 0 ? virtualUnit(meter.config.name) : meterUnit(meter)}
        decimals={meterDecimals(meter)}
        color={coilColor(coil.index)}
        arcColor={hot ? 'var(--tt-warn-strong)' : undefined}
        coilName={props.showCoil ? coilName(coil) : undefined}
    />;
}

export function GaugeSidebar(props: {
    model: ScreenModel, selected: CoilID | 'all', setSelected: (s: CoilID | 'all') => any,
    pinned: boolean, setPinned: (p: boolean) => any,
}) {
    const {model} = props;
    // Gauges per coil ("<coil>:<gauge>") switched from their default (shownByDefault): the picker is a checklist for
    // one coil and a matrix for All. The coil tabs and the All tab each have their own choice.
    const [hiddenAll, setHiddenAll] = useState(new Set<string>());
    const [hiddenCoil, setHiddenCoil] = useState(new Set<string>());
    const [choosing, setChoosing] = useState(false);
    const [collapsed, setCollapsed] = useState(new Set<string>());
    const meters = new Map(model.coils.map((coil) => [coil.id, metersOf(model, coil)]));
    const allNames: string[] = [];
    for (const list of meters.values()) {
        for (const meter of list) {
            if (!allNames.includes(gaugeKey(meter))) {
                allNames.push(gaugeKey(meter));
            }
        }
    }
    const selectedCoil = props.selected === 'all' ? undefined : model.coils.find((c) => c.id === props.selected);
    const hidden = selectedCoil ? hiddenCoil : hiddenAll;
    const setHidden = selectedCoil ? setHiddenCoil : setHiddenAll;
    const isShown = (coil: CoilID, name: string) => {
        const meter = (meters.get(coil) || []).find((m) => gaugeKey(m) === name);
        return (!meter || shownByDefault(meter)) !== hidden.has(`${coil}:${name}`);
    };
    const shown = allNames.filter((n) => model.coils.some((c) => isShown(c.id, n)));
    const coilsWith = (name: string) =>
        model.coils.filter((coil) => (meters.get(coil.id) || []).some((m) => gaugeKey(m) === name));
    // Show or hide one gauge on every coil at once
    const setRow = (name: string, show: boolean) => {
        const next = new Set(hidden);
        coilsWith(name).forEach((coil) => {
            const meter = (meters.get(coil.id) || []).find((m) => gaugeKey(m) === name);
            const key = `${coil.id}:${name}`;
            show === (!meter || shownByDefault(meter)) ? next.delete(key) : next.add(key);
        });
        setHidden(next);
    };
    const chip = (key: CoilID | 'all', label: string, color?: string) => <button
        type={'button'}
        key={String(key)}
        className={'tt-filter-chip' + (props.selected === key ? ' tt-filter-chip-on' : '')}
        aria-pressed={props.selected === key}
        onClick={() => props.setSelected(key)}
    >{color && <span className={'tt-dot'} style={{background: color}}/>}{label}</button>;
    const toggle = (set: Set<string>, setter: (s: Set<string>) => any, key: string) => {
        const next = new Set(set);
        if (next.has(key)) {
            next.delete(key);
        } else {
            next.add(key);
        }
        setter(next);
    };
    return <Sidebar
        side={'right'}
        title={'Gauges'}
        windowSize={{height: 760, width: 400}}
        pinned={props.pinned}
        setPinned={props.setPinned}
        railLabel={'Gauges · ' + (selectedCoil ? coilName(selectedCoil) : 'All')}
        railIcon={<span className={'tt-rail-icon'}><Icon name={'speedometer2'}/></span>}
    >
        <div className={'tt-filter-chips'}>
            {chip('all', 'All')}
            {model.coils.map((c) => chip(c.id, coilName(c), coilColor(c.index)))}
            <Hint hint={'Choose which gauges to show'}>
                <button
                    type={'button'}
                    className={'tt-small-btn' + (choosing ? ' active' : '')}
                    aria-label={'Gauge settings'}
                    onClick={() => setChoosing(!choosing)}
                ><Icon name={'gear'}/></button>
            </Hint>
        </div>
        {choosing && selectedCoil && <div className={'tt-gauge-picker'}>
            {(meters.get(selectedCoil.id) || []).map((meter) => <label key={gaugeKey(meter)} className={'tt-check-row'}>
                <input
                    type={'checkbox'}
                    className={'form-check-input'}
                    checked={isShown(selectedCoil.id, gaugeKey(meter))}
                    onChange={() => toggle(hidden, setHidden, `${selectedCoil.id}:${gaugeKey(meter)}`)}
                />{displayName(gaugeKey(meter))}
            </label>)}
        </div>}
        {choosing && !selectedCoil && <div className={'tt-gauge-picker'}>
            <table className={'tt-gauge-matrix'}>
                <thead>
                    <tr>
                        <th>Gauge</th>
                        <th className={'tt-gauge-matrix-all'}>All</th>
                        {model.coils.map((coil) => <th key={coil.id} title={coilName(coil)}>
                            <span className={'tt-dot'} style={{background: coilColor(coil.index)}}/>
                            {coilName(coil)}
                        </th>)}
                    </tr>
                </thead>
                <tbody>
                    {allNames.map((name) => {
                        const rowShown = coilsWith(name).filter((coil) => isShown(coil.id, name)).length;
                        const all = rowShown === coilsWith(name).length;
                        return <tr key={name}>
                        <td>{displayName(name)}</td>
                        <td className={'tt-gauge-matrix-all'}>
                            <input
                                type={'checkbox'}
                                className={'form-check-input'}
                                aria-label={`${displayName(name)}: show on all coils`}
                                title={all ? `Hide ${displayName(name)} on all coils` :
                                    `Show ${displayName(name)} on all coils`}
                                checked={all}
                                ref={(el) => {
                                    if (el) {
                                        el.indeterminate = rowShown > 0 && !all;
                                    }
                                }}
                                onChange={() => setRow(name, !all)}
                            />
                        </td>
                        {model.coils.map((coil) => {
                            const available = (meters.get(coil.id) || []).some((m) => gaugeKey(m) === name);
                            return <td key={coil.id}>
                                {available && <input
                                    type={'checkbox'}
                                    className={'form-check-input'}
                                    aria-label={`${displayName(name)} of ${coilName(coil)}`}
                                    checked={isShown(coil.id, name)}
                                    onChange={() => toggle(hidden, setHidden, `${coil.id}:${name}`)}
                                />}
                            </td>;
                        })}
                    </tr>;
                    })}
                </tbody>
            </table>
        </div>}
        {selectedCoil ? <div className={'tt-gauge-grid'}>
            {(meters.get(selectedCoil.id) || []).filter((m) => isShown(selectedCoil.id, gaugeKey(m))).map((meter) =>
                <MeterGauge key={gaugeKey(meter)} coil={selectedCoil} meter={meter} showCoil={false}/>)}
        </div> : <div className={'tt-gauge-groups'}>
            {shown.length === 0 && <div className={'tt-empty-note'}>No gauges picked. Use the gear to choose.</div>}
            {shown.map((name) => {
                const open = !collapsed.has(name);
                const entries = model.coils
                    .filter((coil) => isShown(coil.id, name))
                    .map((coil) => ({coil, meter: (meters.get(coil.id) || []).find((m) => gaugeKey(m) === name)}))
                    .filter((e) => e.meter);
                return <div className={'tt-gauge-group'} key={name}>
                    <button
                        type={'button'}
                        className={'tt-gauge-group-head'}
                        aria-expanded={open}
                        onClick={() => toggle(collapsed, setCollapsed, name)}
                    >
                        <Icon name={open ? 'chevron-down' : 'chevron-right'}/>
                        <span className={'tt-grow'}>{displayName(name)}</span>
                        {!open && entries.map(({coil, meter}) => <span
                            key={coil.id}
                            className={'tt-mono tt-small'}
                            style={{color: coilColor(coil.index)}}
                            title={coilName(coil)}
                        >{meter.value.toFixed(0)}</span>)}
                    </button>
                    {open && <div className={'tt-gauge-grid'}>
                        {entries.map(({coil, meter}) => <MeterGauge
                            key={coil.id} coil={coil} meter={meter} showCoil={model.coils.length > 1}
                        />)}
                    </div>}
                </div>;
            })}
        </div>}
    </Sidebar>;
}
