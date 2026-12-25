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
import {changeBlockType, MIN_PERIOD_MS, setSustain} from "../../../common/vms/VMSOperations";
import {isDelay, isInstantJump} from "../../../common/vms/VMSDelays";
import {
    describeBlock,
    formatDisplay,
    isMidiCC,
    MODULATION_INFO,
    sineFrequencyText,
    sourceInfo,
    sourceName,
    targetInfo,
    UnitInfo,
} from "../../../common/vms/VMSUnits";
import {BlockRole} from "../../../common/vms/VMSValidation";
import {AmbiguousValue, getConstantScale} from "../../../common/vms/LegacyVMSParser";
import {fitRange, isMappedVariable, RANGE_MAX, RANGE_MIN, rangeFactor} from "../../../common/vms/VMSRanges";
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

type VariableKind = 'helper' | 'cc' | 'frequency' | 'direct';

/**
 * How the firmware reads a variable (VMS.c, VMS_getParam):
 * - helper values (circ1..4): as they are if range start = end, else 0..1 is mapped to start..end
 * - CC 5 and CC 102..119: 0..127 is mapped to start..end
 * - the current frequency: 0..10 kHz is mapped to start..start + (end - start) / 2
 * - anything else: as it is, the range is ignored
 * A mapped result is a raw firmware number (not scaled like a constant) times the range scale (×1, ×1000, ×10000):
 * the editor shows and takes the ends in the field's own unit and picks the scale (VMSRanges.fitRange).
 */
function variableKind(value: KnownValue): VariableKind {
    if (value >= KnownValue.circ1 && value <= KnownValue.circ4) {
        return 'helper';
    } else if (isMidiCC(value)) {
        return 'cc';
    } else if (value === KnownValue.freqCurrent) {
        return 'frequency';
    }
    return 'direct';
}

const variableLabel = sourceName;

// Helper values are stored like target values: 1 is 1,000,000 in the firmware (getConstantScale of a target)
const HELPER_SCALE = 1e6;

/** A slider for a constant: maps the displayed number to 0..1 and back */
export interface SliderScale {
    toPosition: (display: number) => number;
    fromPosition: (position: number) => number;
}

const SLIDER_STEPS = 1000;

export function linearSlider(min: number, max: number): SliderScale {
    return {
        fromPosition: (p) => min + p * (max - min),
        toPosition: (d) => (d - min) / (max - min),
    };
}

// Exponential waveforms: what matters is how far the factor is from 1 (0.9 is common, 0.5 rare), so the slider is
// logarithmic in that distance: from 0.001 to 0.5 away from 1
const LOG_MIN_EXP = -3;
const LOG_SPAN = Math.log10(0.5) - LOG_MIN_EXP;

/** "Remaining difference per period": 0.5 .. 0.999 */
const REMAINING_SLIDER: SliderScale = {
    fromPosition: (p) => 1 - Math.pow(10, LOG_MIN_EXP + (1 - p) * LOG_SPAN),
    toPosition: (d) => 1 - (Math.log10(Math.max(1e-3, Math.min(0.5, 1 - d))) - LOG_MIN_EXP) / LOG_SPAN,
};

/** "Factor per period": 0.5 .. 1 .. 1.5, the middle is 1 (no change) */
const FACTOR_SLIDER: SliderScale = {
    fromPosition: (p) => {
        const side = p * 2 - 1;
        if (Math.abs(side) < 0.5 / SLIDER_STEPS) {
            return 1;
        }
        const distance = Math.pow(10, LOG_MIN_EXP + Math.abs(side) * LOG_SPAN);
        return side < 0 ? 1 - distance : 1 + distance;
    },
    toPosition: (d) => {
        if (d === 1) {
            return 0.5;
        }
        const distance = Math.max(1e-3, Math.min(0.5, Math.abs(d - 1)));
        const side = (Math.log10(distance) - LOG_MIN_EXP) / LOG_SPAN;
        return (1 + (d < 1 ? -side : side)) / 2;
    },
};

/** A slider for a value of this unit where one makes sense (percentages, the HyperVoice phase) */
function sliderForUnit(info: UnitInfo): SliderScale | undefined {
    if (info.unit === '%') {
        return linearSlider(0, 100);
    } else if (info.unit === '°') {
        return linearSlider(0, 360);
    }
    return undefined;
}

/** A constant in display units, or "take from a variable" */
function ValueField(props: {label: string, help: string, value: ConstantOrValue, info: UnitInfo,
    // A slider next to the number (constants only)
    slider?: SliderScale,
    // Firmware units per model unit of a constant here (getConstantScale): turns a mapped (raw) result into units
    scale: number,
    onChange: (v: ConstantOrValue) => any, readOnly: boolean}) {
    const {value, info, scale} = props;
    const fromVariable = value.type === 'value';
    const variableRow = () => {
        if (value.type !== 'value') {
            return null;
        }
        const kind = variableKind(value.value);
        const direct = kind === 'direct' || (kind === 'helper' && value.rangeStart === value.rangeEnd);
        const factor = rangeFactor(value);
        // One step of the range in the target's unit, with enough decimals to not show 0 (count: 0.01)
        // (a HyperVoice count is shown rounded down to whole numbers: its step is shown as it is)
        const stepInfo = info.toDisplay(factor / scale) === 0 ? {...info, toDisplay: (m: number) => m} : info;
        const stepShown = stepInfo.toDisplay(factor / scale);
        const stepText = formatDisplay({...stepInfo, decimals: stepShown > 0 && stepShown < 1 ?
            Math.max(info.decimals, Math.ceil(-Math.log10(stepShown))) : info.decimals}, factor / scale);
        // The value at the low and the high end of the source (0 / 0 Hz / CC 0 and 1 / 10 kHz / CC 127), firmware units
        const lowRaw = value.rangeStart * factor;
        const highRaw = (kind === 'frequency' ? value.rangeStart + (value.rangeEnd - value.rangeStart) / 2 :
            value.rangeEnd) * factor;
        const toRaw = (display: number) => info.fromDisplay(display) * scale;
        const toDisplay = (raw: number) => +info.toDisplay(raw / scale).toFixed(6);
        // New ends in firmware units: range start, end and scale for them
        const setEnds = (low: number, high: number, k: VariableKind = kind, base = value) => {
            const fitted = fitRange(low, k === 'frequency' ? 2 * high - low : high);
            if (k === 'helper' && fitted.rangeStart === fitted.rangeEnd) {
                // Equal ends would mean "use the helper value as it is"
                fitted.rangeEnd += 1;
            }
            const {rangeScale, ...rest} = base;
            props.onChange({...rest, rangeEnd: fitted.rangeEnd, rangeStart: fitted.rangeStart,
                ...(fitted.rangeScale ? {rangeScale: fitted.rangeScale} : {})});
        };
        // A new range goes from 0 to 1 of the field's unit (e.g. 0 to 100 %)
        const defaultHigh = scale >= 1000 ? scale : 127;
        const unmapped = (k: KnownValue) => {
            const {rangeScale, ...rest} = value;
            return {...rest, rangeEnd: 0, rangeStart: 0, value: k};
        };
        const pick = (k: KnownValue) => {
            const newKind = variableKind(k);
            if (newKind === 'cc' || newKind === 'frequency') {
                // CCs and the frequency need a range: keep the current one, else 0 to 1
                const mapped = isMappedVariable(value);
                setEnds(mapped ? lowRaw : 0, mapped ? highRaw : defaultHigh, newKind, {...value, value: k});
            } else {
                // Helper values and other values start as "use as it is"
                props.onChange(unmapped(k));
            }
        };
        const setMode = (mapped: boolean) => mapped ? setEnds(0, defaultHigh) : props.onChange(unmapped(value.value));
        const input = kind === 'cc' ? ['CC 0', 'CC 127'] : kind === 'frequency' ? ['0 Hz', '10 kHz'] : ['0', '1'];
        // At the limits of the biggest scale: probably cut when it was entered
        const atLimit = value.rangeScale === 2 &&
            [value.rangeStart, value.rangeEnd].some((v) => v <= RANGE_MIN || v >= RANGE_MAX);
        // A helper value h used as it is arrives here as h × 1,000,000 firmware units
        const helperExample = formatDisplay(info, 1.5 * HELPER_SCALE / scale);
        const helperScaleNote = scale !== HELPER_SCALE ? ' Helper values are stored like targets (1 = 100 %), so ' +
            (scale === 1e3 ? 'a factor here needs the helper set to factor ÷ 1000.' :
                `a value here needs the helper set to value ÷ ${(HELPER_SCALE / scale).toLocaleString('en')}.`) : '';
        const source = sourceInfo(value.value);
        const directNote = kind === 'helper' ?
            `${variableLabel(value.value)} is used as it is: 1.5 there gives ${helperExample} here.${helperScaleNote}` :
            source && source.exampleRaw !== 0 ?
                `${variableLabel(value.value)} is used as it is: ${source.exampleText} gives ` +
                `${formatDisplay(info, source.exampleRaw / scale)} here.` :
                source ? `${variableLabel(value.value)} is always 0 (an old value the UD3 never sets; for ` +
                    `portamento use ${variableLabel(KnownValue.portamentoSpeed)} or MIDI CC 5).` :
                    `${variableLabel(value.value)} is used as it is.`;
        return <div className={'tt-vi-variable-row'}>
            <select
                className={'form-select form-select-sm'}
                aria-label={'Variable'}
                value={value.value}
                disabled={props.readOnly}
                onChange={(ev) => pick(Number(ev.target.value))}
            >
                <optgroup label={'Helper values'}>
                    {[KnownValue.circ1, KnownValue.circ2, KnownValue.circ3, KnownValue.circ4].map((k) =>
                        <option key={k} value={k}>{variableLabel(k)}</option>)}
                </optgroup>
                <optgroup label={'MIDI controllers'}>
                    {/* CC 5 first, then by number */}
                    {[KnownValue.CC_5, ...KNOWN_VALUES.filter((k) => k !== KnownValue.CC_5 && variableKind(k) === 'cc')]
                        .map((k) => <option key={k} value={k}>{variableLabel(k)}</option>)}
                </optgroup>
                <optgroup label={'Values of the note'}>
                    {KNOWN_VALUES.filter((k) => variableKind(k) === 'direct' || variableKind(k) === 'frequency')
                        .map((k) => <option key={k} value={k}>{variableLabel(k)}</option>)}
                </optgroup>
            </select>
            {kind === 'helper' && <span className={'tt-seg tt-vi-mode'} role={'group'} aria-label={'How it is used'}>
                <Hint hint={'The helper value is used exactly as it is: a helper value of 1.5 gives ' +
                    helperExample + ' here.' + helperScaleNote}>
                    <button type={'button'} disabled={props.readOnly} aria-pressed={direct}
                        className={'tt-seg-btn' + (direct ? ' tt-seg-btn-on' : '')}
                        onClick={() => setMode(false)}>As it is</button>
                </Hint>
                <Hint hint={'A helper value from 0 to 1 is spread over a range: you set what 0 and what 1 give here'}>
                    <button type={'button'} disabled={props.readOnly} aria-pressed={!direct}
                        className={'tt-seg-btn' + (!direct ? ' tt-seg-btn-on' : '')}
                        onClick={() => setMode(true)}>0…1 to a range</button>
                </Hint>
            </span>}
            {direct ? <div className={'tt-note'}>{directNote}</div> : <>
                <Hint hint={`What ${variableLabel(value.value)} gives here at its two ends, in ${info.unit ?
                    `this value's unit (${info.unit})` : 'this value\'s unit'}. In between it changes in a straight ` +
                    'line. Teslaterm stores the range in the UD3\'s whole-number format and picks its resolution ' +
                    'automatically.'}>
                    <span className={'tt-vi-range'}>
                        <span className={'tt-vi-range-pair'}>
                            <span className={'tt-vi-range-end'}>{input[0]} →</span>
                            <NumberField label={`Value at ${input[0]}`} value={toDisplay(lowRaw)} unit={info.unit}
                                disabled={props.readOnly} onCommit={(v) => setEnds(toRaw(v), highRaw)}/>
                        </span>
                        <span className={'tt-vi-range-pair'}>
                            <span className={'tt-vi-range-end'}>{input[1]} →</span>
                            <NumberField label={`Value at ${input[1]}`} value={toDisplay(highRaw)} unit={info.unit}
                                disabled={props.readOnly} onCommit={(v) => setEnds(lowRaw, toRaw(v))}/>
                        </span>
                    </span>
                </Hint>
                {factor > 1 && <Hint hint={'The UD3 stores a range as whole numbers from -2048 to 2047 times ' +
                    `1, 1000 or 10000. This one uses ×${factor.toLocaleString('en')}, so it moves in steps of ` +
                    `${stepText}. UD3 firmware without range scales (older than ` +
                    'December 2026) only gets the first 2047 units of it: Teslaterm tells you when it sends such a ' +
                    'range to a coil.'}>
                    <div className={'tt-note'}>
                        Steps of {stepText} (needs a current UD3 firmware)
                    </div>
                </Hint>}
                {atLimit && <div className={'tt-vi-warning'}>
                    <Icon name={'exclamation-triangle'}/> A range reaches at most
                    ±{formatDisplay(info, RANGE_MAX * 10000 / scale)} here: the value was cut to that.
                </div>}
            </>}
        </div>;
    };
    return <div className={'tt-vi-field'}>
        <div className={'tt-vi-field-head'}>
            <Hint hint={props.help}><span className={'tt-field-label'}>{props.label}</span></Hint>
            <Hint hint={'Instead of a fixed number: a helper value (set by another block), a MIDI controller or a ' +
                'value of the note'}>
                <label className={'tt-vi-variable'}>
                    <input
                        type={'checkbox'}
                        className={'form-check-input'}
                        checked={fromVariable}
                        disabled={props.readOnly}
                        onChange={() => props.onChange(fromVariable ? {type: 'constant', value: 0} :
                            {rangeEnd: 0, rangeStart: 0, type: 'value', value: KnownValue.circ1})}
                    /> take from a variable
                </label>
            </Hint>
        </div>
        {value.type === 'constant' ?
            <div className={'tt-vi-constant'}>
                {props.slider && <input
                    type={'range'}
                    className={'form-range tt-vi-slider'}
                    aria-label={props.label}
                    min={0}
                    max={SLIDER_STEPS}
                    step={1}
                    disabled={props.readOnly}
                    value={Math.round(Math.max(0, Math.min(1,
                        props.slider.toPosition(info.toDisplay(value.value)))) * SLIDER_STEPS)}
                    onChange={(ev) => {
                        const display = props.slider.fromPosition(Number(ev.target.value) / SLIDER_STEPS);
                        // Rounded to what the field shows
                        const rounded = +display.toFixed(info.decimals);
                        props.onChange({type: 'constant', value: info.fromDisplay(rounded)});
                    }}
                />}
                <NumberField
                    label={props.label}
                    value={+info.toDisplay(value.value).toFixed(6)}
                    unit={info.unit}
                    disabled={props.readOnly}
                    onCommit={(v) => props.onChange({type: 'constant', value: info.fromDisplay(v)})}
                />
            </div> :
            variableRow()}
    </div>;
}

function ModulationFields(props: {block: Block, update: (patch: Partial<Block>) => any, readOnly: boolean}) {
    const {block} = props;
    const info = targetInfo(block.target);
    const set = (modulation: Modulation) => props.update({modulation});
    const m = block.modulation;
    switch (m.type) {
        case ModulationType.step:
        case ModulationType.delay:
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
                slider={m.type === ModulationType.exp ? FACTOR_SLIDER : REMAINING_SLIDER}
                scale={getConstantScale(AmbiguousValue.param1, m.type)}
                readOnly={props.readOnly}
                onChange={(growthFactor) => set({...m, growthFactor})}
            />;
        case ModulationType.linear:
            return <ValueField
                label={'Step per period'}
                help={'Added every period; negative to fall'}
                value={m.slope}
                info={info}
                scale={getConstantScale(AmbiguousValue.param1, m.type)}
                readOnly={props.readOnly}
                onChange={(slope) => set({...m, slope})}
            />;
        case ModulationType.sine:
            return <>
                <ValueField label={'Amplitude'} help={'How far the value swings up and down'} value={m.scale}
                    info={info} slider={sliderForUnit(info)} scale={getConstantScale(AmbiguousValue.param1, m.type)}
                    readOnly={props.readOnly} onChange={(scale) => set({...m, scale})}/>
                <ValueField label={'Centre'} help={'The value it swings around'} value={m.offset}
                    info={info} slider={sliderForUnit(info)} scale={getConstantScale(AmbiguousValue.param2, m.type)}
                    readOnly={props.readOnly} onChange={(offset) => set({...m, offset})}/>
                <ValueField
                    label={'Speed (steps per period)'}
                    help={'One full swing takes about 510 steps (rounded up to whole periods). Resulting rate: ' +
                        sineFrequencyText(m, block.periodMS)}
                    value={m.timeIncrement}
                    info={{...UNITLESS, decimals: 0, unit: ''}}
                    scale={getConstantScale(AmbiguousValue.param3, m.type)}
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
                block the box touches, right to left: only blocks fully inside). Right-click opens a menu (add a
                block there, delete the selection); right-drag moves the view, the wheel zooms. "Arrange" lays the
                blocks out automatically. Hover a block and drag from its right dot to connect what happens next, or
                from its bottom dot to choose what happens when the key is released; drag from the "Note on" dot to
                choose the first block.
            </div>
        </div>;
    }
    if (selection.kind === 'connection') {
        return <div className={'tt-vi'}>
            <div className={'tt-vi-title'}>Connection</div>
            <div className={'tt-note'}>
                {selection.type === 'next' ?
                    (isDelay(map.blocks.find((b) => b.uid === selection.from) ?? {} as Block) ?
                        `When block #${selection.from} has waited its time, block #${selection.to} starts.` :
                        `When block #${selection.from} reaches its target, block #${selection.to} starts.`) :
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
    const delay = isDelay(block);
    const instantJump = isInstantJump(block);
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
            <label className={'tt-field-label'} htmlFor={'tt-vi-type'}>Type</label>
            <select
                id={'tt-vi-type'}
                className={'form-select form-select-sm'}
                value={block.modulation.type}
                title={MODULATION_INFO[block.modulation.type].help}
                onChange={(ev) => update(changeBlockType(block, Number(ev.target.value)))}
            >
                {[ModulationType.step, ModulationType.exp, ModulationType.exp_inverse, ModulationType.linear,
                    ModulationType.sine, ModulationType.delay].map((t) =>
                    <option key={t} value={t}>{MODULATION_INFO[t].name}</option>)}
            </select>
            <div className={'tt-note'}>{MODULATION_INFO[block.modulation.type].help}</div>
            {delay && <div className={'tt-vi-field'}>
                <Hint hint={'How long the block waits before it starts its next blocks, in whole milliseconds. ' +
                    'Releasing the key during the wait starts its off block instead.'}>
                    <span className={'tt-field-label'}>Waits</span>
                </Hint>
                <NumberField label={'Waits'} value={block.periodMS} unit={'ms'} step={1} min={1}
                    onCommit={(v) => update({periodMS: Math.max(1, Math.round(v))})}/>
            </div>}
            {!delay && <>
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
                    slider={sliderForUnit(info)}
                    scale={getConstantScale(AmbiguousValue.targetFactor, block.modulation.type)}
                    readOnly={props.readOnly}
                    onChange={(targetFactor) => update({targetFactor})}
                />}
                <ModulationFields block={block} update={update} readOnly={props.readOnly}/>
                {instantJump ? <Hint hint={'A Jump sets its value the moment it starts and then starts its ' +
                    'next blocks, so it has no period. To wait first, put a Delay block in front of it. (As a ' +
                    'sustain block a Jump sets its value again every period.)'}>
                    <div className={'tt-note'}>A jump happens at once. Use a Delay block to wait.</div>
                </Hint> : <details className={'tt-vi-more'}>
                    <summary>
                        Timing: {block.modulation.type === ModulationType.step ? 'sets the value again' : 'updates'}
                        {' '}every {block.periodMS} ms
                    </summary>
                    <div className={'tt-vi-field'}>
                        <Hint hint={block.modulation.type === ModulationType.step ?
                            'How often the sustain Jump sets its value again while the key is held. Matters when ' +
                            'the value comes from a variable, e.g. a MIDI controller: that is how often it follows ' +
                            'it.' :
                            'How often the block updates the value. Rarely needs changing: the speed is usually ' +
                            'set with the values above.'}>
                            <span className={'tt-field-label'}>Period</span>
                        </Hint>
                        <NumberField label={'Period'} value={block.periodMS} unit={'ms'} step={1}
                            min={MIN_PERIOD_MS}
                            onCommit={(v) => update({periodMS: Math.max(MIN_PERIOD_MS, Math.round(v))})}/>
                    </div>
                </details>}
            </>}
            {!delay && <label className={'tt-check-row' + (role === 'inverted' ? ' tt-disabled' : '')}>
                <input type={'checkbox'} className={'form-check-input'} checked={!!block.persistent && role !== 'inverted'}
                    disabled={role === 'inverted'}
                    onChange={() => update(setSustain(block, !block.persistent))}/>
                <Hint hint={role === 'inverted' ?
                    'Release blocks cannot sustain: the key is already released, so nothing would end them.' :
                    'Sustain: the block keeps running after reaching its target, until the key is released. ' +
                    'So it has no next blocks (they would never start). Without a sustain block at the end, a note ' +
                    'whose blocks have all finished can get stuck.'}>
                    <span>Sustain: hold until the key is released</span>
                </Hint>
            </label>}
            <div className={'tt-vi-actions'}>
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
