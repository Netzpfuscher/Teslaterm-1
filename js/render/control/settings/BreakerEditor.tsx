import React from "react";
import {Hint} from "../../TTWidgets";
import {editorNumber, EditorFrame, EditorProps, EditorSlider, EditorTools, hasOptions} from "./EditorParts";

/*
 * The UD3's mains breaker limiter (common/ud3core/tasks/tsk_duty.c, grid_regulator_update, every 100 ms). The values
 * below are the firmware's; the picture only draws what follows from the settings, nothing is measured here.
 * - Line current per phase (RMS) = average bus current (CT2) × supply factor × form factor (grid_form, 0 = typical)
 * - above grid_fuse × grid_margin %: the primary current limit of the pulses is turned down (a regulation loop holds
 *   the line current at the limit), so the coil gets quieter while ontime, timing and duty stay; it goes back up when
 *   the line current is more than 5 % below the limit. The lowest it goes is min_tr_current: if the line current is
 *   still too high there for 1.5 s, the coil is stopped. A QCW coil gets its ramp lowered and a running pulse stopped
 * - thermal model of the breaker: heat follows (I / rating)² with the time constant tau; at x_hold² the coil is
 *   stopped (kill bit, bus off). From cold at a constant current x × rating that takes
 *   tau × ln(x² / (x² − x_hold²)), with tau = t_ref / ln(x_ref² / (x_ref² − x_hold²))
 * - above 0.6 × x_mag (the breaker's instant trip, less a margin for the current peaks): the primary current limit
 *   goes to its minimum at once, and the coil is stopped if the line current is still there after 500 ms
 * Every stop sets the kill bit and the "Fuse" fault (signal 6) and switches the bus off; "kill reset" clears it.
 */

const GRID_OPTIONS = ['grid_fuse', 'grid_breaker', 'grid_supply', 'grid_margin', 'grid_form'];

const GRID_DEFAULTS = {grid_breaker: '1', grid_form: '0', grid_fuse: '0', grid_margin: '80', grid_supply: '0'};

interface BreakerModel {
    name: string;
    // Shown on the buttons
    short: string;
    xHold: number;
    xRef: number;
    tRef: number;
    xMag: number;
}

// grid_breakers[] of the firmware, by grid_breaker
const BREAKERS: BreakerModel[] = [
    {name: 'type A', short: 'A', tRef: 5, xHold: 1.13, xMag: 2, xRef: 2.55},
    {name: 'type B', short: 'B', tRef: 5, xHold: 1.13, xMag: 3, xRef: 2.55},
    {name: 'type C', short: 'C', tRef: 5, xHold: 1.13, xMag: 5, xRef: 2.55},
    {name: 'type D', short: 'D', tRef: 5, xHold: 1.13, xMag: 10, xRef: 2.55},
    {name: 'US (UL 489)', short: 'US', tRef: 10, xHold: 1, xMag: 5, xRef: 2},
];
const INSTANT_FRACTION = 0.6;
const INSTANT_TRIP_S = 0.5;

// grid_supplies[], grid_supply_factor[] and grid_typical_form[] of the firmware, by grid_supply
const SUPPLIES = [
    {factor: 1.1107, name: 'Single phase', typicalForm: 1.8},
    {factor: 2.2214, name: 'Single phase, voltage doubler', typicalForm: 2},
    {factor: 0.7797, name: 'Three phase', typicalForm: 1.3},
];

const COMMON_RATINGS = [6, 10, 13, 15, 16, 20, 25, 30, 32, 40, 50, 63];

/** Seconds until the thermal model stops the coil, from cold, at a constant x × rating (Infinity: never) */
function thermalTripSeconds(breaker: BreakerModel, x: number) {
    const hold2 = breaker.xHold * breaker.xHold;
    if (x * x <= hold2) {
        return Infinity;
    }
    const ref2 = breaker.xRef * breaker.xRef;
    const tau = breaker.tRef / Math.log(ref2 / (ref2 - hold2));
    return tau * Math.log(x * x / (x * x - hold2));
}

function duration(seconds: number) {
    if (seconds < 10) {
        return `${seconds.toFixed(1)} s`;
    } else if (seconds < 120) {
        return `${seconds.toFixed(0)} s`;
    }
    return `${(seconds / 60).toFixed(0)} min`;
}

const amps = (value: number) => `${value.toFixed(value < 100 && !Number.isInteger(value) ? 1 : 0)} A`;

const X_MIN = 0.2;
const X_MAX = 20;
const T_MIN = 0.1;
const T_MAX = 1000;

/** Time until the coil is stopped over the line current, both logarithmic, like the curves in a breaker's data sheet */
function TripChart(props: {breaker: BreakerModel, rating: number, margin: number}) {
    const {breaker, rating} = props;
    const off = rating <= 0;
    const width = 340;
    const height = 180;
    const left = 40;
    const bottom = 30;
    const plotW = width - left - 14;
    const plotH = height - bottom - 6;
    const x = (multiple: number) => left +
        Math.log(Math.min(X_MAX, Math.max(X_MIN, multiple)) / X_MIN) / Math.log(X_MAX / X_MIN) * plotW;
    const y = (seconds: number) => 6 + plotH -
        Math.log(Math.min(T_MAX, Math.max(T_MIN, seconds)) / T_MIN) / Math.log(T_MAX / T_MIN) * plotH;
    const xInstant = breaker.xMag * INSTANT_FRACTION;
    const xLimit = props.margin / 100;
    // The curve: the thermal model up to the instant level, 0.5 s from there
    const curve: Array<[number, number]> = [];
    const thermalEnd = Math.max(breaker.xHold, Math.min(xInstant, X_MAX));
    for (let i = 0; i <= 60; ++i) {
        const multiple = breaker.xHold * Math.pow(thermalEnd / breaker.xHold, i / 60);
        if (multiple > breaker.xHold) {
            curve.push([x(multiple), y(thermalTripSeconds(breaker, multiple))]);
        }
    }
    if (curve.length === 0) {
        curve.push([x(breaker.xHold), y(T_MAX)]);
    }
    const instantY = Math.max(y(INSTANT_TRIP_S), curve[curve.length - 1][1]);
    curve.unshift([x(breaker.xHold), y(T_MAX)]);
    curve.push([x(xInstant), instantY], [x(X_MAX), instantY]);
    const line = curve.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
    const stopArea = `${line} ${x(X_MAX)},${y(T_MAX)}`;
    const downArea = `${x(xLimit)},${y(T_MAX)} ${line} ${x(X_MAX)},${y(T_MIN)} ${x(xLimit)},${y(T_MIN)}`;
    const xTicks = [0.2, 0.5, 1, 2, 5, 10, 20];
    const tTicks: Array<[number, string]> = [[0.1, '0.1 s'], [1, '1 s'], [10, '10 s'], [100, '100 s'], [1000, '17 min']];
    return <Hint hint={'How long the coil may draw a line current before the UD3 stops it, starting cold. Both axes ' +
        'are logarithmic, like the trip curves in a breaker\'s data sheet. Green: runs freely. Orange: the UD3 ' +
        'makes the coil quieter (it lowers the primary current, the notes stay as they are), so the line current ' +
        'normally goes back into the green. Red: the coil is stopped.'}>
        <svg className={'tt-grid-chart' + (off ? ' tt-grid-chart-off' : '')} viewBox={`0 0 ${width} ${height}`}
            role={'img'} aria-label={'Time until the coil is stopped over the line current'}>
            <rect x={left} y={6} width={x(xLimit) - left} height={plotH} className={'tt-grid-free'}/>
            <polygon points={downArea} className={'tt-grid-down'}/>
            <polygon points={stopArea} className={'tt-grid-stop'}/>
            {tTicks.map(([t, label]) => <g key={t}>
                <line x1={left} x2={left + plotW} y1={y(t)} y2={y(t)} className={'tt-grid-gridline'}/>
                <text x={left - 4} y={y(t) + 3} textAnchor={'end'} className={'tt-stereo-axis'}>{label}</text>
            </g>)}
            {xTicks.map((multiple) => <g key={multiple}>
                <line x1={x(multiple)} x2={x(multiple)} y1={6} y2={6 + plotH} className={'tt-grid-gridline'}/>
                <text x={x(multiple)} y={height - 18} textAnchor={'middle'} className={'tt-stereo-axis'}>
                    {off ? `${multiple}×` : (multiple * rating).toFixed(multiple * rating < 10 ? 1 : 0)}
                </text>
            </g>)}
            <text x={left + plotW / 2} y={height - 4} textAnchor={'middle'} className={'tt-stereo-axis'}>
                {off ? 'Line current as a multiple of the breaker rating' : 'Line current per phase in A (RMS)'}
            </text>
            <line x1={x(1)} x2={x(1)} y1={6} y2={6 + plotH} className={'tt-grid-rating'}/>
            <line x1={x(xLimit)} x2={x(xLimit)} y1={6} y2={6 + plotH} className={'tt-grid-limit'}/>
            <polyline points={line} className={'tt-grid-curve'}/>
            <text x={left + 4} y={18} className={'tt-grid-label'}>runs freely</text>
            <text x={x(X_MAX) - 4} y={18} textAnchor={'end'} className={'tt-grid-label'}>coil stopped</text>
            <text x={x(xLimit) + 4} y={6 + plotH - 6} className={'tt-grid-label'}>coil made quieter</text>
            {off && <text x={left + plotW / 2} y={6 + plotH / 2} textAnchor={'middle'} className={'tt-grid-off-text'}>
                Limiter off
            </text>}
        </svg>
    </Hint>;
}

/**
 * Visual editor of the mains breaker limiter (Settings tab, section "Mains breaker limiter"): the breaker as printed
 * on it (type and rating), the supply, and a trip chart of what the UD3 does with them.
 */
export function BreakerEditor(props: EditorProps) {
    const {state, store} = props;
    if (!hasOptions(state, GRID_OPTIONS)) {
        return null;
    }
    const rating = editorNumber(store, 'grid_fuse');
    const type = Math.round(editorNumber(store, 'grid_breaker'));
    // Unknown values count like in the firmware: type B, single phase
    const breaker = BREAKERS[type] ?? BREAKERS[1];
    const supply = SUPPLIES[Math.round(editorNumber(store, 'grid_supply'))] ?? SUPPLIES[0];
    const margin = editorNumber(store, 'grid_margin');
    const formSet = editorNumber(store, 'grid_form');
    // As callback_GridFunction: below 1.00 is raised to 1.00, 0 is "typical"
    const form = formSet === 0 ? supply.typicalForm : Math.max(1, formSet);
    const on = rating > 0;
    const limit = rating * margin / 100;
    const xInstant = breaker.xMag * INSTANT_FRACTION;
    // An example of the slow stop, between "never" and the instant level
    const xExample = Math.min(1.5, (breaker.xHold + xInstant) / 2);
    const ratings = COMMON_RATINGS.includes(rating) || rating === 0 ? COMMON_RATINGS :
        [...COMMON_RATINGS, rating].sort((a, b) => a - b);
    return <EditorFrame
        head={<span className={'tt-set-visual-state'}>{on ?
            `${breaker.short === 'US' ? 'US ' : breaker.short}${rating} breaker` : 'Limiter off'}</span>}
        tools={<EditorTools {...props} names={GRID_OPTIONS} defaults={GRID_DEFAULTS}
            defaultsText={'limiter off, type B, single phase, 80 %, typical form factor'}/>}
        note={<>
            Tell the UD3 which breaker or fuse the coil is plugged into. It then keeps the current from the wall
            socket low enough that the breaker stays in, and stops the coil before the breaker would trip.
        </>}
        picture={<>
            <TripChart breaker={breaker} rating={rating} margin={margin}/>
            {on ? <ul className={'tt-set-visual-words'}>
                <li>Runs freely up to <b>{amps(limit)}</b> per phase ({margin} % of {rating} A).</li>
                <li>Above that the UD3 makes the coil quieter: it lowers the primary current of the pulses until
                    the line current is back at the limit. Notes keep their timing and length, only the sparks get
                    smaller. (A QCW pulse is ended instead.)</li>
                <li>It can go down as far as the “Min primary current” setting. If the line current is still too
                    high there, the coil is stopped after 1.5 s.</li>
                <li>Stops the coil (kill bit set, bus off) when a {breaker.name} breaker would be close to tripping:
                    after about <b>{duration(thermalTripSeconds(breaker, xExample))}</b> at {amps(xExample * rating)},
                    never from heat below {amps(breaker.xHold * rating)}, and after {INSTANT_TRIP_S} s
                    above <b>{amps(xInstant * rating)}</b>.</li>
                <li>After a stop the alarm list says why, and the signal “Fuse” is in fault. Find the cause (lower
                    the volume or duty, or check the breaker settings), then use “Reset kill bit”.</li>
                <li>Line current = bus current (CT2) × {supply.factor.toFixed(2)} × form
                    factor {form.toFixed(2)}{formSet === 0 ? ' (typical)' : ''}. Nothing else is measured, so the
                    bus current sensor has to be set up right.</li>
            </ul> : <div className={'tt-note'}>
                The limiter is off: choose the rating of your breaker to switch it on.
            </div>}
        </>}
    >
        <div className={'tt-quick-row'}>
            <Hint hint={'Rated current of the breaker or fuse, per phase: the number printed on it (B16 is 16 A). ' +
                '"Off" switches the limiter off. Other values can be typed in the row below. (UD3 setting "grid_fuse")'}>
                <span className={'tt-quick-name'}>Breaker rating<span className={'tt-quick-id'}>grid_fuse</span></span>
            </Hint>
            <select className={'form-select form-select-sm tt-set-visual-select'} value={String(rating)}
                aria-label={'Breaker rating'} onChange={(ev) => store.edit('grid_fuse', ev.target.value)}>
                <option value={'0'}>Off</option>
                {ratings.map((r) => <option key={r} value={String(r)}>{r} A</option>)}
            </select>
        </div>
        <div className={'tt-quick-row'}>
            <Hint hint={'The letter printed on the breaker in front of its rating. It says how much short overload ' +
                'the breaker lets through before it trips at once: A 2×, B 3×, C 5×, D 10× its rating (the lower ' +
                'end of each band); US: breakers to UL 489, about 5×. (UD3 setting "grid_breaker")'}>
                <span className={'tt-quick-name'}>Breaker type<span className={'tt-quick-id'}>grid_breaker</span></span>
            </Hint>
            <span className={'btn-group btn-group-sm'} role={'group'} aria-label={'Breaker type'}>
                {BREAKERS.map((b, index) => <button key={b.short} type={'button'}
                    className={'btn btn-outline-secondary' + (index === type ? ' active' : '')}
                    aria-pressed={index === type}
                    onClick={() => store.edit('grid_breaker', String(index))}>{b.short}</button>)}
            </span>
        </div>
        <div className={'tt-quick-row'}>
            <Hint hint={'How the coil\'s rectifier is connected to the mains. The UD3 needs it to work out the line ' +
                'current from the bus current. (UD3 setting "grid_supply")'}>
                <span className={'tt-quick-name'}>Supply<span className={'tt-quick-id'}>grid_supply</span></span>
            </Hint>
            <select className={'form-select form-select-sm tt-set-visual-select'} aria-label={'Supply'}
                value={String(Math.round(editorNumber(store, 'grid_supply')))}
                onChange={(ev) => store.edit('grid_supply', ev.target.value)}>
                {SUPPLIES.map((s, index) => <option key={s.name} value={String(index)}>{s.name}</option>)}
            </select>
        </div>
        <EditorSlider store={store} name={'grid_margin'} label={'Continuous limit'} min={10} max={100} reset={80}
            hint={'The share of the breaker rating the coil may draw all the time. Above it the UD3 makes the coil ' +
                'quieter (it lowers the primary current).'}
            shown={on ? `${margin} % · ${amps(limit)}` : `${margin} %`}/>
        <EditorSlider store={store} name={'grid_form'} label={'Form factor'} min={1} max={2.5} step={0.01}
            disabled={formSet === 0}
            hint={'How much more the pulsed line current of a rectifier heats the breaker than a smooth sine wave ' +
                'of the same average. Higher is more careful.'}
            shown={`×${form.toFixed(2)}`}/>
        <label className={'form-check form-switch tt-set-visual-check'}>
            <input type={'checkbox'} className={'form-check-input'} checked={formSet === 0}
                onChange={() => store.edit('grid_form', formSet === 0 ? supply.typicalForm.toFixed(2) : '0')}/>
            <Hint hint={'Typical for rectifiers with bus capacitors and no power factor correction: 1.8 single ' +
                'phase, 2.0 with a voltage doubler, 1.3 three phase (grid_form = 0)'}>
                <span className={'form-check-label'}>Use the typical form factor for this supply</span>
            </Hint>
        </label>
    </EditorFrame>;
}
