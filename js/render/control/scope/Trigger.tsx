import React, {useEffect, useRef, useState} from "react";
import {Hint, Icon} from "../../TTWidgets";
import {OscilloscopeTrace, traceLetter} from "./Trace";

/*
 * The scope shows the UD3's telemetry chart: one sample per telemetry tick, rolling from right to left (one pixel per
 * sample, 100 px per division). This adds the timebase readout (measured from the tick rate) and a single-shot
 * trigger: when the chosen channel crosses the level, the display keeps running for one more division and then
 * freezes, so short events (current spikes, voltage dips) can be looked at.
 */

export const SAMPLES_PER_DIV = 100;
// Samples shown after the trigger point when the display freezes
const POST_TRIGGER_SAMPLES = SAMPLES_PER_DIV;

export type TriggerEdge = 'rise' | 'fall';
export type TriggerPhase = 'off' | 'armed' | 'capturing' | 'triggered';

export interface TriggerSettings {
    channel: string;
    edge: TriggerEdge;
    level: number;
}

export interface TriggerState {
    settings?: TriggerSettings;
    phase: TriggerPhase;
    // Frozen display after a trigger
    frozen?: OscilloscopeTrace[];
    // Position of the trigger point in the frozen display, in samples from the right edge
    markerFromRight?: number;
}

/** Ticks per second of the telemetry chart, averaged over the last few seconds */
export function useTickRate(totalTicks: number) {
    const history = useRef<Array<[time: number, ticks: number]>>([]);
    const now = Date.now();
    const list = history.current;
    if (list.length === 0 || list[list.length - 1][1] !== totalTicks) {
        list.push([now, totalTicks]);
    }
    while (list.length > 2 && now - list[0][0] > 4000) {
        list.shift();
    }
    if (list.length < 2) {
        return undefined;
    }
    const [t0, n0] = list[0];
    const [t1, n1] = list[list.length - 1];
    return t1 > t0 && n1 > n0 ? (n1 - n0) / ((t1 - t0) / 1000) : undefined;
}

export function formatTimebase(ticksPerSecond: number | undefined) {
    if (!ticksPerSecond) {
        return '– /div';
    }
    const seconds = SAMPLES_PER_DIV / ticksPerSecond;
    return seconds >= 1 ? `≈ ${seconds.toFixed(1)} s/div` : `≈ ${Math.round(seconds * 1000)} ms/div`;
}

/** Runs the trigger on the live traces; totalTicks counts every sample received */
export function useTrigger(traces: OscilloscopeTrace[], totalTicks: number) {
    const [state, setState] = useState<TriggerState>({phase: 'off'});
    const lastTicks = useRef(totalTicks);
    const remaining = useRef(0);
    useEffect(() => {
        const newTicks = totalTicks - lastTicks.current;
        lastTicks.current = totalTicks;
        if (newTicks <= 0 || !state.settings) {
            return;
        }
        let phase = state.phase;
        if (phase === 'armed') {
            const data = traces.find((t) => t.config.name === state.settings.channel)?.data || [];
            const {level, edge} = state.settings;
            // Crossings among the new samples (compared with the sample before each)
            for (let i = Math.max(1, data.length - newTicks); i < data.length; i++) {
                const before = data[i - 1];
                const after = data[i];
                if (edge === 'rise' ? before < level && after >= level : before > level && after <= level) {
                    remaining.current = POST_TRIGGER_SAMPLES - (data.length - 1 - i);
                    phase = 'capturing';
                    break;
                }
            }
        } else if (phase === 'capturing') {
            remaining.current -= newTicks;
        }
        if (phase === 'capturing' && remaining.current <= 0) {
            setState((old) => ({
                ...old,
                frozen: traces,
                markerFromRight: POST_TRIGGER_SAMPLES - remaining.current,
                phase: 'triggered',
            }));
        } else if (phase !== state.phase) {
            setState((old) => ({...old, phase}));
        }
    }, [totalTicks]);
    const arm = (settings: TriggerSettings) => {
        remaining.current = 0;
        setState({phase: 'armed', settings});
    };
    const off = () => setState({phase: 'off', settings: state.settings});
    return {arm, off, state};
}

const PHASE_TEXT: {[phase in TriggerPhase]: string} = {
    armed: 'waiting',
    capturing: 'triggered…',
    off: 'off',
    triggered: 'triggered, display held',
};

/** Trigger settings and status in the scope toolbar */
export function TriggerControls(props: {
    traces: OscilloscopeTrace[], trigger: ReturnType<typeof useTrigger>,
}) {
    const {traces, trigger} = props;
    const {state} = trigger;
    const names = traces.map((t) => t.config.name);
    const [channel, setChannel] = useState<string>(state.settings?.channel);
    const [edge, setEdge] = useState<TriggerEdge>(state.settings?.edge || 'rise');
    const [level, setLevel] = useState<string>(String(state.settings?.level ?? 0));
    const chosen = channel && names.includes(channel) ? channel : names[0];
    const unit = traces.find((t) => t.config.name === chosen)?.config.unit || '';
    const active = state.phase !== 'off';
    const shownSettings = state.settings;
    return <div className={'tt-scope-trigger'}>
        <Hint hint={'Single-shot trigger: when the channel crosses the level, the scope runs for one more division and ' +
            'then holds the picture. "Run" goes back to the rolling display.'}>
            <span className={'tt-scope-readout' + (active ? ' tt-scope-readout-on' : '')}>
                Trig {active && shownSettings ?
                    `${traceLetter(shownSettings.channel)} ${shownSettings.edge === 'rise' ? '↑' : '↓'} ` +
                    `${shownSettings.level} ${traces.find((t) => t.config.name === shownSettings.channel)?.config.unit || ''}` +
                    ` · ${PHASE_TEXT[state.phase]}` :
                    'off'}
            </span>
        </Hint>
        <select
            className={'form-select form-select-sm tt-scope-select'}
            aria-label={'Trigger channel'}
            value={chosen || ''}
            disabled={names.length === 0}
            onChange={(ev) => setChannel(ev.target.value)}
        >
            {names.map((name) => <option key={name} value={name}>{traceLetter(name)} · {name}</option>)}
        </select>
        <Hint hint={edge === 'rise' ? 'Rising edge: triggers when the value goes up through the level' :
            'Falling edge: triggers when the value goes down through the level'}>
            <button type={'button'} className={'tt-chip-btn'} aria-label={'Trigger edge'}
                onClick={() => setEdge(edge === 'rise' ? 'fall' : 'rise')}>
                <Icon name={edge === 'rise' ? 'arrow-up-right' : 'arrow-down-right'}/>
            </button>
        </Hint>
        <Hint hint={`Trigger level${unit ? ' in ' + unit : ''}`}>
            <input
                className={'form-control form-control-sm tt-scope-level'}
                aria-label={'Trigger level'}
                inputMode={'decimal'}
                value={level}
                onChange={(ev) => setLevel(ev.target.value)}
            />
        </Hint>
        {state.phase === 'off' || state.phase === 'triggered' ?
            <button
                type={'button'}
                className={'tt-chip-btn tt-chip-btn-accent'}
                disabled={!chosen || !Number.isFinite(Number.parseFloat(level))}
                onClick={() => trigger.arm({channel: chosen, edge, level: Number.parseFloat(level)})}
            >{state.phase === 'triggered' ? 'Re-arm' : 'Arm'}</button> :
            <button type={'button'} className={'tt-chip-btn'} onClick={trigger.off}>Cancel</button>}
        {state.phase === 'triggered' && <button type={'button'} className={'tt-chip-btn'} onClick={trigger.off}>
            Run
        </button>}
    </div>;
}
