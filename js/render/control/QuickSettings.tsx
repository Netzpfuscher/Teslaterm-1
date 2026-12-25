import React, {useEffect, useRef, useState} from "react";
import {getToMainIPCPerCoil} from "../../common/IPCConstantsToMain";
import {getToRenderIPCPerCoil, QuickSettings} from "../../common/IPCConstantsToRenderer";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint} from "../TTWidgets";
import {CoilInfo, coilName, isConnected} from "./CoilModel";
import {
    DEFAULT_STEREO, STEREO_POSITION_MAX, STEREO_POSITION_MIN, STEREO_VOLUME_MAX, StereoSettings, stereoGain,
} from "../../common/Stereo";
import {CardToolButtons, COMPRESSOR_OPTIONS, DutyCompressorCard, OPTION_DEFAULTS} from "./DutyCompressorCard";

function stereoLabel(position: number) {
    const offset = position - 64;
    return offset === 0 ? 'Centre' : `${Math.abs(offset)} ${offset < 0 ? 'left' : 'right'}`;
}

const STEREO_FIELDS: Array<{key: keyof StereoSettings, label: string, hint: string, min: number, max: number,
    format: (v: number) => string}> = [
    {
        format: stereoLabel, hint: 'Where the coil stands: tracks panned here play at full volume. Double-click centres it.',
        key: 'position', label: 'Position', max: STEREO_POSITION_MAX, min: STEREO_POSITION_MIN,
    },
    {
        format: (v) => `±${v}`,
        hint: 'How far (in pan steps) around the position tracks still play at full volume. 127: everywhere. ' +
            'Double-click resets it.',
        key: 'width', label: 'Width', max: 127, min: 0,
    },
    {
        format: (v) => v >= STEREO_VOLUME_MAX ? 'hard' : `${Math.ceil(STEREO_VOLUME_MAX / v)} steps`,
        hint: 'How quickly the volume falls off outside the width: the number of pan steps from full volume to ' +
            'silent. Double-click resets it (hard edge).',
        key: 'slope', label: 'Slope', max: STEREO_VOLUME_MAX, min: 1,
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
export interface QuickSettingsPending {
    count: number;
    send: () => any;
    discard: () => any;
}

export function QuickSettingsPanel(props: {coil: CoilInfo, visible: boolean, onSent: () => any,
    // Unsent changes (to ask before leaving the sub-tab)
    onPending?: (pending: QuickSettingsPending) => any}) {
    const {coil} = props;
    const connected = isConnected(coil);
    const [settings, setSettings] = useState<QuickSettings>();
    const [edits, setEdits] = useState<{[name: string]: string}>({});
    // Stereo: what is saved for the coil, and the changes not saved yet
    const [savedStereo, setSavedStereo] = useState<StereoSettings>(DEFAULT_STEREO);
    const [stereoEdits, setStereoEdits] = useState<Partial<StereoSettings>>({});
    const stereo: StereoSettings = {...savedStereo, ...stereoEdits};
    useIPCListener(getToRenderIPCPerCoil(coil.id).quickSettings, (s) => {
        setSettings(s);
        setSavedStereo(s.stereo);
        setStereoEdits((old) => Object.fromEntries(Object.entries(old).filter(([key, value]) =>
            s.stereo[key as keyof StereoSettings] !== value)));
        // Edits that differ from what the UD3 now holds stay (reading one option back keeps the others)
        setEdits((old) => Object.fromEntries(Object.entries(old).filter(([name, value]) =>
            s.options.find((o) => o.name === name)?.current !== value)));
    });
    useEffect(() => {
        if (props.visible && connected) {
            processIPC.send(getToMainIPCPerCoil(coil.id).menu.requestQuickSettings, undefined);
        }
    }, [props.visible, connected]);
    const stereoChanged = Object.entries(stereoEdits).filter(([key, value]) =>
        savedStereo[key as keyof StereoSettings] !== value);
    const saveStereo = () => {
        if (stereoChanged.length > 0) {
            processIPC.send(getToMainIPCPerCoil(coil.id).menu.setStereo, Object.fromEntries(stereoChanged));
            setSavedStereo(stereo);
            setStereoEdits({});
        }
    };
    const changed = Object.entries(edits).filter(([name, value]) =>
        settings?.options.find((o) => o.name === name)?.current !== value);
    const readBack = (delayMs: number) => window.setTimeout(
        () => processIPC.send(getToMainIPCPerCoil(coil.id).menu.requestQuickSettings, undefined), delayMs);
    const sendThese = (entries: Array<[string, string]>) => {
        processIPC.send(getToMainIPCPerCoil(coil.id).commands.setParms, new Map(entries));
        props.onSent();
        // Read back what the UD3 accepted
        readBack(500);
    };
    const sendCompressor = () => {
        if (changed.length > 0) {
            sendThese(changed);
        }
    };
    const send = () => {
        saveStereo();
        sendCompressor();
    };
    const compressorValue = (name: string) =>
        edits[name] ?? settings?.options.find((o) => o.name === name)?.current ?? '';
    const pendingCount = changed.length + stereoChanged.length;
    const latestPending = useRef<QuickSettingsPending>(undefined);
    latestPending.current = {count: pendingCount, discard: () => {
        setEdits({});
        setStereoEdits({});
    }, send};
    useEffect(() => {
        props.onPending?.({
            count: pendingCount,
            discard: () => latestPending.current.discard(),
            send: () => latestPending.current.send(),
        });
    }, [pendingCount]);
    if (!connected) {
        return <div className={'tt-empty-note'}>Connect to {coilName(coil)} to change its settings.</div>;
    }
    return <div className={'tt-quick'}>
        <section className={'tt-quick-card'}>
            <div className={'tt-section-label tt-comp-head'}>
                Stereo (Teslaterm, saved for this coil)
                <CardToolButtons tools={{
                    atDefault: STEREO_FIELDS.every((f) => stereo[f.key] === DEFAULT_STEREO[f.key]),
                    changed: stereoChanged.length,
                    defaultsHint: 'Back to the defaults (centre, plays everywhere); not saved yet',
                    load: () => setStereoEdits({}),
                    loadHint: 'Back to the saved values (drops the changes)',
                    reset: () => setStereoEdits(Object.fromEntries(STEREO_FIELDS.map((f) => [f.key, DEFAULT_STEREO[f.key]]))),
                    save: saveStereo,
                    saveHint: 'Save the stereo settings for this coil',
                }}/>
            </div>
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
                    onChange={(ev) => setStereoEdits({...stereoEdits, [field.key]: Number(ev.target.value)})}
                    onDoubleClick={() => setStereoEdits({...stereoEdits, [field.key]: DEFAULT_STEREO[field.key]})}
                />
                <span className={'tt-quick-value'}>{field.format(stereo[field.key])}</span>
            </label>)}
            <div className={'tt-note'}>
                Tracks are panned with MIDI CC 10. Changes apply once saved. The UD3 needs firmware with the
                stereo settings (stereo_pos, stereo_width, stereo_slope) to play this; older firmware plays every
                pan at full volume.
            </div>
        </section>
        {!settings && <div className={'tt-empty-note'}>Reading the settings of the UD3…</div>}
        {settings && <DutyCompressorCard
            coilKey={coil.name || `coil ${coil.index + 1}`}
            options={settings.options}
            value={compressorValue}
            edit={(name, value) => setEdits({...edits, [name]: value})}
            maxDutyPercent={(() => {
                const maxDuty = edits.max_tr_duty ?? settings.options.find((o) => o.name === 'max_tr_duty')?.current;
                return maxDuty !== undefined && maxDuty !== "" ? Number.parseFloat(maxDuty) : undefined;
            })()}
            tools={{
                atDefault: COMPRESSOR_OPTIONS.every((n) => Number(compressorValue(n)) === Number(OPTION_DEFAULTS[n])),
                changed: changed.length,
                defaultsHint: 'Back to the firmware defaults (attack 20, hold 440 ms, release 20, headroom ×1); not ' +
                    'sent yet',
                load: () => {
                    setEdits({});
                    readBack(0);
                },
                loadHint: 'Load the values from the UD3 (drops the changes)',
                reset: () => setEdits(Object.fromEntries(COMPRESSOR_OPTIONS.map((n) => [n, OPTION_DEFAULTS[n]]))),
                save: sendCompressor,
                saveHint: 'Send the changed values to the UD3. Save them to its EEPROM to keep them after a restart',
            }}
        />}
    </div>;
}
