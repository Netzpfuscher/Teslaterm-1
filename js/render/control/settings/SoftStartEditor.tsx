import React, {useEffect} from "react";
import {Hint} from "../../TTWidgets";
import {editorNumber, EditorFrame, EditorProps, EditorSlider, EditorTools, hasOptions} from "./EditorParts";

/*
 * TR soft start of the UD3 (interrupter.c): a pulse starts with the lower current limit softstart_current and gets
 * its own limit after softstart_time. Pulses whose limit is at or below softstart_current are not changed.
 * softstart_current = 0 switches it off; the UD3 never uses more than max_tr_current. For coils whose sparks start in the wrong place when a pulse begins at
 * full power.
 */

const SOFT_START_OPTIONS = ['softstart_current', 'softstart_time'];

// The firmware's defaults (cli_common.c init_config): off, 50 µs
const SOFT_START_DEFAULTS = {softstart_current: '0', softstart_time: '50'};

// Switching it on without a level it had before: this share of the max primary current
export const SOFT_START_LEVEL_SHARE = 0.4;
// ... and a soft start time of this many cycles of the resonant frequency
export const SOFT_START_CYCLES = 3;

/** The soft start level to suggest for a max primary current [A] */
export function suggestedSoftStartCurrent(maxCurrent: number) {
    return Math.round(maxCurrent * SOFT_START_LEVEL_SHARE);
}

/** The soft start time [µs] to suggest for a resonant frequency [kHz] (start_freq is in kHz), within the UD3's range */
export function suggestedSoftStartTime(frequencyKHz: number, min: number, max: number): number | undefined {
    if (!(frequencyKHz > 0)) {
        return undefined;
    }
    return Math.min(max, Math.max(min, Math.round(SOFT_START_CYCLES * 1000 / frequencyKHz)));
}

/*
 * Off is a level of 0, so the level can't stay in the UD3 while it is off: the last level above 0 is remembered on
 * this computer, per UD3 (like the duty compressor's attack on older firmware).
 */
const LEVEL_STORE_PREFIX = 'tt-softstart-current:';

function rememberedLevel(coilKey: string) {
    try {
        const value = Number(localStorage.getItem(LEVEL_STORE_PREFIX + coilKey));
        return Number.isInteger(value) && value > 0 ? value : undefined;
    } catch {
        return undefined;
    }
}

function rememberLevel(coilKey: string, level: number) {
    try {
        localStorage.setItem(LEVEL_STORE_PREFIX + coilKey, String(level));
    } catch {
        // Then switching on uses the suggested level
    }
}

/** The current limit of a full-volume pulse over the time since its start */
function LimitChart(props: {level: number, time: number, maxCurrent: number, on: boolean}) {
    const {level, time, maxCurrent, on} = props;
    const width = 340;
    const height = 150;
    const left = 44;
    const bottom = 30;
    const plotW = width - left - 8;
    const plotH = height - bottom - 6;
    const topA = Math.max(1, maxCurrent) * 1.2;
    const topUs = Math.max(20, time * 3);
    const x = (us: number) => left + Math.min(1, us / topUs) * plotW;
    const y = (amps: number) => 6 + plotH - Math.min(1, amps / topA) * plotH;
    const start = on ? Math.min(level, maxCurrent) : maxCurrent;
    const allowed = [
        `${x(0)},${y(0)}`, `${x(0)},${y(start)}`, `${x(time)},${y(start)}`, `${x(time)},${y(maxCurrent)}`,
        `${x(topUs)},${y(maxCurrent)}`, `${x(topUs)},${y(0)}`,
    ];
    return <Hint hint={'The current limit of one pulse at full volume, over the time since the pulse started. The ' +
        'primary current builds up inside the orange area: it starts under the soft start current and may rise to ' +
        'the pulse\'s normal limit after the soft start time. The UD3 skips drive cycles while the current is at ' +
        'the limit.'}>
        <svg className={'tt-grid-chart' + (on ? '' : ' tt-grid-chart-off')} viewBox={`0 0 ${width} ${height}`}
            role={'img'} aria-label={'Current limit of a pulse over the time since its start'}>
            <rect x={left} y={6} width={plotW} height={plotH} className={'tt-limits-outside'}/>
            <polygon points={allowed.join(' ')} className={'tt-limits-allowed'}/>
            <line x1={left} x2={left + plotW} y1={y(maxCurrent)} y2={y(maxCurrent)} className={'tt-limits-line'}/>
            {on && <line x1={x(time)} x2={x(time)} y1={6} y2={6 + plotH} className={'tt-limits-line'}/>}
            <text x={left - 4} y={y(maxCurrent) + 3} textAnchor={'end'} className={'tt-stereo-axis'}>{maxCurrent}</text>
            {on && start < maxCurrent * 0.85 && start > maxCurrent * 0.1 &&
                <text x={left - 4} y={y(start) + 3} textAnchor={'end'} className={'tt-stereo-axis'}>{start}</text>}
            <text x={left - 4} y={y(0) + 3} textAnchor={'end'} className={'tt-stereo-axis'}>0</text>
            <text x={x(0)} y={height - 18} textAnchor={'middle'} className={'tt-stereo-axis'}>0</text>
            {on && <text x={x(time)} y={height - 18} textAnchor={'middle'} className={'tt-stereo-axis'}>{time}</text>}
            <text x={x(topUs)} y={height - 18} textAnchor={'end'} className={'tt-stereo-axis'}>{topUs}</text>
            <text x={left + plotW / 2} y={height - 4} textAnchor={'middle'} className={'tt-stereo-axis'}>
                Time since the pulse started in µs
            </text>
            <text x={10} y={6 + plotH / 2} textAnchor={'middle'} className={'tt-stereo-axis'}
                transform={`rotate(-90 10 ${6 + plotH / 2})`}>Current limit in A</text>
            <text x={x(topUs) - 3} y={y(maxCurrent) - 3} textAnchor={'end'} className={'tt-grid-label'}>
                max primary current
            </text>
            {on && start < maxCurrent && <text x={x(0) + 4} y={y(start) - 3} className={'tt-grid-label'}>
                soft start
            </text>}
        </svg>
    </Hint>;
}

/**
 * Visual editor of the TR soft start (Settings tab, section "Limits and protection", below the pulse limits): on/off,
 * the current limit a pulse starts with and for how long. Only for a UD3 that has the settings softstart_current and
 * softstart_time.
 */
export function SoftStartEditor(props: EditorProps) {
    const {state, store} = props;
    const level = editorNumber(store, 'softstart_current');
    useEffect(() => {
        if (level > 0) {
            rememberLevel(props.coilKey, level);
        }
    }, [level, props.coilKey]);
    if (!hasOptions(state, [...SOFT_START_OPTIONS, 'max_tr_current'])) {
        return null;
    }
    const range = (name: string) => state.options.find((o) => o.name === name);
    const time = editorNumber(store, 'softstart_time');
    const maxCurrent = editorNumber(store, 'max_tr_current');
    const frequency = hasOptions(state, ['start_freq']) ? editorNumber(store, 'start_freq') : 0;
    const on = level > 0;
    const remembered = rememberedLevel(props.coilKey);
    // Never above the max primary current (the UD3 would limit it to that)
    const switchOnLevel = Math.max(1, Math.min(maxCurrent, remembered ?? suggestedSoftStartCurrent(maxCurrent)));
    const minTime = range('softstart_time').min ?? 5;
    const maxTime = range('softstart_time').max ?? 10000;
    const suggestedTime = suggestedSoftStartTime(frequency, minTime, maxTime);
    const toggle = () => store.edit('softstart_current', on ? '0' : String(switchOnLevel));
    const switchHint = on ?
        'Off is a soft start current of 0. Teslaterm remembers the current on this computer, so switching it on ' +
        'again brings it back; the time is kept in the UD3 (UD3 setting "softstart_current")' :
        `Switching it on sets the soft start current to ${switchOnLevel} A (` +
        (remembered ? 'what it was before' : `${Math.round(SOFT_START_LEVEL_SHARE * 100)} % of the max primary ` +
            'current, a usual starting point') + '); not sent before you press Send (UD3 setting "softstart_current")';
    const cycles = frequency > 0 ? time * frequency / 1000 : undefined;
    const percent = maxCurrent > 0 ? level / maxCurrent * 100 : 0;
    return <EditorFrame
        head={<label className={'form-check form-switch tt-comp-switch'}>
            <input type={'checkbox'} className={'form-check-input'} checked={on} onChange={toggle}
                disabled={maxCurrent <= 0}/>
            <Hint hint={switchHint}>
                <span className={'form-check-label'}>Soft start {on ? 'on' : 'off'}</span>
            </Hint>
        </label>}
        tools={<EditorTools {...props} names={SOFT_START_OPTIONS} defaults={SOFT_START_DEFAULTS}
            defaultsText={'off, 50 µs'}/>}
        note={<>
            With soft start every pulse begins with a lower current limit and gets its normal limit a moment later.
            It helps coils whose sparks start in the wrong place (not at the breakout point) when a pulse begins at
            full power. Leave it off if your sparks start where they should.
        </>}
        picture={<>
            <LimitChart level={level} time={time} maxCurrent={maxCurrent} on={on}/>
            <ul className={'tt-set-visual-words'}>
                {on ? <>
                    <li>A pulse may reach <b>{Math.min(level, maxCurrent)} A</b> in its
                        first <b>{time} µs</b>{cycles !== undefined ? <> (about {cycles.toFixed(cycles < 10 ? 1 : 0)} cycles
                        at {frequency} kHz)</> : null}, then up to its normal limit.</li>
                    <li>Quiet pulses whose own limit is at or below {Math.min(level, maxCurrent)} A (low volume) are
                        not changed.</li>
                </> : <li>Off: every pulse has its normal current limit from the start.</li>}
            </ul>
        </>}
    >
        <EditorSlider store={store} name={'softstart_current'} label={'Soft start current'} min={1}
            max={Math.max(1, maxCurrent)} disabled={!on}
            hint={'The current limit a pulse starts with. Lower is gentler; at or above the max primary current ' +
                'soft start does nothing.'}
            shown={on ? `${level} A · ${percent.toFixed(0)} % of the max` : 'off'}/>
        <EditorSlider store={store} name={'softstart_time'} label={'Soft start time'} min={minTime}
            max={Math.min(maxTime, Math.max(200, time * 2))} reset={suggestedTime}
            hint={'How long a pulse keeps the soft start current limit. A few cycles of the resonant frequency are ' +
                'usually enough' + (suggestedTime !== undefined ?
                    ` (${SOFT_START_CYCLES} cycles at ${frequency} kHz are about ${suggestedTime} µs).` : '.') +
                ' Longer times than the slider reaches can be typed in the row below.'}
            shown={`${time} µs` + (cycles !== undefined ? ` · ${cycles.toFixed(cycles < 10 ? 1 : 0)} cycles` : '')}/>
        {level > maxCurrent && <div className={'tt-note tt-setting-error'}>
            The soft start current ({level} A) is above the max primary current ({maxCurrent} A): the UD3 lowers it
            to {maxCurrent} A, and soft start then does nothing.
        </div>}
    </EditorFrame>;
}
