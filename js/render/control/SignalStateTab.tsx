import React, {useEffect, useState} from "react";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {SignalStatePayload} from "../../common/SignalTypes";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";

export interface SignalStateTabProps {
    coil: number;
    active: boolean;
}

const KINDS = [
    {kind: 0, label: 'Binary inputs', icon: 'input'},
    {kind: 1, label: 'Binary outputs', icon: 'output'},
    {kind: 2, label: 'Analog values', icon: 'analog'},
];

function formatValue(state: SignalStatePayload, id: number, divider: number) {
    const value = state.values.find((v) => v.id === id)?.value;
    if (value == null) return '--';
    const scale = divider || 1;
    const scaled = value / scale;
    return Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(2);
}

/** Lazily requests signal metadata and enables the MIN state stream while open. */
export function SignalStateTab(props: SignalStateTabProps) {
    const [state, setState] = useState<SignalStatePayload>();
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.signals.state, (incoming) => {
        if (incoming.coil === props.coil) setState(incoming);
    });
    useEffect(() => {
        if (!props.active) return undefined;
        processIPC.send(IPC_CONSTANTS_TO_MAIN.signals.start, props.coil);
        return () => {
            processIPC.send(IPC_CONSTANTS_TO_MAIN.signals.stop, props.coil);
        };
    }, [props.coil, props.active]);
    if (!props.active) {
        return <div className={'tt-note'}>Open this tab to query the coil's hardware signals.</div>;
    }
    if (state?.error) {
        return <div className={'tt-signal-error'}>{state.error}</div>;
    }
    if (!state || state.metadata.length === 0) {
        return <div className={'tt-note'}>Requesting signal metadata from the coil…</div>;
    }
    return <div className={'tt-signal-state'}>
        <div className={'tt-signal-heading'}>
            <span>Hardware signals</span>
            <span className={'tt-note'}>{state.metadata.length} signals · live</span>
        </div>
        {KINDS.map((kind) => {
            const signals = state.metadata.filter((signal) => signal.kind === kind.kind);
            if (signals.length === 0) return null;
            return <section key={kind.kind} className={'tt-signal-group'}>
                <h4>{kind.label}</h4>
                <div className={'tt-signal-grid'}>
                    {signals.map((signal) => {
                        const binary = signal.kind !== 2;
                        const value = formatValue(state, signal.id, signal.divider);
                        const on = binary && state.values.find((v) => v.id === signal.id)?.value === 1;
                        return <div
                            key={signal.id}
                            className={'tt-signal-card' + (binary ? ' tt-signal-binary' : '') +
                                (binary && on ? ' tt-signal-on' : '')}
                            title={`${signal.name} · ${signal.min}..${signal.max} ${signal.unit}`}
                        >
                            <div className={'tt-signal-name'}>{signal.name || `Signal ${signal.id}`}</div>
                            <div className={'tt-signal-value'}>
                                {binary ? (on ? 'ON' : 'OFF') : value}
                                {!binary && signal.unit && <span className={'tt-signal-unit'}>{signal.unit}</span>}
                            </div>
                            <div className={'tt-signal-range'}>{signal.min} … {signal.max}</div>
                        </div>;
                    })}
                </div>
            </section>;
        })}
    </div>;
}
