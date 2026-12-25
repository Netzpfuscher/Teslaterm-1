import React from "react";
import {CoilID} from "../../../common/constants";
import {Hint, Icon, useStoredState} from "../../TTWidgets";
import {actions} from "../Actions";
import {CoilInfo, coilColor, coilName, isConnected, isHot} from "../CoilModel";
import {HFader, isKeyboardClick} from "../Controls";
import {ScreenModel, useOptimistic} from "../ScreenModel";
import {shortcutText} from "../Shortcuts";

export interface TRPanelProps {
    model: ScreenModel;
    targets: Set<CoilID>;
    setTargets: (targets: Set<CoilID>) => any;
    trRunning: boolean;
}

function pauseReason(model: ScreenModel, coil: CoilInfo) {
    if (!isConnected(coil)) {
        return 'No link, joins again when it is back';
    } else if (coil.ud.killBitSet) {
        return 'Kill bit set, paused until it is reset';
    } else if (model.ui(coil.id).keptOff) {
        return 'Kept off';
    } else if (isHot(coil)) {
        return 'Hot, paused, resumes when cool';
    } else if (!coil.ud.busActive) {
        return 'Not armed';
    }
    return undefined;
}

const DEFAULT_BURST_MS = 500;
// The burst length used when burst mode is switched on (remembered while it is off)
const BURST_LENGTH_KEY = 'tt.tr.burstLength';

function storedBurstLength(): number {
    try {
        const stored = Number(JSON.parse(localStorage.getItem(BURST_LENGTH_KEY) ?? 'null'));
        return Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_BURST_MS;
    } catch {
        return DEFAULT_BURST_MS;
    }
}

/**
 * Burst mode on / off on all coils (the tick box and the X-Touch's Cycle key): the UD3 has no burst switch, a burst
 * length of 0 is off. Returns the burst length and, if it had to be set, the pause.
 */
export function setBurstMode(on: boolean, burstOff: number, length = storedBurstLength()) {
    const burstLength = on ? Math.max(1, length) : 0;
    actions.setBurstOntime(burstLength);
    if (on && burstOff <= 0) {
        actions.setBurstOfftime(DEFAULT_BURST_MS);
        return {burstLength, burstOff: DEFAULT_BURST_MS};
    }
    return {burstLength, burstOff};
}

/** Starts TR on the target coils (the master ontime limit starts at 0, like after connecting) */
export function startTR(model: ScreenModel, targets: Set<CoilID>) {
    const coils = model.coils.filter((c) => targets.has(c.id));
    model.setMasterOntime(0);
    model.coils.forEach((c) => actions.setTR(c.id, targets.has(c.id)));
    model.log('info', `TR started on ${coils.length === 1 ? coilName(coils[0]) : coils.length + ' coils'}`);
}

/** The coils the standard view's Start TR button starts: all that aren't kept off */
export function standardTRCoils(model: ScreenModel) {
    return model.coils.filter((c) => !model.ui(c.id).keptOff);
}

/** Start TR of the standard view (its button, and Space / the media Play/Pause key there) */
export function startStandardTR(model: ScreenModel) {
    model.setMasterOntime(0);
    if (model.single) {
        model.coils.forEach((c) => actions.setCoilOntime(c.id, 0));
    }
    model.coils.forEach((c) => actions.setTR(c.id, !model.ui(c.id).keptOff));
    model.log('info', 'TR started');
}

export function stopTR(model: ScreenModel) {
    model.coils.forEach((c) => actions.setTR(c.id, false));
}

/** Playback tab in TR (transient) mode */
export function TRPanel(props: TRPanelProps) {
    const {model} = props;
    // Interrupter values are the same on all coils; show the first coil's
    const sliders = model.coils.find((c) => c.sliders)?.sliders;
    const [bps, setBps] = useOptimistic(sliders?.bps ?? 20);
    const [masterVolume, setMasterVolume] = useOptimistic(model.mixer.master.volumePercent);
    const targets = model.coils.filter((c) => props.targets.has(c.id));
    const start = () => startTR(model, props.targets);
    const stop = () => stopTR(model);
    return <div className={'tt-tr'}>
        <div className={'tt-tr-col tt-tr-targets'}>
            <div className={'tt-section-label'}>TR goes to</div>
            {model.coils.map((coil) => {
                const selected = props.targets.has(coil.id);
                const reason = pauseReason(model, coil);
                return <button
                    type={'button'}
                    key={coil.id}
                    className={'tt-target' + (selected ? ' tt-target-on' : '')}
                    aria-pressed={selected}
                    onClick={() => {
                        const next = new Set(props.targets);
                        if (selected) {
                            next.delete(coil.id);
                        } else {
                            next.add(coil.id);
                        }
                        props.setTargets(next);
                    }}
                >
                    <span
                        className={'tt-check' + (selected ? ' tt-check-on' : '')}
                        style={{borderColor: coilColor(coil.index), background: selected ? coilColor(coil.index) : ''}}
                    >{selected && <Icon name={'check-lg'}/>}</span>
                    <span>
                        <span className={'tt-target-name'}>{coilName(coil)}</span>
                        <span className={'tt-target-sub' + (reason ? ' tt-text-warn' : '')}>{reason || 'Ready'}</span>
                    </span>
                </button>;
            })}
        </div>
        <div className={'tt-tr-col'}>
            <span className={'tt-section-label'}>Interrupter</span>
            <HFader
                allowReset={model.allowReset}
                label={'Frequency'}
                unit={'Hz'}
                value={bps}
                min={20}
                max={sliders?.maxBPS || 1000}
                defaultValue={20}
                format={(v) => v.toFixed(0)}
                hint={'How often the coil fires per second. Double-click resets to 20 Hz.'}
                onChange={(v) => {
                    setBps(v);
                    actions.setBPS(v);
                }}
            />
            <BurstControls model={model}/>
        </div>
        <div className={'tt-tr-col'}>
            <div className={'tt-section-label'}>Master · same faders as in the bank below</div>
            <HFader
                allowReset={model.allowReset}
                label={'Master ontime limit'}
                unit={'µs'}
                value={model.masterOntime}
                min={0}
                max={model.maxOntime}
                defaultValue={0}
                disabled={model.maxOntime === 0}
                format={(v) => v.toFixed(0)}
                marks={targets.map((c) => ({
                    color: coilColor(c.index),
                    title: `${coilName(c)}: limit ${c.sliders?.maxOntime ?? 0} µs`,
                    value: c.sliders?.maxOntime ?? 0,
                }))}
                hint={'No coil fires longer than this. The marks show the limit of each selected coil. ' +
                    'Double-click resets to 0.'}
                onChange={model.setMasterOntime}
            />
            <HFader
                allowReset={model.allowReset}
                label={'Master volume'}
                unit={'%'}
                value={masterVolume}
                min={0}
                max={100}
                defaultValue={100}
                format={(v) => v.toFixed(0)}
                hint={'Scales the volume (current) of every coil. Double-click resets to 100 %.'}
                onChange={(v) => {
                    setMasterVolume(v);
                    actions.setVolume({}, {volumePercent: v});
                }}
            />
            <div>
                <div className={'tt-section-label'}>Real ontime per coil</div>
                {targets.length === 0 && <div className={'tt-empty-note'}>No coil selected.</div>}
                {targets.map((coil) => {
                    const max = coil.sliders?.maxOntime || 0;
                    const own = coil.sliders?.ontimeAbs || 0;
                    const real = Math.min(own, model.masterOntime);
                    const limitedByMaster = model.masterOntime < own;
                    return <div className={'tt-realot'} key={coil.id}>
                        <span className={'tt-realot-name'}>{coilName(coil)}</span>
                        <Hint hint={`Limit of this coil: ${max} µs`} className={'tt-realot-bar-wrap'}>
                            <div className={'tt-realot-bar'}>
                                <div style={{background: coilColor(coil.index), width: `${max > 0 ? real / max * 100 : 0}%`}}/>
                            </div>
                        </Hint>
                        <span className={'tt-realot-value'}>
                            {real.toFixed(0)} µs{' '}
                            <span className={limitedByMaster ? 'tt-text-accent' : 'tt-text-muted'}>
                                {limitedByMaster ? 'master limit' : 'coil fader'}
                            </span>
                        </span>
                    </div>;
                })}
            </div>
            <div className={'tt-tr-start'}>
                {props.trRunning ?
                    <Hint hint={`Stop TR on all coils (${shortcutText('playPause')})`} className={'tt-grow'}>
                        <button type={'button'} className={'btn btn-secondary tt-big-btn w-100'} onClick={stop}>
                            <Icon name={'stop-fill'}/> Stop TR <span className={'tt-kbd'}>Space</span>
                        </button>
                    </Hint> :
                    <Hint hint={'Start TR on the selected coils. The master ontime is set to 0 µs first; then bring ' +
                        `it up. (${shortcutText('playPause')})`} className={'tt-grow'}>
                        <button
                            type={'button'}
                            className={'btn btn-outline-primary tt-big-btn w-100'}
                            disabled={targets.length === 0}
                            onClick={(ev) => !isKeyboardClick(ev) && start()}
                        ><Icon name={'play-fill'}/> Start TR</button>
                    </Hint>}
            </div>
            <div className={'tt-note'}>Start TR sets the master ontime to 0 µs, then bring it up.</div>
        </div>
    </div>;
}

/**
 * Burst mode: the coil fires in bursts with pauses in between. The UD3 has no separate burst switch: a burst length of
 * 0 means off; the length to use when it is switched on again is remembered here. Used in the TR tab and the simple
 * view.
 */
export function BurstControls(props: {model: ScreenModel}) {
    const {model} = props;
    const sliders = model.coils.find((c) => c.sliders)?.sliders;
    const [burstOn, setBurstOn] = useOptimistic(sliders?.burstOntime ?? 0);
    const [burstOff, setBurstOff] = useOptimistic(sliders?.burstOfftime ?? DEFAULT_BURST_MS);
    const [burstLength, setBurstLength] = useStoredState(BURST_LENGTH_KEY, DEFAULT_BURST_MS);
    const burst = burstOn > 0;
    const setBurst = (on: boolean) => {
        const result = setBurstMode(on, burstOff, burstLength);
        setBurstOn(result.burstLength);
        setBurstOff(result.burstOff);
    };
    return <>
        <Hint hint={'Burst mode: the coil fires in bursts (Burst length) with pauses in between, instead ' +
            'of continuously'}>
            <label className={'tt-check-label'}>
                <input
                    type={'checkbox'}
                    className={'form-check-input'}
                    checked={burst}
                    onChange={(ev) => setBurst(ev.target.checked)}
                />
                Burst mode
            </label>
        </Hint>
        <HFader
            allowReset={model.allowReset}
            label={'Burst length'}
            unit={'ms'}
            value={burst ? burstOn : burstLength}
            min={1}
            max={1000}
            defaultValue={DEFAULT_BURST_MS}
            disabled={!burst}
            format={(v) => v.toFixed(0)}
            hint={burst ? 'How long each burst lasts. Double-click resets to 500 ms.' :
                'How long each burst lasts. Switch on burst mode to use it.'}
            onChange={(v) => {
                const length = Math.max(1, v);
                setBurstLength(length);
                setBurstOn(length);
                actions.setBurstOntime(length);
            }}
        />
        <HFader
            allowReset={model.allowReset}
            label={'Pause between bursts'}
            unit={'ms'}
            value={burstOff}
            min={0}
            max={1000}
            defaultValue={DEFAULT_BURST_MS}
            disabled={!burst}
            format={(v) => v.toFixed(0)}
            hint={burst ? 'How long the coil stays silent between bursts. Double-click resets to 500 ms.' :
                'How long the coil stays silent between bursts. Switch on burst mode to use it.'}
            onChange={(v) => {
                setBurstOff(v);
                actions.setBurstOfftime(v);
            }}
        />
    </>;
}
