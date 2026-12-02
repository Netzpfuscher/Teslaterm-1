import React from "react";
import {
    AFFECTED_VALUES,
    AffectedValue,
    Block,
    BlockId,
    BlockMap,
    ConstantOrValue,
    KNOWN_VALUES,
    KnownValue,
    Modulation,
    ModulationType,
} from "../../../common/vms/VMS";
import {makeInitialModulation, MIN_PERIOD_MS} from "../../../common/vms/VMSOperations";
import {
    describeBlock,
    MODULATION_INFO,
    sineFrequencyText,
    targetInfo,
    UnitInfo,
} from "../../../common/vms/VMSUnits";
import {BlockRole} from "../../../common/vms/VMSValidation";
import {Hint, Icon} from "../../TTWidgets";
import {GraphSelection} from "./BlockGraph";
import {NumberField} from "./NumberField";

const ROLE_TEXT: {[role in BlockRole]: [string, string]} = {
    both: ['Error', 'Runs both while the key is held and after release. Split it into two blocks.'],
    inverted: ['Release', 'Starts when the key is released (reached through an off output).'],
    normal: ['Normal', 'Runs while the key is held.'],
    start: ['Start', 'First block of this note range: starts when a key is pressed.'],
    unconnected: ['Not connected', 'Nothing leads here, so this block never runs.'],
};

const UNITLESS: UnitInfo = {
    decimals: 3, fromDisplay: (d) => d, help: '', name: '', toDisplay: (m) => m, unit: '×',
};

/** A constant in display units, or "take from a variable" (another value, rescaled to a range) */
function ValueField(props: {label: string, help: string, value: ConstantOrValue, info: UnitInfo,
    onChange: (v: ConstantOrValue) => any, readOnly: boolean}) {
    const {value, info} = props;
    const fromVariable = value.type === 'value';
    return <div className={'tt-vi-field'}>
        <div className={'tt-vi-field-head'}>
            <Hint hint={props.help}><span className={'tt-field-label'}>{props.label}</span></Hint>
            <label className={'tt-vi-variable'}>
                <input
                    type={'checkbox'}
                    className={'form-check-input'}
                    checked={fromVariable}
                    disabled={props.readOnly}
                    onChange={() => props.onChange(fromVariable ? {type: 'constant', value: 0} :
                        {rangeEnd: 100, rangeStart: 0, type: 'value', value: KnownValue.CC_102})}
                /> take from a variable
            </label>
        </div>
        {value.type === 'constant' ?
            <NumberField
                label={props.label}
                value={+info.toDisplay(value.value).toFixed(6)}
                unit={info.unit}
                disabled={props.readOnly}
                onCommit={(v) => props.onChange({type: 'constant', value: info.fromDisplay(v)})}
            /> :
            <div className={'tt-vi-variable-row'}>
                <select
                    className={'form-select form-select-sm'}
                    aria-label={'Variable'}
                    value={value.value}
                    disabled={props.readOnly}
                    onChange={(ev) => props.onChange({...value, value: Number(ev.target.value)})}
                >
                    {KNOWN_VALUES.map((k) => <option key={k} value={k}>{targetInfo(k).name}</option>)}
                </select>
                <Hint hint={'The variable is rescaled to this range (firmware: 12-bit range start and end)'}>
                    <span className={'tt-vi-range'}>
                        <NumberField label={'Range start'} value={value.rangeStart} step={1} disabled={props.readOnly}
                            onCommit={(v) => props.onChange({...value, rangeStart: Math.round(v)})}/>
                        …
                        <NumberField label={'Range end'} value={value.rangeEnd} step={1} disabled={props.readOnly}
                            onCommit={(v) => props.onChange({...value, rangeEnd: Math.round(v)})}/>
                    </span>
                </Hint>
            </div>}
    </div>;
}

function ModulationFields(props: {block: Block, update: (patch: Partial<Block>) => any, readOnly: boolean}) {
    const {block} = props;
    const info = targetInfo(block.target);
    const set = (modulation: Modulation) => props.update({modulation});
    const m = block.modulation;
    switch (m.type) {
        case ModulationType.step:
            return null;
        case ModulationType.exp:
        case ModulationType.exp_inverse:
            return <ValueField
                label={m.type === ModulationType.exp ? 'Factor per period' : 'Remaining difference per period'}
                help={m.type === ModulationType.exp ?
                    'The value is multiplied by this every period: above 1 it rises, below 1 it falls' :
                    'The difference to the target is multiplied by this every period (below 1 to get closer)'}
                value={m.growthFactor}
                info={UNITLESS}
                readOnly={props.readOnly}
                onChange={(growthFactor) => set({...m, growthFactor})}
            />;
        case ModulationType.linear:
            return <ValueField
                label={'Step per period'}
                help={'Added every period; negative to fall'}
                value={m.slope}
                info={info}
                readOnly={props.readOnly}
                onChange={(slope) => set({...m, slope})}
            />;
        case ModulationType.sine:
            return <>
                <ValueField label={'Amplitude'} help={'How far the value swings up and down'} value={m.scale}
                    info={info} readOnly={props.readOnly} onChange={(scale) => set({...m, scale})}/>
                <ValueField label={'Centre'} help={'The value it swings around'} value={m.offset}
                    info={info} readOnly={props.readOnly} onChange={(offset) => set({...m, offset})}/>
                <ValueField
                    label={'Speed (steps per period)'}
                    help={'One full swing takes 510 steps. Resulting rate: ' + sineFrequencyText(m, block.periodMS)}
                    value={m.timeIncrement}
                    info={{...UNITLESS, decimals: 0, unit: ''}}
                    readOnly={props.readOnly}
                    onChange={(timeIncrement) => set({...m, timeIncrement})}
                />
                <div className={'tt-note'}>Rate: {sineFrequencyText(m, block.periodMS)}</div>
            </>;
    }
}

export interface InspectorProps {
    map: BlockMap;
    roles: Map<BlockId, BlockRole>;
    selection: GraphSelection;
    readOnly: boolean;
    updateBlock: (id: BlockId, patch: Partial<Block>) => any;
    setStart: (id: BlockId) => any;
    removeConnection: (from: BlockId, type: 'next' | 'off', to: BlockId) => any;
    connect: (from: BlockId, type: 'next' | 'off', to: BlockId) => any;
    deleteBlocks: (ids: BlockId[]) => any;
    // Copies of the blocks, without their connections
    duplicate: (ids: BlockId[]) => any;
}

export function Inspector(props: InspectorProps) {
    const {selection, map} = props;
    if (!selection) {
        return <div className={'tt-vi'}>
            <div className={'tt-empty-note'}>
                Click a block or a connection to see its settings.<br/><br/>
                Drag a block to move it; drag on the empty grid to select several blocks (left to right: every
                block the box touches, right to left: only blocks fully inside). Right-drag moves the view, the
                wheel zooms. "Arrange" lays the blocks out automatically. Hover a block and drag from its right dot
                to connect what happens next, or from its bottom dot to choose what happens when the key is
                released; drag from the "Note on" dot to choose the first block.
            </div>
        </div>;
    }
    if (selection.kind === 'connection') {
        return <div className={'tt-vi'}>
            <div className={'tt-vi-title'}>Connection</div>
            <div className={'tt-note'}>
                {selection.type === 'next' ?
                    `When block #${selection.from} reaches its target, block #${selection.to} starts.` :
                    `When the key is released during block #${selection.from}, block #${selection.to} starts.`}
            </div>
            {!props.readOnly && <button
                type={'button'}
                className={'btn btn-outline-secondary btn-sm'}
                onClick={() => props.removeConnection(selection.from, selection.type, selection.to)}
            ><Icon name={'trash'}/> Delete connection</button>}
        </div>;
    }
    if (selection.kind === 'blocks') {
        return <div className={'tt-vi'}>
            <div className={'tt-vi-title'}>{selection.ids.length} blocks selected</div>
            <div className={'tt-note'}>
                Drag one of them to move all. Shift+click adds or removes a block; Ctrl+C / Ctrl+V copies them
                (without their connections).
            </div>
            {!props.readOnly && <div className={'tt-vi-actions'}>
                <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                    onClick={() => props.duplicate(selection.ids)}><Icon name={'copy'}/> Duplicate</button>
                <button type={'button'} className={'btn tt-btn-outline-danger btn-sm'}
                    onClick={() => props.deleteBlocks(selection.ids)}><Icon name={'trash'}/> Delete blocks</button>
            </div>}
        </div>;
    }
    const block = map.blocks.find((b) => b.uid === selection.id);
    if (!block) {
        return <div className={'tt-vi'}/>;
    }
    const role = props.roles.get(block.uid) || 'unconnected';
    const update = (patch: Partial<Block>) => props.updateBlock(block.uid, patch);
    const info = targetInfo(block.target);
    const others = map.blocks.filter((b) => b.uid !== block.uid);
    return <div className={'tt-vi'}>
        <div className={'tt-vi-title'}>
            Block #{block.uid}
            <span className={'tt-vi-role tt-vi-role-' + role}>{ROLE_TEXT[role][0]}</span>
        </div>
        <div className={'tt-note'}>{ROLE_TEXT[role][1]}</div>
        <div className={'tt-vi-sentence'}>
            {describeBlock(block.target, block.modulation, block.targetFactor, block.periodMS)}
        </div>
        {/* Keyed by block: an edit still pending when another block is selected goes to this block */}
        <fieldset key={block.uid} disabled={props.readOnly} className={'tt-vi-fields'}>
            <label className={'tt-field-label'} htmlFor={'tt-vi-type'}>Waveform</label>
            <select
                id={'tt-vi-type'}
                className={'form-select form-select-sm'}
                value={block.modulation.type}
                title={MODULATION_INFO[block.modulation.type].help}
                onChange={(ev) => update({modulation: makeInitialModulation(Number(ev.target.value), block.modulation)})}
            >
                {[ModulationType.step, ModulationType.exp, ModulationType.exp_inverse, ModulationType.linear,
                    ModulationType.sine].map((t) => <option key={t} value={t}>{MODULATION_INFO[t].name}</option>)}
            </select>
            <div className={'tt-note'}>{MODULATION_INFO[block.modulation.type].help}</div>
            <label className={'tt-field-label'} htmlFor={'tt-vi-target'}>Changes</label>
            <select
                id={'tt-vi-target'}
                className={'form-select form-select-sm'}
                value={block.target}
                title={info.help}
                onChange={(ev) => update({target: Number(ev.target.value) as AffectedValue})}
            >
                {AFFECTED_VALUES.map((v) => <option key={v} value={v}>{targetInfo(v).name}</option>)}
            </select>
            {block.modulation.type !== ModulationType.sine && <ValueField
                label={block.modulation.type === ModulationType.step ? 'Jumps to' : 'Target'}
                help={'The block is done when the value reaches this. ' + info.help}
                value={block.targetFactor}
                info={info}
                readOnly={props.readOnly}
                onChange={(targetFactor) => update({targetFactor})}
            />}
            <ModulationFields block={block} update={update} readOnly={props.readOnly}/>
            <div className={'tt-vi-field'}>
                <Hint hint={'How often the block updates the value'}>
                    <span className={'tt-field-label'}>Period</span>
                </Hint>
                <NumberField label={'Period'} value={block.periodMS} unit={'ms'} step={1} min={MIN_PERIOD_MS}
                    onCommit={(v) => update({periodMS: Math.max(MIN_PERIOD_MS, Math.round(v))})}/>
            </div>
            <label className={'tt-check-row' + (role === 'inverted' ? ' tt-disabled' : '')}>
                <input type={'checkbox'} className={'form-check-input'} checked={!!block.persistent && role !== 'inverted'}
                    disabled={role === 'inverted'}
                    onChange={() => update({persistent: !block.persistent})}/>
                <Hint hint={role === 'inverted' ?
                    'Release blocks cannot sustain: the key is already released, so nothing would end them.' :
                    'Sustain: the block keeps running after reaching its target, until the key is released. ' +
                    'So it has no next blocks (they would never start). Without a sustain block at the end, a note ' +
                    'whose blocks have all finished can get stuck.'}>
                    <span>Sustain: hold until the key is released</span>
                </Hint>
            </label>
            <div className={'tt-field-label'}>Next blocks ({block.outputBlocks.length} of 4)</div>
            <div className={'tt-vi-links'}>
                {block.outputBlocks.length === 0 && <span className={'tt-note'}>None: the note keeps its last value.</span>}
                {block.outputBlocks.map((to) => <Hint key={to} hint={'Click to remove this connection'}>
                    <button type={'button'} className={'tt-chip-btn'}
                        onClick={() => props.removeConnection(block.uid, 'next', to)}>
                        #{to} <Icon name={'x'}/>
                    </button>
                </Hint>)}
            </div>
            {role !== 'inverted' && <>
                <label className={'tt-field-label'} htmlFor={'tt-vi-off'}>When the key is released</label>
                <select
                    id={'tt-vi-off'}
                    className={'form-select form-select-sm'}
                    value={block.offBlock ?? ''}
                    onChange={(ev) => ev.target.value === '' ?
                        block.offBlock !== undefined && props.removeConnection(block.uid, 'off', block.offBlock) :
                        props.connect(block.uid, 'off', Number(ev.target.value))}
                >
                    <option value={''}>Stop the note</option>
                    {others.map((b) => <option key={b.uid} value={b.uid}>Start block #{b.uid} ({targetInfo(b.target).name})</option>)}
                </select>
            </>}
            <div className={'tt-vi-actions'}>
                {role !== 'start' && <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                    onClick={() => props.setStart(block.uid)}>Use as start block</button>}
                <Hint hint={'An exact copy of this block, without its connections (Ctrl+D)'}>
                    <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                        onClick={() => props.duplicate([block.uid])}><Icon name={'copy'}/> Duplicate</button>
                </Hint>
                <button type={'button'} className={'btn tt-btn-outline-danger btn-sm'}
                    onClick={() => props.deleteBlocks([block.uid])}><Icon name={'trash'}/> Delete block</button>
            </div>
        </fieldset>
    </div>;
}

export function variableName(v: KnownValue) {
    return KnownValue[v];
}
