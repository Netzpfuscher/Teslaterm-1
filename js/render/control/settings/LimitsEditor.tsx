import React from "react";
import {Hint} from "../../TTWidgets";
import {editorNumber, EditorFrame, EditorProps, EditorSlider, EditorTools, hasOptions} from "./EditorParts";

/*
 * The three pulse limits of the UD3 and how they work together (interrupter.c, SignalGenerator.c SigGen_limit):
 * - max_tr_pw: no pulse is longer
 * - max_tr_prf: no pulse train is faster
 * - max_tr_duty: when ontime × pulse rate (all notes added up) is above it, the ontime is scaled down to meet it. The
 *   firmware uses whole percent (max_tr_duty / 10 as an integer) and never more than 99 %
 * The picture is the area of ontime over pulse rate these limits leave for one pulse train (TR mode, one note).
 */

const LIMIT_OPTIONS = ['max_tr_pw', 'max_tr_prf', 'max_tr_duty'];

// The firmware's defaults (cli_common.c init_config): 1000 µs, 800 Hz, 10 %
const LIMIT_DEFAULTS = {max_tr_duty: '10', max_tr_prf: '800', max_tr_pw: '1000'};

/** The duty limit as the firmware applies it: whole percent, at most 99 */
function effectiveDuty(percent: number) {
    return Math.min(99, Math.floor(percent));
}

function AreaChart(props: {maxPw: number, maxPrf: number, duty: number}) {
    const {maxPw, maxPrf, duty} = props;
    const width = 340;
    const height = 180;
    const left = 44;
    const bottom = 30;
    const plotW = width - left - 8;
    const plotH = height - bottom - 6;
    const topPw = Math.max(1, maxPw) * 1.2;
    const topPrf = Math.max(1, maxPrf) * 1.2;
    const x = (hz: number) => left + Math.min(1, hz / topPrf) * plotW;
    const y = (us: number) => 6 + plotH - Math.min(1, us / topPw) * plotH;
    // Ontime the duty limit allows at a pulse rate
    const dutyPw = (hz: number) => hz > 0 ? duty / 100 * 1e6 / hz : Infinity;
    const steps = 80;
    const allowed: string[] = [`${x(0)},${y(0)}`];
    const hyperbola: string[] = [];
    for (let i = 0; i <= steps; ++i) {
        const hz = topPrf * i / steps;
        if (hz <= maxPrf) {
            allowed.push(`${x(hz).toFixed(1)},${y(Math.min(maxPw, dutyPw(hz))).toFixed(1)}`);
        }
        if (dutyPw(hz) <= topPw) {
            hyperbola.push(`${x(hz).toFixed(1)},${y(dutyPw(hz)).toFixed(1)}`);
        }
    }
    allowed.push(`${x(maxPrf).toFixed(1)},${y(Math.min(maxPw, dutyPw(maxPrf))).toFixed(1)}`, `${x(maxPrf)},${y(0)}`);
    const ticks = (top: number) => {
        const rough = top / 4;
        const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
        const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough);
        const result: number[] = [];
        for (let v = 0; v <= top; v += step) {
            result.push(v);
        }
        return result;
    };
    return <Hint hint={'Every pulse the coil can fire is a point in this picture: how often (to the right) and how ' +
        'long (upwards). The orange area is what the three limits allow for one pulse train (TR mode, or one note). ' +
        'The dashed curve is the duty limit: right of where it meets the max ontime, pulses get shorter.'}>
        <svg className={'tt-grid-chart'} viewBox={`0 0 ${width} ${height}`} role={'img'}
            aria-label={'Allowed ontime over the pulse rate'}>
            <rect x={left} y={6} width={plotW} height={plotH} className={'tt-limits-outside'}/>
            <polygon points={allowed.join(' ')} className={'tt-limits-allowed'}/>
            {ticks(topPw).map((us) => <g key={us}>
                <line x1={left} x2={left + plotW} y1={y(us)} y2={y(us)} className={'tt-grid-gridline'}/>
                <text x={left - 4} y={y(us) + 3} textAnchor={'end'} className={'tt-stereo-axis'}>{us}</text>
            </g>)}
            {ticks(topPrf).map((hz) => <g key={hz}>
                <line x1={x(hz)} x2={x(hz)} y1={6} y2={6 + plotH} className={'tt-grid-gridline'}/>
                <text x={x(hz)} y={height - 18} textAnchor={'middle'} className={'tt-stereo-axis'}>{hz}</text>
            </g>)}
            <text x={left + plotW / 2} y={height - 4} textAnchor={'middle'} className={'tt-stereo-axis'}>
                Pulse rate in Hz
            </text>
            <text x={10} y={6 + plotH / 2} textAnchor={'middle'} className={'tt-stereo-axis'}
                transform={`rotate(-90 10 ${6 + plotH / 2})`}>Ontime in µs</text>
            <line x1={left} x2={left + plotW} y1={y(maxPw)} y2={y(maxPw)} className={'tt-limits-line'}/>
            <line x1={x(maxPrf)} x2={x(maxPrf)} y1={6} y2={6 + plotH} className={'tt-limits-line'}/>
            <polyline points={hyperbola.join(' ')} className={'tt-limits-duty'}/>
            <text x={left + 4} y={y(maxPw) - 3} className={'tt-grid-label'}>max ontime</text>
            <text x={x(maxPrf) - 3} y={6 + plotH - 4} textAnchor={'end'} className={'tt-grid-label'}>max rate</text>
        </svg>
    </Hint>;
}

/**
 * Visual editor of the pulse limits (Settings tab, section "Limits and protection"): max ontime, max pulse rate and
 * max duty cycle, with the area of pulses they allow.
 */
export function LimitsEditor(props: EditorProps) {
    const {state, store} = props;
    if (!hasOptions(state, LIMIT_OPTIONS)) {
        return null;
    }
    const range = (name: string) => state.options.find((o) => o.name === name);
    const maxPw = editorNumber(store, 'max_tr_pw');
    const maxPrf = editorNumber(store, 'max_tr_prf');
    const dutySet = editorNumber(store, 'max_tr_duty');
    const duty = effectiveDuty(dutySet);
    // Duty of the longest pulse at the highest rate
    const cornerDuty = maxPw * maxPrf / 1e4;
    // Up to this rate the max ontime fits into the duty limit
    const kneeHz = maxPw > 0 ? duty / 100 * 1e6 / maxPw : Infinity;
    const pwAtMaxRate = maxPrf > 0 ? duty / 100 * 1e6 / maxPrf : maxPw;
    return <EditorFrame
        head={null}
        tools={<EditorTools {...props} names={LIMIT_OPTIONS} defaults={LIMIT_DEFAULTS}
            defaultsText={'1000 µs, 800 Hz, 10 %'}/>}
        note={<>
            No fader or song can go beyond these three limits. They work together: the duty cycle is ontime ×
            pulse rate, so with a duty limit long pulses can't also be fast.
        </>}
        picture={<>
            <AreaChart maxPw={maxPw} maxPrf={maxPrf} duty={duty}/>
            <ul className={'tt-set-visual-words'}>
                {cornerDuty <= duty ? <li>
                    One pulse train never reaches the duty limit: the longest pulse ({maxPw} µs) at the highest
                    rate ({maxPrf} Hz) is <b>{cornerDuty.toFixed(1)} %</b> duty. The limit still counts for music,
                    where the notes playing at the same time add up.
                </li> : <li>
                    Pulses can have the full {maxPw} µs up to <b>{kneeHz.toFixed(0)} Hz</b>. Faster than that the
                    UD3 shortens them to keep {duty} % duty, down to <b>{pwAtMaxRate.toFixed(0)} µs</b> at {maxPrf} Hz.
                </li>}
                <li>In music the notes playing at the same time add up: together they get at most {duty} % (the
                    duty compressor can allow more for a moment, see its section).</li>
                {duty !== dutySet && <li>The UD3 counts the duty limit in whole percent, at most 99: {dutySet} %
                    acts as {duty} %.</li>}
            </ul>
        </>}
    >
        <EditorSlider store={store} name={'max_tr_pw'} label={'Max ontime'} min={range('max_tr_pw').min ?? 0}
            max={Math.min(range('max_tr_pw').max ?? 10000, Math.max(2000, maxPw * 2))} step={10}
            hint={'Longest ontime of one pulse. Longer pulses mean longer sparks and more stress for the bridge. ' +
                'Larger values than the slider reaches can be typed in the row below.'}
            shown={`${maxPw} µs`}/>
        <EditorSlider store={store} name={'max_tr_prf'} label={'Max pulse rate'} min={range('max_tr_prf').min ?? 0}
            max={range('max_tr_prf').max ?? 3000} step={10}
            hint={'Highest pulse rate (interrupter frequency).'}
            shown={`${maxPrf} Hz`}/>
        <EditorSlider store={store} name={'max_tr_duty'} label={'Max duty cycle'} min={1}
            max={range('max_tr_duty').max ?? 50} step={1}
            hint={'Highest share of the time the coil may be on. This limits the average power.'}
            shown={`${dutySet} %`}/>
    </EditorFrame>;
}
