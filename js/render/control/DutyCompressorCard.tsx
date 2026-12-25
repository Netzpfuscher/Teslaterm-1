import React, {useEffect} from "react";
import {UD3ConfigOption} from "../../common/IPCConstantsToRenderer";
import {UD3_MINIMUMS} from "../../common/UD3Minimums";
import {Hint, Icon} from "../TTWidgets";

/*
 * The UD3's duty compressor (common/vms/DutyCompressor.c), for Music and SID playback. Every 10 ms:
 * - duty above max_tr_duty: the gain drops by comp_attac (unity gain = 32767); comp_attac = 0 switches it off
 * - duty below it for comp_sustain ticks in a row: the gain rises again by comp_release per tick
 * - on top, a hard limit at max_tr_duty × comp_dutyOffset / 64 (SignalGenerator.c): above it the ontime is scaled
 *   down at once. The compressor measures the requested duty times its gain, before this limit, so it also works
 *   when the hard limit equals max_tr_duty (comp_dutyOffset 64)
 */

export const COMPRESSOR_OPTIONS = ['comp_attac', 'comp_sustain', 'comp_release', 'comp_dutyOffset'];

// The firmware's defaults (cli_common.c, eeprom defaults)
export const OPTION_DEFAULTS: {[name: string]: string} = {
    comp_attac: '20',
    comp_dutyOffset: '64',
    comp_release: '20',
    comp_sustain: '44',
};

/** One set of buttons per card of the quick settings: back to the defaults, load the stored values, save the card */
export interface CardTools {
    // Number of changed values in the card
    changed: number;
    atDefault: boolean;
    reset: () => any;
    load: () => any;
    save: () => any;
    // Hints: what the defaults are, where the values are loaded from and saved to
    defaultsHint: string;
    loadHint: string;
    saveHint: string;
}

export function CardToolButtons(props: {tools: CardTools}) {
    const {tools} = props;
    const dirty = tools.changed > 0;
    return <span className={'tt-option-tools'}>
        <Hint hint={tools.defaultsHint}>
            <button type={'button'} className={'tt-icon-btn'} aria-label={'Defaults'}
                disabled={tools.atDefault} onClick={tools.reset}>
                <Icon name={'arrow-counterclockwise'}/>
            </button>
        </Hint>
        <Hint hint={tools.loadHint}>
            <button type={'button'} className={'tt-icon-btn'} aria-label={'Load'} onClick={tools.load}>
                <Icon name={'download'}/>
            </button>
        </Hint>
        <Hint hint={dirty ? tools.saveHint + ` (${tools.changed} changed)` : 'Nothing changed'}>
            <button type={'button'} className={'tt-icon-btn' + (dirty ? ' tt-icon-btn-accent' : '')}
                aria-label={'Save'} disabled={!dirty} onClick={tools.save}>
                <Icon name={'upload'}/>
            </button>
        </Hint>
    </span>;
}

// Headroom below x1 is never sent (common/UD3Minimums.ts)
const MIN_OFFSET = UD3_MINIMUMS.comp_dutyOffset.min;

const UNITY = 32767;
const TICK_MS = 10;
const DEFAULT_ATTACK = 20;

/*
 * The UD3 has no separate on/off for the compressor: off is comp_attac = 0. So that switching it off and on again keeps
 * the attack, the last attack above 0 is remembered on this computer, per UD3 (also across restarts).
 */
const ATTACK_STORE_PREFIX = 'tt-comp-attack:';

function rememberedAttack(coilKey: string) {
    try {
        const value = Number(localStorage.getItem(ATTACK_STORE_PREFIX + coilKey));
        return Number.isInteger(value) && value > 0 && value <= 255 ? value : undefined;
    } catch {
        return undefined;
    }
}

function rememberAttack(coilKey: string, attack: number) {
    try {
        localStorage.setItem(ATTACK_STORE_PREFIX + coilKey, String(attack));
    } catch {
        // Then switching on uses the default attack
    }
}

const perSecond = (step: number) => step * (1000 / TICK_MS) / UNITY * 100;

interface CompressorValues {
    attack: number;
    sustain: number;
    release: number;
    offset: number;
}

// Test signal of the graph: a loud passage (1.6 × the duty limit) from 0.5 s to 3.5 s, then quieter (0.6 ×)
const GRAPH_SECONDS = 7;

function demandAt(t: number) {
    if (t >= 0.5 && t < 3.5) {
        return 1.6;
    }
    return t >= 3.5 ? 0.6 : 0.3;
}

/** The firmware's compressor steps over the test signal; duty relative to max_tr_duty (1 = at the limit) */
function simulate(v: CompressorValues) {
    const hard = v.offset / 64;
    let gain = UNITY;
    let state: 'attack' | 'sustain' | 'release' = 'release';
    let held = 0;
    const out: Array<{t: number, demand: number, duty: number, gain: number}> = [];
    for (let tick = 0; tick <= GRAPH_SECONDS * 1000 / TICK_MS; ++tick) {
        const t = tick * TICK_MS / 1000;
        const demand = demandAt(t);
        // What the compressor measures (SigGen_getCurrDuty): the requested duty times the gain, before the hard
        // limit (at gain 0 the firmware leaves it unscaled)
        const measured = v.attack > 0 && gain > 0 ? demand * gain / UNITY : demand;
        // What the coil gets: the hard limit scales the ontime down right away (SigGen_limit)
        const duty = Math.min(v.attack > 0 ? demand * gain / UNITY : demand, hard);
        out.push({demand, duty, gain: gain / UNITY, t});
        if (v.attack === 0) {
            continue;
        }
        if (measured > 1) {
            state = 'attack';
            gain = Math.max(0, gain - v.attack);
        } else if (state === 'attack' || state === 'sustain') {
            if (state === 'attack') {
                held = 0;
            }
            if (measured < 1) {
                if (held >= v.sustain) {
                    state = 'release';
                    held = 0;
                } else {
                    state = 'sustain';
                    ++held;
                }
            } else {
                held = 0;
            }
        } else if (gain < UNITY) {
            gain = Math.min(UNITY, gain + v.release);
        }
    }
    return out;
}

function CompressorGraph(props: {values: CompressorValues}) {
    const width = 300;
    const height = 96;
    const points = simulate(props.values);
    const top = Math.max(2, props.values.offset / 64 + 0.2, 1.8);
    const x = (t: number) => t / GRAPH_SECONDS * width;
    const y = (d: number) => height - Math.min(top, d) / top * (height - 4) - 2;
    const line = (key: 'demand' | 'duty') => points.map((p) => `${x(p.t).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');
    const hard = props.values.offset / 64;
    return <Hint hint={'Test passage: the music asks for 1.6 × the duty limit for 3 s (dashed), then less. Solid: ' +
        'the duty the coil really gets. Orange: max_tr_duty, where the compressor starts turning down; red: the hard ' +
        'limit.'}>
        <svg className={'tt-comp-graph'} viewBox={`0 0 ${width} ${height + 14}`} role={'img'}
            aria-label={'Duty over time with the compressor'}>
            <line x1={0} x2={width} y1={y(1)} y2={y(1)} className={'tt-comp-limit'}/>
            {hard < top && <line x1={0} x2={width} y1={y(hard)} y2={y(hard)} className={'tt-comp-hard'}/>}
            <polyline points={line('demand')} className={'tt-comp-demand'}/>
            <polyline points={line('duty')} className={'tt-comp-duty'}/>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((s) => <text key={s} x={Math.min(width - 6, x(s) + 1)} y={height + 12}
                className={'tt-stereo-axis'}>{s} s</text>)}
        </svg>
    </Hint>;
}

/**
 * Quick settings card for the duty compressor: on/off, attack, hold, release and headroom in plain units, and a graph
 * of what they do. The values are edited like the other UD3 options (sent with Send).
 */
export function DutyCompressorCard(props: {
    options: UD3ConfigOption[],
    value: (name: string) => string,
    edit: (name: string, value: string) => any,
    maxDutyPercent?: number,
    tools: CardTools,
    // The UD3's name: the attack is remembered per UD3 while the compressor is off
    coilKey: string,
}) {
    const has = (name: string) => props.options.some((o) => o.name === name);
    const num = (name: string) => Number(props.value(name)) || 0;
    const attack = num('comp_attac');
    useEffect(() => {
        if (attack > 0 && attack <= 255) {
            rememberAttack(props.coilKey, attack);
        }
    }, [attack, props.coilKey]);
    if (!COMPRESSOR_OPTIONS.every(has)) {
        return null;
    }
    const values: CompressorValues = {
        attack: num('comp_attac'),
        offset: num('comp_dutyOffset'),
        release: num('comp_release'),
        sustain: num('comp_sustain'),
    };
    const on = values.attack > 0;
    const maxDuty = props.maxDutyPercent;
    const hardDuty = maxDuty !== undefined ? Math.min(99, maxDuty * values.offset / 64) : undefined;
    const fullDrop = values.attack > 0 ? UNITY / values.attack * TICK_MS / 1000 : undefined;
    const row = (name: string, label: string, hint: string, min: number, max: number, shown: string,
        disabled = false) => <label className={'tt-quick-row'} key={name}>
        <Hint hint={hint + ` (UD3 option "${name}")`}>
            <span className={'tt-quick-name'}>{label}<span className={'tt-quick-id'}>{name}</span></span>
        </Hint>
        <input
            type={'range'}
            className={'form-range tt-quick-range'}
            min={min}
            max={max}
            value={num(name)}
            disabled={disabled}
            aria-valuetext={shown}
            onChange={(ev) => props.edit(name, ev.target.value)}
        />
        <span className={'tt-quick-value'}>{shown}</span>
    </label>;
    return <section className={'tt-quick-card'}>
        <div className={'tt-section-label tt-comp-head'}>
            Duty compressor (Music and SID)
            <label className={'form-check form-switch tt-comp-switch'}>
                <input
                    type={'checkbox'}
                    className={'form-check-input'}
                    checked={on}
                    onChange={() => props.edit('comp_attac', on ? '0' :
                        String(rememberedAttack(props.coilKey) ?? DEFAULT_ATTACK))}
                />
                <Hint hint={on ? 'Switching it off keeps all values; switching it on again brings this attack back' :
                    `Switching it on brings back the attack it had before (${rememberedAttack(props.coilKey) ??
                        `default ${DEFAULT_ATTACK}`}); the other values were kept`}>
                    <span className={'form-check-label'}>{on ? 'On' : 'Off'}</span>
                </Hint>
            </label>
            <CardToolButtons tools={props.tools}/>
        </div>
        <div className={'tt-note'}>
            When a song asks for more duty than the coil's limit{maxDuty !== undefined ? ` (${maxDuty} %)` : ''},
            the compressor turns everything down slowly instead of cutting notes, and back up once it is quieter.
            Above the hard limit the ontime is cut at once.
        </div>
        <CompressorGraph values={values}/>
        {row('comp_attac', 'Attack', 'How fast it turns down while the duty is above the limit', 1, 255,
            on ? `−${perSecond(values.attack).toFixed(1)} %/s` + (fullDrop ? ` · ${fullDrop.toFixed(1)} s to 0` : '') :
                'off', !on)}
        {row('comp_sustain', 'Hold', 'How long the duty must stay below the limit before it turns up again', 0, 255,
            `${values.sustain * TICK_MS} ms`, !on)}
        {row('comp_release', 'Release', 'How fast it turns back up once the duty stayed below the limit', 0, 255,
            `+${perSecond(values.release).toFixed(1)} %/s`, !on)}
        {row('comp_dutyOffset', 'Headroom', 'Hard limit as a multiple of max_tr_duty (64 = the limit itself). ' +
            'Never below ×1. Music and SID only; TR always uses max_tr_duty as a hard limit.', MIN_OFFSET, 255,
            `×${(values.offset / 64).toFixed(2)}` + (hardDuty !== undefined ? ` · hard at ${hardDuty.toFixed(1)} %` : ''))}
        {values.offset < MIN_OFFSET && <div className={'tt-note tt-setting-error'}>
            The UD3 has a headroom below ×1 ({props.value('comp_dutyOffset')}): the hard limit is below max_tr_duty.
            Move the slider and save to fix it.
        </div>}
    </section>;
}
