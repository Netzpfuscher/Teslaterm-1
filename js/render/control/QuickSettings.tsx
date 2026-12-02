import React, {useEffect, useState} from "react";
import {getToMainIPCPerCoil} from "../../common/IPCConstantsToMain";
import {getToRenderIPCPerCoil, QuickSettings} from "../../common/IPCConstantsToRenderer";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint} from "../TTWidgets";
import {CoilInfo, coilName, isConnected} from "./CoilModel";
import {DEFAULT_STEREO, StereoSettings, stereoGain} from "../../common/Stereo";
import {DutyCompressorCard} from "./DutyCompressorCard";

function stereoLabel(position: number) {
    const offset = position - 64;
    return offset === 0 ? 'Centre' : `${Math.abs(offset)} ${offset < 0 ? 'left' : 'right'}`;
}

const STEREO_FIELDS: Array<{key: keyof StereoSettings, label: string, hint: string, min: number, max: number,
    format: (v: number) => string}> = [
    {
        format: stereoLabel, hint: 'Where the coil stands: tracks panned here play at full volume. Double-click centres it.',
        key: 'position', label: 'Position', max: 127, min: 0,
    },
    {
        format: (v) => `±${v}`,
        hint: 'How far (in pan steps) around the position tracks still play at full volume. 127: everywhere. ' +
            'Double-click resets it.',
        key: 'width', label: 'Width', max: 127, min: 0,
    },
    {
        format: (v) => v >= 255 ? 'hard' : `${Math.ceil(255 / v)} steps`,
        hint: 'How quickly the volume falls off outside the width: the number of pan steps from full volume to ' +
            'silent. Double-click resets it (hard edge).',
        key: 'slope', label: 'Slope', max: 255, min: 1,
    },
];

/** Volume of a track on this coil over its pan (left to right) */
function StereoGraph(props: {stereo: StereoSettings}) {
    const width = 254;
    const height = 70;
    const points: string[] = [];
    for (let pan = 0; pan <= 127; ++pan) {
        const x = pan / 127 * width;
        const y = (1 - stereoGain(pan, props.stereo)) * (height - 4) + 2;
        points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const area = `0,${height} ${points.join(' ')} ${width},${height}`;
    const positionX = props.stereo.position / 127 * width;
    return <Hint hint={'Volume of a track on this coil depending on its pan: left to right, full height = full volume'}>
        <svg className={'tt-stereo-graph'} viewBox={`0 0 ${width} ${height + 14}`} role={'img'}
            aria-label={'Volume over the pan of a track'}>
            <line x1={width / 2} x2={width / 2} y1={0} y2={height} className={'tt-stereo-centre'}/>
            <polygon points={area} className={'tt-stereo-area'}/>
            <polyline points={points.join(' ')} className={'tt-stereo-line'}/>
            <line x1={positionX} x2={positionX} y1={0} y2={height} className={'tt-stereo-position'}/>
            <text x={2} y={height + 12} className={'tt-stereo-axis'}>L</text>
            <text x={width / 2} y={height + 12} className={'tt-stereo-axis'} textAnchor={'middle'}>C</text>
            <text x={width - 2} y={height + 12} className={'tt-stereo-axis'} textAnchor={'end'}>R</text>
        </svg>
    </Hint>;
}

/**
 * Coil tab "Quick settings": the settings changed most often, without opening the full settings dialog. The stereo
 * position is Teslaterm's own (saved per coil); the rest are UD3 options, sent to the UD3 like in the settings dialog.
 */
export function QuickSettingsPanel(props: {coil: CoilInfo, visible: boolean, onSent: () => any}) {
    const {coil} = props;
    const connected = isConnected(coil);
    const [settings, setSettings] = useState<QuickSettings>();
    const [edits, setEdits] = useState<{[name: string]: string}>({});
    const [stereo, setStereo] = useState<StereoSettings>(DEFAULT_STEREO);
    useIPCListener(getToRenderIPCPerCoil(coil.id).quickSettings, (s) => {
        setSettings(s);
        setStereo(s.stereo);
        setEdits({});
    });
    useEffect(() => {
        if (props.visible && connected) {
            processIPC.send(getToMainIPCPerCoil(coil.id).menu.requestQuickSettings, undefined);
        }
    }, [props.visible, connected]);
    const sendStereo = (patch: Partial<StereoSettings>) =>
        processIPC.send(getToMainIPCPerCoil(coil.id).menu.setStereo, patch);
    const changed = Object.entries(edits).filter(([name, value]) =>
        settings?.options.find((o) => o.name === name)?.current !== value);
    const send = () => {
        processIPC.send(getToMainIPCPerCoil(coil.id).commands.setParms, new Map(changed));
        props.onSent();
        // Read back what the UD3 accepted
        window.setTimeout(() => processIPC.send(getToMainIPCPerCoil(coil.id).menu.requestQuickSettings, undefined), 500);
    };
    if (!connected) {
        return <div className={'tt-empty-note'}>Connect to {coilName(coil)} to change its settings.</div>;
    }
    return <div className={'tt-quick'}>
        <section className={'tt-quick-card'}>
            <div className={'tt-section-label'}>Stereo (Teslaterm, saved for this coil)</div>
            <StereoGraph stereo={stereo}/>
            {STEREO_FIELDS.map((field) => <label className={'tt-quick-row'} key={field.key}>
                <Hint hint={field.hint}>
                    <span className={'tt-quick-name'}>{field.label}</span>
                </Hint>
                <input
                    type={'range'}
                    className={'form-range tt-quick-range'}
                    min={field.min}
                    max={field.max}
                    value={stereo[field.key]}
                    aria-valuetext={field.format(stereo[field.key])}
                    onChange={(ev) => setStereo({...stereo, [field.key]: Number(ev.target.value)})}
                    onPointerUp={() => sendStereo({[field.key]: stereo[field.key]})}
                    onKeyUp={() => sendStereo({[field.key]: stereo[field.key]})}
                    onDoubleClick={() => {
                        setStereo({...stereo, [field.key]: DEFAULT_STEREO[field.key]});
                        sendStereo({[field.key]: DEFAULT_STEREO[field.key]});
                    }}
                />
                <span className={'tt-quick-value'}>{field.format(stereo[field.key])}</span>
            </label>)}
            <div className={'tt-note'}>
                Tracks are panned with MIDI CC 10.
            </div>
        </section>
        {!settings && <div className={'tt-empty-note'}>Reading the settings of the UD3…</div>}
        {settings && <DutyCompressorCard
            options={settings.options}
            value={(name) => edits[name] ?? settings.options.find((o) => o.name === name)?.current ?? ''}
            edit={(name, value) => setEdits({...edits, [name]: value})}
            maxDutyPercent={(() => {
                const maxDuty = edits.max_tr_duty ?? settings.options.find((o) => o.name === 'max_tr_duty')?.current;
                return maxDuty !== undefined && maxDuty !== "" ? Number.parseFloat(maxDuty) : undefined;
            })()}
            changed={changed.length}
            send={send}
        />}
    </div>;
}
