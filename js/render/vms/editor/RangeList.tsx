import React from "react";
import {BlockMap, MapOptions, Program} from "../../../common/vms/VMS";
import {noteName} from "../../../common/vms/VMSUnits";
import {rangeCollisions} from "../../../common/vms/VMSValidation";
import {Hint, Icon, useStoredState} from "../../TTWidgets";

export interface RangeListProps {
    program: Program;
    selected: number;
    select: (index: number) => any;
    update: (index: number, patch: Partial<MapOptions>) => any;
    readOnly: boolean;
}

const FLAGS: Array<{key: keyof MapOptions, label: string, hint: string}> = [
    {hint: 'MIDI pitch bend changes the frequency', key: 'enablePitchbend', label: 'Bend'},
    {hint: 'The coil plays the note louder or quieter depending on the MIDI pan', key: 'enableStereo', label: 'Stereo'},
    {hint: 'MIDI volume (CC7) and velocity change the volume', key: 'enableVolume', label: 'Volume'},
    {hint: 'The damper pedal lowers the volume (to 60 %)', key: 'enableDamper', label: 'Damper'},
];

function NoteInput(props: {value: number, min: number, max: number, label: string, onChange: (v: number) => any}) {
    return <span className={'tt-vrl-note'}>
        <input
            type={'number'}
            className={'form-control form-control-sm'}
            aria-label={props.label}
            min={props.min}
            max={props.max}
            value={props.value}
            onChange={(ev) => {
                const v = Number(ev.target.value);
                if (Number.isFinite(v)) {
                    props.onChange(Math.max(props.min, Math.min(props.max, Math.round(v))));
                }
            }}
        />
        <span className={'tt-vrl-note-name'}>{noteName(props.value)}</span>
    </span>;
}

function FrequencyCell(props: {options: MapOptions, update: (patch: Partial<MapOptions>) => any}) {
    const freq = props.options.noteFrequency;
    const mode = freq.type === 'fixed' ? 'fixed' : freq.midiNotes === 0 ? 'note' : 'offset';
    return <span className={'tt-vrl-freq'}>
        <Hint hint={'Which frequency the notes in this range play'}>
            <select
                className={'form-select form-select-sm'}
                aria-label={'Frequency'}
                value={mode}
                onChange={(ev) => props.update({noteFrequency: ev.target.value === 'fixed' ?
                    {frequencyHz: 100, type: 'fixed'} :
                    {midiNotes: ev.target.value === 'offset' ? 12 : 0, type: 'offset'}})}
            >
                <option value={'note'}>Note</option>
                <option value={'offset'}>Note shifted</option>
                <option value={'fixed'}>Fixed</option>
            </select>
        </Hint>
        {freq.type === 'offset' && mode === 'offset' && <span className={'tt-vi-number'}>
            <input className={'form-control form-control-sm'} type={'number'} step={1} aria-label={'Semitones'}
                value={freq.midiNotes}
                onChange={(ev) => props.update({noteFrequency: {midiNotes: Number(ev.target.value), type: 'offset'}})}/>
            <span className={'tt-unit'}>st</span>
        </span>}
        {freq.type === 'fixed' && <span className={'tt-vi-number'}>
            <input className={'form-control form-control-sm'} type={'number'} step={1} aria-label={'Frequency in Hz'}
                value={freq.frequencyHz}
                onChange={(ev) => props.update({noteFrequency: {frequencyHz: Number(ev.target.value), type: 'fixed'}})}/>
            <span className={'tt-unit'}>Hz</span>
        </span>}
    </span>;
}

/**
 * Every note range of the program with all its options (docs 04, "Note range"). Ranges that overlap another range are
 * marked red. Can be collapsed; the range bar above stays.
 */
export function RangeList(props: RangeListProps) {
    const [open, setOpen] = useStoredState('tt.vms.rangeListOpen', true);
    const collisions = rangeCollisions(props.program);
    const colliding = new Set(collisions.flat());
    const partners = (i: number) => collisions.filter((c) => c.includes(i)).map(([a, b]) => (a === i ? b : a) + 1);
    const maps = props.program.maps;
    return <div className={'tt-vrl'}>
        <button type={'button'} className={'tt-vrl-head'} aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? 'chevron-down' : 'chevron-right'}/>
            <span className={'tt-panel-title'}>Note ranges</span>
            <span className={'tt-muted-note'}>{maps.length}</span>
            {colliding.size > 0 && <span className={'tt-vrl-warn'}>
                <Icon name={'exclamation-triangle-fill'}/> {collisions.length} overlap{collisions.length > 1 ? 's' : ''}
            </span>}
        </button>
        {open && maps.length > 0 && <div className={'tt-vrl-table'} role={'table'}>
            <div className={'tt-vrl-row tt-vrl-header'} role={'row'}>
                <span>#</span>
                <span>From</span>
                <span>To</span>
                <span>Frequency</span>
                <Hint hint={'Ontime scaler: the volume of notes in this range, in % of the note volume'}>
                    <span>Volume</span>
                </Hint>
                <span>Options</span>
                <span>Blocks</span>
            </div>
            {maps.map((map: BlockMap, i) => {
                const o = map.options;
                const update = (patch: Partial<MapOptions>) => props.update(i, patch);
                const bad = colliding.has(i);
                return <fieldset
                    key={i}
                    role={'row'}
                    disabled={props.readOnly}
                    className={'tt-vrl-row' + (i === props.selected ? ' tt-vrl-selected' : '') + (bad ? ' tt-vrl-bad' : '')}
                    onPointerDown={() => i !== props.selected && props.select(i)}
                    title={bad ? `Overlaps range ${partners(i).join(', ')}: notes in both play two voices at once` :
                        undefined}
                >
                    <span className={'tt-vrl-index'}>{i + 1}</span>
                    <NoteInput value={o.startNote} min={0} max={127} label={'First note'}
                        onChange={(v) => update({startNote: v})}/>
                    <NoteInput value={o.endNote} min={0} max={127} label={'Last note'}
                        onChange={(v) => update({endNote: v})}/>
                    <FrequencyCell options={o} update={update}/>
                    <span className={'tt-vi-number'}>
                        <input className={'form-control form-control-sm'} type={'number'} min={0} max={100} step={1}
                            aria-label={'Volume'} value={Math.round(o.volumeScale * 100)}
                            onChange={(ev) => update({volumeScale: Math.min(1, Math.max(0, Number(ev.target.value) / 100))})}/>
                        <span className={'tt-unit'}>%</span>
                    </span>
                    <span className={'tt-vrl-flags'}>
                        {FLAGS.map((flag) => <Hint key={flag.key} hint={flag.hint}>
                            <label className={'tt-check-label'}>
                                <input type={'checkbox'} className={'form-check-input'} checked={!!o[flag.key]}
                                    onChange={() => update({[flag.key]: !o[flag.key]})}/>
                                {flag.label}
                            </label>
                        </Hint>)}
                    </span>
                    <span className={'tt-vrl-blocks'}>{map.blocks.length}</span>
                </fieldset>;
            })}
        </div>}
    </div>;
}
