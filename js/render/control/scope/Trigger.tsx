import React, {useEffect, useRef, useState} from "react";
import {Hint, Icon} from "../../TTWidgets";
import {ScopeStore, useStoredRef, useStoredState} from "./ScopeStore";
import {channelLabel, OscilloscopeTrace} from "./Trace";

/*
 * Run / stop and the single-shot trigger, as on a bench scope. The scope shows the UD3's telemetry: one sample per
 * telemetry tick, rolling from right to left. STOP holds the picture (the memory keeps recording, so nothing is lost
 * while it is held). SINGLE waits until the chosen channel crosses the level, keeps running until the trigger point is
 * in the middle of the screen and then stops.
 */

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
    // Tick (counted like totalTicks, from 0) of the sample that crossed the level
    markerTick?: number;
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

export function formatTimebase(samplesPerDiv: number, ticksPerSecond: number | undefined) {
    if (!ticksPerSecond || !(samplesPerDiv > 0)) {
        return '– /div';
    }
    const seconds = samplesPerDiv / ticksPerSecond;
    if (seconds >= 60) {
        return `${(seconds / 60).toFixed(seconds >= 600 ? 0 : 1)} min/div`;
    }
    return seconds >= 1 ? `${seconds.toFixed(seconds >= 10 ? 0 : 1)} s/div` : `${Math.round(seconds * 1000)} ms/div`;
}

/** A duration as m:ss or h:mm:ss */
export function formatDuration(seconds: number | undefined) {
    if (seconds === undefined || !Number.isFinite(seconds)) {
        return '–';
    }
    const total = Math.round(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor(total / 60) % 60;
    const s = total % 60;
    const two = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Runs the trigger on the traces; totalTicks counts every sample received. Its state is kept in the scope store. */
export function useTrigger(traces: OscilloscopeTrace[], totalTicks: number, store: ScopeStore) {
    const [state, setState] = useStoredState<TriggerState>(store, 'trigger', {phase: 'off'});
    const lastTicks = useStoredRef(store, 'trigger-ticks', totalTicks);
    const remaining = useStoredRef(store, 'trigger-remaining', 0);
    // Samples to record after the trigger point
    const post = useStoredRef(store, 'trigger-post', 0);
    useEffect(() => {
        const newTicks = totalTicks - lastTicks.current;
        lastTicks.current = totalTicks;
        if (newTicks <= 0 || !state.settings) {
            return;
        }
        let phase = state.phase;
        let markerTick = state.markerTick;
        if (phase === 'armed') {
            const memory = traces.find((t) => t.config.name === state.settings.channel)?.memory;
            const {level, edge} = state.settings;
            // Crossings among the new samples (compared with the sample before each)
            for (let pos = memory ? Math.max(1, memory.total - newTicks) : 0; memory && pos < memory.total; pos++) {
                const before = memory.value(pos - 1);
                const after = memory.value(pos);
                if (edge === 'rise' ? before < level && after >= level : before > level && after <= level) {
                    const samplesAfter = memory.total - 1 - pos;
                    markerTick = totalTicks - 1 - samplesAfter;
                    remaining.current = post.current - samplesAfter;
                    phase = 'capturing';
                    break;
                }
            }
        } else if (phase === 'capturing') {
            remaining.current -= newTicks;
        }
        if (phase === 'capturing' && remaining.current <= 0) {
            phase = 'triggered';
        }
        if (phase !== state.phase || markerTick !== state.markerTick) {
            setState((old) => ({...old, markerTick, phase}));
        }
    }, [totalTicks]);
    /** postSamples: how long to keep recording after the trigger point (half a screen puts it in the middle) */
    const arm = (settings: TriggerSettings, postSamples: number) => {
        remaining.current = 0;
        post.current = Math.max(1, Math.round(postSamples));
        setState({phase: 'armed', settings});
    };
    const off = () => setState((old) => ({phase: 'off', settings: old.settings}));
    return {arm, off, state};
}

export type RunState = 'run' | 'stop' | 'wait' | 'triggered';

const RUN_TEXT: {[state in RunState]: string} = {run: 'RUN', stop: 'STOP', triggered: 'T’D', wait: 'WAIT'};
const RUN_HINT: {[state in RunState]: string} = {
    run: 'Running: the picture rolls with the newest values. Click to stop (hold) the picture; the memory keeps ' +
        'recording.',
    stop: 'Stopped: the picture is held while the memory keeps recording; scroll and zoom to look around. Click to run ' +
        'again (back to the newest values).',
    triggered: 'Triggered: recording until the trigger point is in the middle of the screen, then the picture stops.',
    wait: 'Waiting for the trigger: the picture stops when the channel crosses the level. Click to stop.',
};

/** RUN / STOP status box; clicking it runs or stops the scope */
export function RunStopButton(props: {state: RunState, onClick: () => void}) {
    return <Hint hint={RUN_HINT[props.state]}>
        <button
            type={'button'}
            className={'tt-scope-runstop tt-scope-runstop-' + props.state}
            onClick={props.onClick}
            aria-label={props.state === 'stop' ? 'Run' : 'Stop'}
        >{RUN_TEXT[props.state]}</button>
    </Hint>;
}

/** Trigger box: source, edge, level and the SINGLE button */
export function TriggerControls(props: {
    traces: OscilloscopeTrace[], trigger: ReturnType<typeof useTrigger>, onSingle: (settings: TriggerSettings) => void,
}) {
    const {traces, trigger} = props;
    const {state} = trigger;
    const names = traces.map((t) => t.config.name);
    const [channel, setChannel] = useState<string>(state.settings?.channel);
    const [edge, setEdge] = useState<TriggerEdge>(state.settings?.edge || 'rise');
    const [level, setLevel] = useState<string>(String(state.settings?.level ?? 0));
    const chosen = channel && names.includes(channel) ? channel : names[0];
    const chosenTrace = traces.find((t) => t.config.name === chosen);
    const unit = chosenTrace?.config.unit || '';
    const levelValue = Number.parseFloat(level);
    const waiting = state.phase === 'armed' || state.phase === 'capturing';
    return <div className={'tt-scope-box tt-scope-trigger'}>
        <Hint hint={'Trigger: SINGLE waits until the channel crosses the level in the direction of the edge, records ' +
            'until that point is in the middle of the screen and then stops the picture there. The orange "T" marks ' +
            'show the level (right edge) and the trigger point (top).'}>
            <span className={'tt-scope-box-tag tt-scope-box-tag-trigger'}>T</span>
        </Hint>
        <select
            className={'form-select form-select-sm tt-scope-select'}
            aria-label={'Trigger channel'}
            value={chosen || ''}
            disabled={names.length === 0}
            onChange={(ev) => setChannel(ev.target.value)}
            style={chosenTrace ? {color: chosenTrace.config.wavecolor} : undefined}
        >
            {traces.map((t) => <option key={t.config.name} value={t.config.name}>
                {channelLabel(t.config)} · {t.config.name}
            </option>)}
        </select>
        <Hint hint={edge === 'rise' ? 'Rising edge: triggers when the value goes up through the level (click: falling)' :
            'Falling edge: triggers when the value goes down through the level (click: rising)'}>
            <button type={'button'} className={'tt-scope-box-btn'} aria-label={'Trigger edge'}
                onClick={() => setEdge(edge === 'rise' ? 'fall' : 'rise')}>
                <Icon name={edge === 'rise' ? 'arrow-up-right' : 'arrow-down-right'}/>
            </button>
        </Hint>
        <Hint hint={`Trigger level${unit ? ' in ' + unit : ''}`}>
            <span className={'tt-scope-level-wrap'}>
                <input
                    className={'form-control form-control-sm tt-scope-level'}
                    aria-label={'Trigger level'}
                    inputMode={'decimal'}
                    value={level}
                    onChange={(ev) => setLevel(ev.target.value)}
                />
                {unit && <span className={'tt-scope-level-unit'}>{unit}</span>}
            </span>
        </Hint>
        <Hint hint={waiting ? 'Waiting for the trigger. Click to cancel.' :
            'Single shot: wait for the trigger, then stop with the trigger point in the middle of the screen'}>
            <button
                type={'button'}
                className={'tt-scope-box-btn tt-scope-single' + (waiting ? ' tt-scope-single-on' : '')}
                disabled={!waiting && (!chosen || !Number.isFinite(levelValue))}
                onClick={() => waiting ? trigger.off() : props.onSingle({channel: chosen, edge, level: levelValue})}
            >SINGLE</button>
        </Hint>
    </div>;
}
