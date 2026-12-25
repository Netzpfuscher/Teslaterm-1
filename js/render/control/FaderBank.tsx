import React, {useEffect, useRef, useState} from "react";
import {DEFAULT_VOLUME} from "../../common/MixerTypes";
import {Hint, Icon, useStoredState} from "../TTWidgets";
import {actions} from "./Actions";
import {
    busVoltage, CoilInfo, coilColor, coilName, findMeter, isArmed, isConnected, isHot, temperature,
} from "./CoilModel";
import {FaderKnob, HoldButton, StatusPill, VFader} from "./Controls";
import {CoilLevelMeter, LedMeter} from "./LevelMeter";
import {coilDuty, formatDuty, ScreenModel, useOptimistic} from "./ScreenModel";
import {useTwinDuty} from "../preview/TwinHost";

const SINGLE_ARM_MS = 600;

function SquareToggle(props: {
    label: string, hint: string, active: boolean, onClick: () => any, children: React.ReactNode, variant?: string,
    disabled?: boolean, big?: boolean,
}) {
    return <Hint hint={props.hint}>
        <button
            type={'button'}
            className={'tt-square' + (props.big ? ' tt-square-big' : '') +
                (props.active ? ' tt-square-on tt-square-' + (props.variant || 'accent') : '')}
            aria-label={props.label}
            aria-pressed={props.active}
            disabled={props.disabled}
            onClick={props.onClick}
        >{props.children}</button>
    </Hint>;
}

function telemetryLine(coil: CoilInfo) {
    const bus = busVoltage(coil);
    const temp = temperature(coil);
    return <div className={'tt-strip-telemetry'}>
        <Hint hint={'Bus voltage'}><span>{bus ? `${bus.value.toFixed(0)} V` : '– V'}</span></Hint>
        {' · '}
        <Hint hint={'Temperature'}>
            <span className={isHot(coil) ? 'tt-text-warn' : ''}>{temp ? `${temp.value.toFixed(0)} °C` : '– °C'}</span>
        </Hint>
    </div>;
}

function ArmButton(props: {model: ScreenModel, coil: CoilInfo}) {
    const {coil, model} = props;
    const ui = model.ui(coil.id);
    if (isArmed(coil)) {
        // Only shows the state: a click here disarmed too easily by accident. "Disarm all" and the E-stop disarm.
        return <Hint hint={'Armed (bus charged). Use "Disarm all" in the top bar or the E-stop to disarm.'}>
            <span className={'tt-square tt-square-on tt-square-live tt-square-indicator'} role={'img'} aria-label={'Armed'}>
                <Icon name={'lightning-charge-fill'}/>
            </span>
        </Hint>;
    }
    const problem = (() => {
        if (model.preview.sync.simulated.includes(coil.id)) {
            return 'Simulated coils can\'t be armed. Switch to the real coil first.';
        } else if (!isConnected(coil)) {
            return 'Not connected';
        } else if (!coil.ud.busControllable) {
            return 'This UD3 has no bus control, so it cannot be armed from here';
        } else if (coil.ud.killBitSet) {
            return 'Reset the kill bit first';
        } else if (ui.keptOff) {
            return 'Kept off: switch off "Keep off" first';
        }
        return undefined;
    })();
    return <HoldButton
        holdMs={SINGLE_ARM_MS}
        className={'tt-square tt-square-arm'}
        fill={'up'}
        label={'Hold to arm'}
        hint={problem || 'Hold to arm: charges the bus so the coil can fire'}
        disabled={!!problem}
        onTooShort={() => model.flash('Hold the button to arm')}
        onComplete={() => {
            actions.arm(coil.id);
            model.log('info', 'Armed', coil.id);
        }}
    ><Icon name={'lightning-charge'}/></HoldButton>;
}

/** Date of cached settings as "28.11." */
function cacheDate(iso: string | undefined) {
    if (!iso) {
        return '';
    }
    const date = new Date(iso);
    return `${date.getDate()}.${date.getMonth() + 1}.`;
}

/** Offline coil: simulate it from the settings cached at its last connect */
function SimulateToggle(props: {model: ScreenModel, coil: CoilInfo, big?: boolean}) {
    const {coil, model} = props;
    const on = model.preview.sync.simulated.includes(coil.id);
    const cached = model.preview.sync.cached[coil.id];
    const hint = on ? 'Simulated: plays on the PC with the settings cached at the last connect. Click to stop ' +
        'simulating.' : !model.preview.available ?
        'Simulate: not available, the preview engine is not built yet ("npm run build-preview")' : cached ?
        `Simulate this coil on the PC from the settings cached at its last connect (${cacheDate(cached)})` :
        'Simulate: no settings cached for this coil yet (they are saved at every connect)';
    return <SquareToggle
        label={'Simulate from cached settings'}
        hint={hint}
        active={on}
        variant={'sim'}
        disabled={!on && (!cached || !model.preview.available)}
        onClick={() => actions.setSimulated(coil.id, !on)}
        big={props.big}
    ><Icon name={'headphones'}/></SquareToggle>;
}

/** Headphones: play this coil on the PC instead of firing it (or simulate it while it is offline) */
export function PreviewToggle(props: {model: ScreenModel, coil: CoilInfo, big?: boolean}) {
    const {coil, model} = props;
    if (model.preview.sync.simulated.includes(coil.id) || !isConnected(coil)) {
        return <SimulateToggle model={model} coil={coil} big={props.big}/>;
    }
    const on = model.inPreview(coil.id);
    const hint = (() => {
        if (on) {
            return 'Preview on: this coil plays on the PC (simulated with its own settings) and does not fire. ' +
                'Click to fire on the coil again.';
        } else if (!model.preview.available) {
            return 'Preview on the PC: not available, the preview engine is not built yet ("npm run build-preview")';
        } else if (!isConnected(coil)) {
            return 'Preview on the PC: needs a connection to the coil (it copies its settings)';
        }
        return 'Preview: play this coil on the PC instead of firing it. Uses the coil\'s own settings and the VMS ' +
            'map last sent from this PC. SID songs play through the simulated signal generator (no VMS).';
    })();
    return <SquareToggle
        label={'Preview on the PC'}
        hint={hint}
        active={on}
        variant={'preview'}
        disabled={!on && (!model.preview.available || !isConnected(coil))}
        onClick={() => actions.setCoilPreview(coil.id, !on)}
        big={props.big}
    ><Icon name={'headphones'}/></SquareToggle>;
}

/**
 * "n in preview" with a one-click way back to firing; shown in the top bar (compact: the action is in the hint) and
 * the master strip
 */
export function PreviewBadge(props: {
    model: ScreenModel, className?: string, compact?: boolean,
    // Keep its space while no coil is in preview (the strip keeps its size)
    reserveSpace?: boolean,
}) {
    const count = props.model.preview.sync.coils.length;
    if (count === 0) {
        return props.reserveSpace ?
            <span className={'tt-preview-badge tt-invisible ' + (props.className || '')} aria-hidden={true}>
                <Icon name={'headphones'}/>0<span className={'tt-preview-badge-text'}>in preview</span>
                {!props.compact && <span className={'tt-preview-badge-action'}>All back to coils</span>}
            </span> :
            null;
    }
    return <Hint
        placement={props.compact ? 'bottom' : undefined}
        hint={`${count === 1 ? 'This coil plays' : 'These coils play'} on the PC and ${count === 1 ? 'does' : 'do'} ` +
            'not fire. Click: all back to coils (firing again).'}
    >
        <button type={'button'} className={'tt-preview-badge ' + (props.className || '')}
            onClick={actions.allBackToCoils}>
            <Icon name={'headphones'}/>{count}<span className={'tt-preview-badge-text'}>in preview</span>
            {!props.compact && <span className={'tt-preview-badge-action'}>All back to coils</span>}
        </button>
    </Hint>;
}

function CoilStrip(props: {model: ScreenModel, coil: CoilInfo, knobs: boolean}) {
    const {coil, model, knobs} = props;
    // Knobs instead of faders while the bank has no room for faders; the values and their logic are the same
    const Control = knobs ? FaderKnob : VFader;
    const ui = model.ui(coil.id);
    const status = model.status(coil);
    const firing = model.firing(coil);
    const color = coilColor(coil.index);
    const volumeSetting = model.mixer.coils[coil.id] || DEFAULT_VOLUME;
    const [volume, setVolume] = useOptimistic(volumeSetting.volumePercent);
    const masterVolume = model.mixer.master.muted ? 0 : model.mixer.master.volumePercent;
    const audible = !volumeSetting.muted;
    const realVolume = audible ? volume * masterVolume / 100 : 0;
    const sliders = coil.sliders;
    const maxOntime = sliders?.maxOntime || 0;
    const [ontime, setOntime] = useOptimistic(sliders?.ontimeAbs || 0);
    const realOntime = Math.min(ontime, model.masterOntime);
    const dutyInfo = coilDuty(model, coil);
    const [duty, setDuty] = useOptimistic(dutyInfo.value);
    // The duty the UD3 measures (telemetry gauge "Dutycycle", in %), on the duty fader's scale
    const measuredDuty = findMeter(coil, 'Dutycycle', 'Duty');
    const dutyScale = dutyInfo.known ? dutyInfo.max : measuredDuty?.config.max || 100;
    const simulated = model.preview.sync.simulated.includes(coil.id);
    // A coil that plays on the PC doesn't fire: the duty cycle of its preview's pulses instead
    const twinDuty = useTwinDuty(coil.id);
    const playsOnPC = model.inPreview(coil.id) || simulated;
    const shownDuty = playsOnPC ? twinDuty ?? 0 : measuredDuty?.value ?? 0;
    // A simulated coil can be adjusted while offline (it plays on the PC)
    const disabled = !isConnected(coil) && !simulated;
    const previewOn = model.inPreview(coil.id) && !simulated;
    const muteButtons = <>
        <SquareToggle
            label={'Mute coil'}
            hint={'Mute: this coil stays silent'}
            active={ui.muted}
            variant={'warn'}
            onClick={() => model.setUI(coil.id, {muted: !ui.muted})}
        >M</SquareToggle>
        <SquareToggle
            label={'Solo coil'}
            hint={'Solo: only soloed coils play'}
            active={ui.solo}
            variant={'accent'}
            onClick={() => model.setUI(coil.id, {solo: !ui.solo})}
        >S</SquareToggle>
        <PreviewToggle model={model} coil={coil}/>
    </>;
    const armButtons = <>
        <ArmButton model={model} coil={coil}/>
        <SquareToggle
            label={'Keep off'}
            hint={ui.keptOff ?
                'Kept off: excluded from arming, also from "Hold to arm all". Click to allow arming again.' :
                'Keep off: exclude this coil from arming, also from "Hold to arm all"'}
            active={ui.keptOff}
            variant={'neutral'}
            onClick={() => model.setUI(coil.id, {keptOff: !ui.keptOff})}
        ><Icon name={ui.keptOff ? 'lock-fill' : 'unlock'}/></SquareToggle>
    </>;
    // The frame goes around the whole strip (incl. its coloured top) to mark preview and simulated coils
    return <div className={'tt-strip-frame' + (previewOn ? ' tt-strip-frame-preview' : '') +
        (simulated ? ' tt-strip-frame-sim' : '')}>
    <div
        className={'tt-strip' + (disabled ? ' tt-strip-offline' : '')}
        style={{borderTopColor: color}}
    >
        {previewOn && <Hint hint={'This coil plays on the PC and does not fire. Click to fire on the coil again.'}>
            <button
                type={'button'}
                className={'tt-strip-banner'}
                onClick={() => actions.setCoilPreview(coil.id, false)}
            ><Icon name={'headphones'}/> Preview · not firing</button>
        </Hint>}
        {simulated && (isConnected(coil) ?
            <Hint hint={'The real coil is connected again. It stays simulated until you switch to it; it comes up ' +
                'disarmed.'}>
                <button
                    type={'button'}
                    className={'tt-strip-banner tt-strip-banner-sim'}
                    onClick={() => actions.setSimulated(coil.id, false)}
                ><Icon name={'plug'}/> Simulated · use the real coil</button>
            </Hint> :
            <Hint hint={'Simulated from the settings cached at the last connect. It plays on the PC and can\'t be armed.'}>
                <span className={'tt-strip-banner tt-strip-banner-sim'}>
                    Simulated · cached {cacheDate(model.preview.sync.cached[coil.id])}
                </span>
            </Hint>)}
        {!previewOn && !simulated && !knobs &&
            // Same space as the banner, so the strip doesn't change size when preview is switched on (with knobs the
            // strip is as small as it can be instead, and grows by the banner)
            <span className={'tt-strip-banner tt-invisible'} aria-hidden={true}>
                <Icon name={'headphones'}/> Preview · not firing
            </span>}
        <Hint hint={'Open the tab of this coil'}>
            <button type={'button'} className={'tt-strip-name'} onClick={() => model.openTab(coil.id)}>
                {coilName(coil)} <Icon name={'chevron-right'}/>
            </button>
        </Hint>
        <StatusPill status={status}/>
        {telemetryLine(coil)}
        {!knobs && <div className={'tt-strip-buttons'}>{muteButtons}</div>}
        <div className={'tt-strip-faders'}>
            <Control
                allowReset={model.allowReset}
                label={'Volume'}
                value={volume}
                min={0}
                max={100}
                defaultValue={100}
                color={color}
                format={(v) => `${v.toFixed(0)} %`}
                meterElement={<CoilLevelMeter coil={coil.id}/>}
                real={`real ${realVolume.toFixed(0)} %`}
                realLimited={masterVolume < 100 || !audible}
                hint={'Volume of this coil. Double-click resets to 100 %. The LEDs show the primary current over the ' +
                    'last third of a second; while the coil plays on the PC, the audio level of the preview.'}
                onChange={(v) => {
                    setVolume(v);
                    actions.setVolume({coil: coil.id}, {volumePercent: v});
                }}
            />
            {model.mode !== 'tr' ? <Control
                allowReset={model.allowReset}
                label={'Duty'}
                value={duty}
                min={0}
                max={dutyInfo.max}
                step={dutyInfo.known ? 0.1 : 1}
                defaultValue={0}
                color={color}
                disabled={disabled}
                format={(v) => formatDuty(v, dutyInfo.known)}
                meterElement={<LedMeter level={dutyScale > 0 ? shownDuty / dutyScale : 0}
                    label={playsOnPC ? 'Duty cycle of the preview' : 'Measured duty cycle'}/>}
                real={`real ${formatDuty(dutyInfo.real, dutyInfo.known)}`}
                realLimited={model.masterDuty < 1}
                hint={(dutyInfo.known ?
                    `Duty cycle of this coil in Music mode, up to its limit of ${dutyInfo.max} % (max_tr_duty). ` :
                    'Duty cycle of this coil in Music mode, in % of its limit (max_tr_duty, not read yet). ') +
                    'The master duty scales it. Double-click resets to 0. The LEDs show the duty cycle the UD3 ' +
                    'measures (Dutycycle gauge), on the same scale as the fader; while the coil plays on the PC, ' +
                    'the duty cycle of the preview\'s pulses.'}
                onChange={(v) => {
                    setDuty(v);
                    actions.setCoilDuty(coil.id, dutyInfo.max > 0 ? v / dutyInfo.max : 0);
                }}
            /> : <Control
                allowReset={model.allowReset}
                label={'Ontime'}
                value={ontime}
                min={0}
                max={maxOntime}
                defaultValue={0}
                color={color}
                disabled={disabled || maxOntime === 0}
                format={(v) => `${v.toFixed(0)} µs`}
                meter={firing && maxOntime > 0 ? realOntime / maxOntime : 0}
                real={`real ${realOntime.toFixed(0)} µs`}
                realLimited={model.masterOntime < ontime}
                hint={`Ontime of this coil, up to its limit of ${maxOntime} µs. The master ontime limits it further. ` +
                    'Double-click resets to 0.'}
                onChange={(v) => {
                    setOntime(v);
                    actions.setCoilOntime(coil.id, v);
                }}
            />}
        </div>
        <div className={'tt-strip-buttons'}>{knobs && muteButtons}{armButtons}</div>
    </div>
    </div>;
}

function MasterStrip(props: {model: ScreenModel, knobs: boolean}) {
    const {model, knobs} = props;
    const Control = knobs ? FaderKnob : VFader;
    const usable = model.coils.filter((c) => !model.ui(c.id).keptOff);
    const ready = usable.filter((c) => model.status(c).ready).length;
    const armed = model.coils.filter(isArmed).length;
    const live = model.coils.filter((c) => isArmed(c) && model.firing(c)).length;
    const allReady = usable.length > 0 && ready === usable.length;
    const [volume, setVolume] = useOptimistic(model.mixer.master.volumePercent);
    const anySolo = model.coils.some((c) => model.ui(c.id).solo);
    return <div className={'tt-strip tt-strip-master'}>
        <div className={'tt-strip-master-title'}>Master</div>
        <Hint hint={'Kept-off coils are not counted'}>
            <span
                className={'tt-status-pill'}
                style={allReady ? {background: 'var(--tt-ok)'} : {background: 'var(--tt-raised-2)', color: 'var(--tt-text)'}}
            >
                {allReady ? 'All ready' : `${ready} of ${usable.length} ready`}
            </span>
        </Hint>
        <div className={'tt-strip-telemetry'}>{armed} armed · {live} live</div>
        <PreviewBadge model={model} className={'tt-preview-badge-small'} reserveSpace={!knobs}/>
        <div className={'tt-strip-buttons'}>
            <Hint hint={'Mute all coils at once (the master volume stays where it is)'}>
                <button
                    type={'button'}
                    className={'tt-chip-btn' + (model.mixer.master.muted ? ' tt-chip-btn-on' : '')}
                    aria-pressed={model.mixer.master.muted}
                    onClick={() => actions.setVolume({}, {muted: !model.mixer.master.muted})}
                >Mute all</button>
            </Hint>
            <Hint hint={'Switch off solo on all coils'}>
                <button
                    type={'button'}
                    className={'tt-chip-btn'}
                    disabled={!anySolo}
                    onClick={() => model.coils.forEach((c) => model.setUI(c.id, {solo: false}))}
                >Clear solo</button>
            </Hint>
        </div>
        <div className={'tt-strip-faders'}>
            <Control
                allowReset={model.allowReset}
                label={'Volume'}
                value={volume}
                min={0}
                max={100}
                defaultValue={100}
                format={(v) => `${v.toFixed(0)} %`}
                real={model.mixer.master.muted ? 'muted' : 'all coils'}
                realLimited={model.mixer.master.muted}
                hint={'Master volume: scales the volume of every coil. Double-click resets to 100 %.'}
                onChange={(v) => {
                    setVolume(v);
                    actions.setVolume({}, {volumePercent: v});
                }}
            />
            {model.mode !== 'tr' ? <Control
                allowReset={model.allowReset}
                label={'Duty'}
                value={model.masterDuty * 100}
                min={0}
                max={100}
                defaultValue={0}
                format={(v) => `${v.toFixed(0)} %`}
                real={'scales all coils'}
                hint={'Master duty: scales the duty cycle of every coil (100 % = each coil\'s own fader). ' +
                    'Double-click resets to 0.'}
                onChange={(v) => model.setMasterDuty(v / 100)}
            /> : <Control
                allowReset={model.allowReset}
                label={'Ontime limit'}
                value={model.masterOntime}
                min={0}
                max={model.maxOntime}
                defaultValue={0}
                disabled={model.maxOntime === 0}
                format={(v) => `${v.toFixed(0)} µs`}
                real={'all coils'}
                hint={'Master ontime: no coil fires longer than this, whatever its own fader says. ' +
                    'Double-click resets to 0.'}
                onChange={model.setMasterOntime}
            />}
        </div>
    </div>;
}

/*
 * One strip per coil plus the master strip; always visible at the bottom of the main screen (Advanced view).
 *
 * The faders become knobs when they would leave the tabs above them too little room (small window), or when the handle
 * above the bank is dragged all the way down. With knobs the bank is about 140 px high, with the smallest automatic
 * faders about 260 px.
 */
// Stored layout choice: 0 = automatic (fader height from the window height), above 0 = this fader height in pixels,
// KNOBS = always knobs
const KNOBS = -1;
const FADER_HEIGHT_MIN = 50;
const FADER_HEIGHT_MAX = 400;
// Dragging the handle further down than this (as a fader height) switches to knobs. Between this and FADER_HEIGHT_MIN
// nothing changes, so the layout doesn't flip while the mouse rests near the border.
const KNOBS_BELOW_HEIGHT = 30;
// Knobs when the faders would leave less than this height to the tabs above the bank: with the automatic fader height,
// and with a height the user chose (then only when the tabs would hardly be usable)
const ROOM_FOR_TABS_AUTO = 300;
const ROOM_FOR_TABS_CHOSEN = 170;
// Back to faders only when there is this much more room than that, so it doesn't flip back and forth at the limit
const ROOM_HYSTERESIS = 40;
// Below this window height the bank is laid out tighter (styles/control.css, "Short windows")
const SHORT_WINDOW = 800;
// Height of a fader strip without its faders, in a short window and in a taller one
const STRIP_REST_SHORT = 207;
const STRIP_REST = 293;

/** Fader height the style sheet picks while none is chosen (control.css, .tt-vfader-track) */
function automaticFaderHeight(windowHeight: number) {
    return windowHeight <= SHORT_WINDOW ? 56 : Math.min(124, Math.max(70, windowHeight * 0.14));
}

/** Height the bank has with faders of this height (0: automatic) */
function bankHeightWithFaders(faderHeight: number, windowHeight: number) {
    return (windowHeight <= SHORT_WINDOW ? STRIP_REST_SHORT : STRIP_REST) +
        (faderHeight > 0 ? faderHeight : automaticFaderHeight(windowHeight));
}

/**
 * Drag up / down to make the faders taller / shorter, all the way down for knobs; double-click: automatic again
 */
function FaderHeightHandle(props: {height: number, knobs: boolean, setHeight: (h: number) => any}) {
    const drag = useRef<{y: number, height: number}>(undefined);
    const clamp = (h: number) => Math.round(Math.min(FADER_HEIGHT_MAX, Math.max(FADER_HEIGHT_MIN, h)));
    const title = props.height === KNOBS ?
        'Drag up to get the faders back. Double-click: automatic (faders when there is room for them).' :
        props.knobs ?
            'Knobs are shown because the window is too small for faders. Drag up to choose a fader height. ' +
            'Double-click: automatic.' :
            'Drag to change the height of the faders; all the way down turns them into knobs, which need less room. ' +
            'Double-click: automatic.';
    return <div
        className={'tt-fader-height-handle'}
        role={'separator'}
        aria-orientation={'horizontal'}
        aria-label={'Fader height'}
        title={title}
        onPointerDown={(ev) => {
            if (ev.button !== 0) {
                return;
            }
            ev.preventDefault();
            ev.currentTarget.setPointerCapture(ev.pointerId);
            // Automatic height: start from the current one. Knobs: from just below the smallest faders.
            const track = document.querySelector('.tt-fader-bank .tt-vfader-track');
            const current = props.knobs ? KNOBS_BELOW_HEIGHT :
                props.height || track?.getBoundingClientRect().height || 100;
            drag.current = {height: current, y: ev.clientY};
        }}
        onPointerMove={(ev) => {
            if (drag.current && !(ev.buttons & 1)) {
                drag.current = undefined;
            } else if (drag.current) {
                const target = drag.current.height + drag.current.y - ev.clientY;
                if (target < KNOBS_BELOW_HEIGHT) {
                    if (ev.clientY !== drag.current.y) {
                        props.setHeight(KNOBS);
                    }
                } else if (target >= FADER_HEIGHT_MIN) {
                    props.setHeight(clamp(target));
                } else if (props.height !== KNOBS && !props.knobs) {
                    props.setHeight(FADER_HEIGHT_MIN);
                }
            }
        }}
        onPointerUp={() => drag.current = undefined}
        onPointerCancel={() => drag.current = undefined}
        onLostPointerCapture={() => drag.current = undefined}
        onDoubleClick={() => props.setHeight(0)}
    />;
}

/**
 * Height of the element the bank shares with the tabs above it (the centre column) and of the window, as they change.
 * Both from the same moment: the layout is decided from the two together.
 */
function useAvailableHeight() {
    const ref = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState<{centre: number, window: number}>();
    useEffect(() => {
        const parent = ref.current?.parentElement;
        if (!parent) {
            return undefined;
        }
        const observer = new ResizeObserver(() => setHeight((old) => {
            const next = {centre: Math.round(parent.clientHeight), window: window.innerHeight};
            return old && old.centre === next.centre && old.window === next.window ? old : next;
        }));
        observer.observe(parent);
        return () => observer.disconnect();
    }, []);
    return {height, ref};
}

export function FaderBank(props: {model: ScreenModel}) {
    const [height, setHeight] = useStoredState('tt.faders.height', 0);
    const available = useAvailableHeight();
    const wasKnobs = useRef(false);
    const knobs = (() => {
        if (height === KNOBS) {
            return true;
        } else if (available.height === undefined) {
            return false;
        }
        const roomForTabs = available.height.centre - bankHeightWithFaders(height, available.height.window);
        const needed = (height > 0 ? ROOM_FOR_TABS_CHOSEN : ROOM_FOR_TABS_AUTO) +
            (wasKnobs.current ? ROOM_HYSTERESIS : 0);
        return roomForTabs < needed;
    })();
    wasKnobs.current = knobs;
    const style = height > 0 && !knobs ? {'--tt-fader-h': `${height}px`} as React.CSSProperties : undefined;
    return <div className={'tt-fader-bank-wrap' + (knobs ? ' tt-bank-knobs' : '')} style={style} ref={available.ref}>
        <FaderHeightHandle height={height} knobs={knobs} setHeight={setHeight}/>
        <div className={'tt-fader-bank'}>
        <div className={'tt-fader-bank-coils'}>
            {props.model.coils.map((coil) => <CoilStrip key={coil.id} model={props.model} coil={coil} knobs={knobs}/>)}
        </div>
        <MasterStrip model={props.model} knobs={knobs}/>
        </div>
    </div>;
}
