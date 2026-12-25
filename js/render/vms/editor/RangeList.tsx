import React from "react";
import {BlockMap, MapOptions, Program} from "../../../common/vms/VMS";
import {noteName} from "../../../common/vms/VMSUnits";
import {rangeCollisions} from "../../../common/vms/VMSValidation";
import {Hint, Icon, useStoredState} from "../../TTWidgets";
import {NumberField} from "./NumberField";

export interface RangeListProps {
    program: Program;
    selected: number;
    select: (index: number) => any;
    update: (index: number, patch: Partial<MapOptions>) => any;
    remove: (index: number) => any;
    readOnly: boolean;
    // Right-click on the list: on a range (its index; it is selected first) or elsewhere in the list
    openMenu?: (ev: React.MouseEvent, index: number | undefined) => any;
}

const FLAGS: Array<{key: keyof MapOptions, label: string, hint: string}> = [
    {hint: 'MIDI pitch bend changes the frequency', key: 'enablePitchbend', label: 'Bend'},
    {hint: 'The coil plays the note louder or quieter depending on the MIDI pan', key: 'enableStereo', label: 'Stereo'},
    {hint: 'MIDI volume (CC7) and velocity change the volume', key: 'enableVolume', label: 'Volume'},
    {hint: 'The damper pedal lowers the volume (to 60 %)', key: 'enableDamper', label: 'Damper'},
    {
        hint: 'Portamento: each new note glides from the pitch of the previous note on the same MIDI channel to its ' +
            'own. MIDI CC 5 (portamento time) sets how long: 0 = no glide, 127 = the coil\'s max glide time (300 ms ' +
            'unless changed in the UD3 settings, "Max glide time"). The first note on a ' +
            'channel doesn\'t glide. The UD3 adds its own glide, unless a block of this range changes "Portamento ' +
            '(glide)": then that block does the glide. Needs a UD3 firmware with portamento; older ones ignore it.',
        key: 'enablePortamento',
        label: 'Glide',
    },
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
        {freq.type === 'offset' && mode === 'offset' && <Hint hint={'Shifts every note by this many semitones (12 = ' +
            'one octave up). The shifted note must stay within the MIDI notes 1–123, else it is silent.'}>
            <span><NumberField label={'Semitones'} value={freq.midiNotes} unit={'st'}
                onCommit={(v) => props.update({noteFrequency: {midiNotes: Math.round(v), type: 'offset'}})}/></span>
        </Hint>}
        {freq.type === 'fixed' && <Hint hint={'Fixed frequency in whole Hz, 1 to 10000 (the UD3 plays nothing above ' +
            '10 kHz)'}>
            <span><NumberField label={'Frequency in Hz'} value={freq.frequencyHz} unit={'Hz'} min={1} max={10000}
                onCommit={(v) => props.update({noteFrequency: {
                    frequencyHz: Math.max(1, Math.min(10000, Math.round(v))), type: 'fixed',
                }})}/></span>
        </Hint>}
    </span>;
}

/**
 * Every note range of the program with all its options (docs 04, "Note range"), sorted by note. Ranges that overlap
 * another range are marked (that is allowed: such notes play one voice per range). Can be collapsed; the range bar
 * above stays.
 */
export function RangeList(props: RangeListProps) {
    const [open, setOpen] = useStoredState('tt.vms.rangeListOpen', true);
    const collisions = rangeCollisions(props.program);
    const colliding = new Set(collisions.flat());
    const partners = (i: number) => collisions.filter((c) => c.includes(i)).map(([a, b]) => (a === i ? b : a) + 1);
    const maps = props.program.maps;
    const onContextMenu = (ev: React.MouseEvent) => {
        // Text fields keep their own menu
        if (!props.openMenu || (ev.target as HTMLElement).closest('input, select, textarea')) {
            return;
        }
        const row = (ev.target as HTMLElement).closest<HTMLElement>('[data-range-index]');
        const index = row ? Number(row.dataset.rangeIndex) : undefined;
        if (index !== undefined && index !== props.selected) {
            props.select(index);
        }
        props.openMenu(ev, index);
    };
    return <div className={'tt-vrl'} onContextMenu={onContextMenu}>
        <button type={'button'} className={'tt-vrl-head'} aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? 'chevron-down' : 'chevron-right'}/>
            <span className={'tt-panel-title'}>Note ranges</span>
            <span className={'tt-muted-note'}>{maps.length}</span>
            {colliding.size > 0 && <Hint hint={'Overlapping ranges are allowed: a note in several ranges plays one voice ' +
                'per range'}>
                <span className={'tt-vrl-info'}>
                    <Icon name={'info-circle'}/> {collisions.length} overlap{collisions.length > 1 ? 's' : ''}
                </span>
            </Hint>}
        </button>
        {open && maps.length > 0 && <div className={'tt-vrl-table'} role={'table'}>
            <div className={'tt-vrl-row tt-vrl-header'} role={'row'}>
                <span>#</span>
                <span>From</span>
                <span>To</span>
                <span>Frequency</span>
                <Hint hint={'Volume of notes in this range: 100 % = full. Multiplied by MIDI volume and velocity (if ' +
                    'Volume is ticked) and by the pan (if Stereo is ticked).'}>
                    <span>Volume</span>
                </Hint>
                <span>Options</span>
                <span>Blocks</span>
                <span/>
            </div>
            {maps.map((map: BlockMap, i) => ({i, map}))
                .sort((a, b) => a.map.options.startNote - b.map.options.startNote ||
                    a.map.options.endNote - b.map.options.endNote || a.i - b.i)
                .map(({map, i}) => {
                const o = map.options;
                const update = (patch: Partial<MapOptions>) => props.update(i, patch);
                const bad = colliding.has(i);
                return <fieldset
                    key={i}
                    role={'row'}
                    data-range-index={i}
                    disabled={props.readOnly}
                    className={'tt-vrl-row' + (i === props.selected ? ' tt-vrl-selected' : '') +
                        (bad ? ' tt-vrl-overlap' : '')}
                    onPointerDown={() => i !== props.selected && props.select(i)}
                    title={bad ? `Overlaps range ${partners(i).join(', ')}: notes in both play one voice per range` :
                        undefined}
                >
                    <span className={'tt-vrl-index'}>{i + 1}</span>
                    <NoteInput value={o.startNote} min={0} max={127} label={'First note'}
                        onChange={(v) => update({startNote: v})}/>
                    <NoteInput value={o.endNote} min={0} max={127} label={'Last note'}
                        onChange={(v) => update({endNote: v})}/>
                    <FrequencyCell options={o} update={update}/>
                    <NumberField label={'Volume'} value={Math.round(o.volumeScale * 100)} unit={'%'} min={0} max={100}
                        onCommit={(v) => update({volumeScale: Math.min(1, Math.max(0, v / 100))})}/>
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
                    {!props.readOnly ? <Hint hint={'Delete this range and its blocks'}>
                        <button type={'button'} className={'tt-vrl-delete'} aria-label={`Delete range ${i + 1}`}
                            onPointerDown={(ev) => ev.stopPropagation()}
                            onClick={() => props.remove(i)}><Icon name={'trash'}/></button>
                    </Hint> : <span/>}
                </fieldset>;
            })}
        </div>}
    </div>;
}
