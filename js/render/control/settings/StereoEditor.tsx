import React from "react";
import {
    DEFAULT_STEREO, STEREO_POSITION_MAX, STEREO_POSITION_MIN, STEREO_VOLUME_MAX, StereoSettings, stereoGain,
} from "../../../common/Stereo";
import {Hint} from "../../TTWidgets";
import {editorNumber, EditorFrame, EditorProps, EditorSlider, EditorTools, hasOptions} from "./EditorParts";
import {STEREO_OPTION_NAMES} from "./SettingsStore";

function stereoLabel(position: number) {
    const offset = position - 64;
    return offset === 0 ? 'Centre' : `${Math.abs(offset)} ${offset < 0 ? 'left' : 'right'}`;
}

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
 * Visual editor of the coil's stereo placement (Settings tab, section "Stereo placement"). Teslaterm keeps the
 * placement per coil (by UD3 name) and sends it to a UD3 that has the settings stereo_pos, stereo_width and
 * stereo_slope; for older firmware the three values exist in Teslaterm only (PC preview, pan hints).
 */
export function StereoEditor(props: EditorProps) {
    const {state, store} = props;
    if (!hasOptions(state, STEREO_OPTION_NAMES)) {
        return null;
    }
    const local = state.options.find((o) => o.name === 'stereo_pos').local;
    const stereo: StereoSettings = {
        position: editorNumber(store, 'stereo_pos'),
        slope: Math.max(1, editorNumber(store, 'stereo_slope')),
        width: editorNumber(store, 'stereo_width'),
    };
    return <EditorFrame
        head={null}
        tools={<EditorTools {...props} names={STEREO_OPTION_NAMES} defaultsText={'centre, plays everywhere'}
            target={'(saved in Teslaterm for this coil)'}
            defaults={{
                stereo_pos: String(DEFAULT_STEREO.position),
                stereo_slope: String(DEFAULT_STEREO.slope),
                stereo_width: String(DEFAULT_STEREO.width),
            }}/>}
        note={<>
            Tracks are panned with MIDI CC 10; a coil plays a track at full volume when the track's pan is near the
            coil's position. Teslaterm saves these three values for this coil on this computer and sends them
            after every connect, so they don't need "Save to EEPROM".
            {local && ' This UD3\'s firmware has no stereo settings: it plays every pan at full volume, and the ' +
                'values only count for the preview on the PC.'}
        </>}
        picture={<StereoGraph stereo={stereo}/>}
    >
        <EditorSlider store={store} name={'stereo_pos'} label={'Position'} local={local}
            min={STEREO_POSITION_MIN} max={STEREO_POSITION_MAX} reset={DEFAULT_STEREO.position}
            hint={'Where the coil stands: tracks panned here play at full volume.'}
            shown={stereoLabel(stereo.position)}/>
        <EditorSlider store={store} name={'stereo_width'} label={'Width'} local={local} min={0} max={127}
            reset={DEFAULT_STEREO.width}
            hint={'How far (in pan steps) around the position tracks still play at full volume. 127: everywhere.'}
            shown={`±${stereo.width}`}/>
        <EditorSlider store={store} name={'stereo_slope'} label={'Slope'} local={local} min={1} max={STEREO_VOLUME_MAX}
            reset={DEFAULT_STEREO.slope}
            hint={'How quickly the volume falls off outside the width: the number of pan steps from full volume to ' +
                'silent.'}
            shown={stereo.slope >= STEREO_VOLUME_MAX ? 'hard' : `${Math.ceil(STEREO_VOLUME_MAX / stereo.slope)} steps`}/>
    </EditorFrame>;
}
