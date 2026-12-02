import React, {useEffect, useState} from "react";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {SignalMetadata, SignalStatePayload} from "../../common/SignalTypes";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint, Icon} from "../TTWidgets";

/*
 * Coil tab "Signals": the UD3's hardware signals (MIN id 45, newer firmware; main/ipc/signals.ts streams them while
 * this tab is open). How a value is judged follows the firmware's own "signals" console monitor (cli_common.c):
 * - UVLO pin, clock and combined fault pin: 1 = fine (shown inverted there)
 * - the fault flags (sysfault): 1 = fault
 * - relays and fan: just on / off
 * - bus state: ready fine, charging in progress, faults bad
 */

const KIND_INPUT = 0;
const KIND_OUTPUT = 1;

type Health = 'ok' | 'bad' | 'warn' | 'neutral' | 'unknown';

// Signal IDs of the firmware's table (tsk_min.c hw_signals). Newer firmware sends the telemetry names for the analog
// ones ("Bus_State", "Voltage2", ...), so they are recognised by their ID.
const ID_BUS_STATE = 20;
const ID_FEEDBACK_ERRORS = 14;
// Inputs where 1 means fine (the firmware's monitor shows them inverted): UVLO pin, clock, combined fault pin
const ONE_IS_OK = new Set([0, 1, 2]);

const BUS_STATES: {[value: number]: [string, Health]} = {
    0: ['Off', 'neutral'],
    1: ['Charging', 'warn'],
    2: ['Ready', 'ok'],
    3: ['Temp 1 fault', 'bad'],
    4: ['Temp 2 fault', 'bad'],
    5: ['Temp 3 fault', 'bad'],
    6: ['Overvoltage', 'bad'],
    7: ['Undervoltage', 'bad'],
};

// Plain names by signal ID
const NAMES: {[id: number]: string} = {
    0: 'UVLO pin',
    1: 'Clock',
    2: 'Fault pin',
    3: 'UVLO fault',
    4: 'Temp 1 fault',
    5: 'Temp 2 fault',
    20: 'Bus',
    21: 'Temp 1',
    22: 'Temp 2',
    23: 'Bus voltage',
    24: 'Battery voltage',
    25: 'Battery current',
    26: 'Driver voltage',
    27: 'Primary current',
    28: 'Average power',
};

function signalName(meta: SignalMetadata) {
    return NAMES[meta.id] || meta.name?.replace(/_/g, ' ') || `Signal ${meta.id}`;
}

function inputHealth(meta: SignalMetadata, value: number | undefined): Health {
    if (value === undefined) {
        return 'unknown';
    }
    const active = value !== 0;
    return ONE_IS_OK.has(meta.id) ? (active ? 'ok' : 'bad') : (active ? 'bad' : 'ok');
}

function scaled(meta: SignalMetadata, raw: number) {
    return raw / (meta.divider || 1);
}

function formatNumber(v: number) {
    return Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1);
}

function useSignals(coil: number, active: boolean) {
    const [state, setState] = useState<SignalStatePayload>();
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.signals.state, (incoming: SignalStatePayload) => {
        if (incoming.coil === coil) {
            setState(incoming);
        }
    });
    useEffect(() => {
        if (!active) {
            return;
        }
        processIPC.send(IPC_CONSTANTS_TO_MAIN.signals.start, coil);
        return () => {
            processIPC.send(IPC_CONSTANTS_TO_MAIN.signals.stop, coil);
        };
    }, [coil, active]);
    return state;
}

/** A small card with a go / no-go border */
function SignalCard(props: {name: string, value: string, unit?: string, health: Health, hint: string,
    bar?: number}) {
    return <Hint hint={props.hint}>
        <div className={'tt-sig-card tt-sig-' + props.health}>
            <div className={'tt-sig-name'}>{props.name}</div>
            <div className={'tt-sig-value'}>
                {props.value}{props.unit && <span className={'tt-sig-unit'}>{props.unit}</span>}
            </div>
            {props.bar !== undefined && <div className={'tt-sig-bar'}>
                <span style={{width: `${Math.max(0, Math.min(1, props.bar)) * 100}%`}}/>
            </div>}
        </div>
    </Hint>;
}

export function SignalPanel(props: {coil: number, active: boolean}) {
    const state = useSignals(props.coil, props.active);
    if (state?.error) {
        const timedOut = /timed out/i.test(state.error);
        return <div className={'tt-empty-note'}>
            {timedOut ? 'This coil does not report its hardware signals. That needs a newer UD3 firmware.' :
                `The signals could not be read: ${state.error}`}
        </div>;
    }
    if (!state || state.metadata.length === 0) {
        return <div className={'tt-empty-note'}>Asking the coil for its signals…</div>;
    }
    const valueOf = (meta: SignalMetadata) => state.values.find((v) => v.id === meta.id)?.value;
    const inputs = state.metadata.filter((m) => m.kind === KIND_INPUT);
    const outputs = state.metadata.filter((m) => m.kind === KIND_OUTPUT);
    const analog = state.metadata.filter((m) => m.kind !== KIND_INPUT && m.kind !== KIND_OUTPUT);

    const judged = inputs.map((meta) => ({health: inputHealth(meta, valueOf(meta)), meta}));
    const problems = judged.filter((s) => s.health === 'bad');
    const fine = judged.filter((s) => s.health !== 'bad');

    const busMeta = analog.find((m) => m.id === ID_BUS_STATE);
    const busValue = busMeta ? valueOf(busMeta) : undefined;
    const bus = busValue !== undefined ? BUS_STATES[busValue] ?? [`State ${busValue}`, 'unknown' as Health] : undefined;
    const errorsMeta = analog.find((m) => m.id === ID_FEEDBACK_ERRORS);
    const errors = errorsMeta ? valueOf(errorsMeta) : undefined;
    const measurements = analog.filter((m) => m !== busMeta && m !== errorsMeta);

    const summary = problems.length > 0 ?
        <span className={'tt-sig-summary tt-sig-summary-bad'}>
            <Icon name={'exclamation-octagon-fill'}/> {problems.length === 1 ? '1 fault' : `${problems.length} faults`}
        </span> :
        <span className={'tt-sig-summary tt-sig-summary-ok'}><Icon name={'check-circle-fill'}/> All clear</span>;

    return <div className={'tt-sig'}>
        <div className={'tt-sig-head'}>
            {summary}
            <span className={'tt-note'}>{state.metadata.length} signals · live from the UD3</span>
        </div>

        <section className={'tt-sig-section'}>
            <div className={'tt-section-label'}>Faults and status pins</div>
            <div className={'tt-sig-grid'}>
                {problems.map(({meta}) => <SignalCard
                    key={meta.id}
                    name={signalName(meta)}
                    value={'FAULT'}
                    health={'bad'}
                    hint={`${meta.name}: ${ONE_IS_OK.has(meta.id) ? 'low (0)' : 'set (1)'} – not ok`}
                />)}
                {bus && <SignalCard
                    name={'Bus'}
                    value={bus[0]}
                    health={bus[1]}
                    hint={'State of the bus (the UD3\'s bus state machine)'}
                />}
                {errors !== undefined && <SignalCard
                    name={'Feedback errors'}
                    value={String(errors)}
                    health={errors > 0 ? 'warn' : 'ok'}
                    hint={'Feedback errors counted by the UD3 (max_fb_errors of them cause a fault)'}
                />}
            </div>
            {fine.length > 0 && <div className={'tt-sig-chips'}>
                <span className={'tt-sig-chips-label'}>OK</span>
                {fine.map(({meta, health}) => <Hint key={meta.id} hint={`${meta.name}: ` + (health === 'unknown' ?
                    'no value yet' : ONE_IS_OK.has(meta.id) ? 'high (1) – ok' : 'not set (0) – ok')}>
                    <span className={'tt-sig-chip tt-sig-' + health}>{signalName(meta)}</span>
                </Hint>)}
            </div>}
        </section>

        {measurements.length > 0 && <section className={'tt-sig-section'}>
            <div className={'tt-section-label'}>Measurements</div>
            <div className={'tt-sig-grid'}>
                {measurements.map((meta) => {
                    const raw = valueOf(meta);
                    const v = raw !== undefined ? scaled(meta, raw) : undefined;
                    const min = scaled(meta, meta.min);
                    const max = scaled(meta, meta.max);
                    const over = v !== undefined && max > min && v > max;
                    return <SignalCard
                        key={meta.id}
                        name={signalName(meta)}
                        value={v !== undefined ? formatNumber(v) : '–'}
                        unit={meta.unit === 'C' ? '°C' : meta.unit}
                        health={v === undefined ? 'unknown' : over ? 'bad' : 'neutral'}
                        bar={v !== undefined && max > min ? (v - min) / (max - min) : undefined}
                        hint={`${meta.name}: range ${formatNumber(min)} … ${formatNumber(max)} ${meta.unit}`}
                    />;
                })}
            </div>
        </section>}

        {outputs.length > 0 && <section className={'tt-sig-section'}>
            <div className={'tt-section-label'}>Relays and outputs</div>
            <div className={'tt-sig-chips'}>
                {outputs.map((meta) => {
                    const on = valueOf(meta) === 1;
                    return <Hint key={meta.id} hint={`${meta.name}: ${valueOf(meta) === undefined ? 'no value yet' :
                        on ? 'on' : 'off'}`}>
                        <span className={'tt-sig-chip' + (on ? ' tt-sig-on' : ' tt-sig-neutral')}>
                            <span className={'tt-sig-dot'}/>{signalName(meta)}
                        </span>
                    </Hint>;
                })}
            </div>
        </section>}
    </div>;
}
