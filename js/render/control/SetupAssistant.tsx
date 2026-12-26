import React, {useEffect, useRef, useState} from "react";
import {Modal} from "react-bootstrap";
import {CoilID} from "../../common/constants";
import {getToMainIPCPerCoil} from "../../common/IPCConstantsToMain";
import {getToRenderIPCPerCoil, UD3ConfigOption} from "../../common/IPCConstantsToRenderer";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint, Icon} from "../TTWidgets";
import {actions} from "./Actions";
import {
    SOFT_START_CYCLES,
    SOFT_START_LEVEL_SHARE,
    suggestedSoftStartCurrent,
    suggestedSoftStartTime,
} from "./settings/SoftStartEditor";

/*
 * Setup assistant: goes through the settings a coil needs, step by step, with plain explanations; only the options the
 * connected UD3 actually has are shown. Nothing is sent before the last step, which shows what changes and sends it
 * (and saves it to the EEPROM). Opened from the Settings tab of a coil ("More") and offered when the UD3 reports an
 * EEPROM fault. It reads the settings on its own channel (udConfig); the Settings tab gets them read back after the
 * assistant has sent its changes.
 */

/** A value the assistant suggests for a field, worked out from the values of other fields */
interface Suggestion {
    value: string;
    // With its unit, for the button
    shown: string;
    // What it is based on
    why: string;
}

interface Field {
    name: string;
    label: string;
    explain: string;
    // get: the value of a setting as it stands in the assistant (undefined if the UD3 doesn't have it); option: this
    // field's setting. The suggestion is only offered (a button), never filled in by itself
    suggest?: (get: (name: string) => number | undefined, option: UD3ConfigOption) => Suggestion | undefined;
}

interface Step {
    title: string;
    intro: string;
    fields: Field[];
}

const STEPS: Step[] = [
    {
        fields: [{explain: 'Shown in Teslaterm and on the X-Touch, at most 15 characters. Use one that tells your ' +
                'coils apart.', label: 'Name of the coil', name: 'ud_name'}],
        intro: 'This assistant goes through the settings a UD3 needs to run a coil safely. Nothing is sent before ' +
            'the last step, where you see every change.',
        title: 'Name',
    },
    {
        fields: [
            {explain: 'Turns of the feedback current transformer (CT1) around the primary lead, e.g. 50 or 100.',
                label: 'Feedback CT turns', name: 'ct1_ratio'},
            {explain: 'Resistor on the feedback CT in ohms. Together with the turns it sets how the current is ' +
                    'measured: a wrong value makes all current limits wrong.', label: 'Feedback CT burden',
                name: 'ct1_burden'},
            {explain: '0: the second CT measures current, 1: a voltage measurement is used instead.',
                label: 'Bus CT type', name: 'ct2_type'},
            {explain: 'Turns of the bus current transformer (CT2).', label: 'Bus CT turns', name: 'ct2_ratio'},
            {explain: 'Burden resistor of the bus CT in ohms.', label: 'Bus CT burden', name: 'ct2_burden'},
        ],
        intro: 'The UD3 measures the primary current through current transformers. These values have to match your ' +
            'hardware, or every current limit is off.',
        title: 'Current transformers',
    },
    {
        fields: [
            {explain: 'The UD3 stops a pulse when the primary current reaches this. Stay well below what your bridge ' +
                    'can switch.', label: 'Max current', name: 'max_tr_current'},
            {explain: 'The current a pulse starts with at the lowest power. Usually a small part of the maximum.',
                label: 'Min current', name: 'min_tr_current'},
            {explain: 'Longest ontime of one pulse in µs. Longer pulses mean longer sparks and more stress.',
                label: 'Max ontime', name: 'max_tr_pw'},
            {explain: 'Highest pulse rate (interrupter frequency) in Hz.', label: 'Max pulse rate',
                name: 'max_tr_prf'},
            {explain: 'Highest share of the time the coil may fire, in %. This limits the average power; Music ' +
                    'mode duty faders are fractions of it.', label: 'Max duty cycle', name: 'max_tr_duty'},
        ],
        intro: 'The limits protect the coil: no setting in Teslaterm can go beyond them.',
        title: 'Limits',
    },
    {
        fields: [
            {explain: 'Resonant frequency of the coil in kHz (start value for the first cycles before the feedback ' +
                    'takes over). A wrong value can cause feedback errors.', label: 'Resonant frequency',
                name: 'start_freq'},
            {explain: 'Number of cycles driven at the start frequency before the feedback is used.',
                label: 'Start cycles', name: 'start_cycles'},
            {explain: 'Phase lead in ns to make up for the delays of the gate drive. Usually a few hundred ns.',
                label: 'Lead time', name: 'lead_time'},
            {explain: 'Feedback errors per second that stop the coil (0: off). They show missing or bad feedback.',
                label: 'Max feedback errors', name: 'max_fb_errors'},
            {explain: 'Current at which the UD3 switches from the start frequency to the feedback.',
                label: 'Min feedback current', name: 'min_fb_current'},
        ],
        intro: 'How the UD3 starts each pulse and follows the coil\'s resonance.',
        title: 'Feedback and start',
    },
    {
        fields: [
            {
                explain: 'The current limit a pulse starts with, in A. 0 keeps soft start off.',
                label: 'Soft start current',
                name: 'softstart_current',
                suggest: (get) => {
                    const max = get('max_tr_current');
                    if (!(max > 0)) {
                        return undefined;
                    }
                    const amps = Math.max(1, suggestedSoftStartCurrent(max));
                    return {
                        shown: `${amps} A`,
                        value: String(amps),
                        why: `${Math.round(SOFT_START_LEVEL_SHARE * 100)} % of the max current of ${max} A, a usual ` +
                            'starting point',
                    };
                },
            },
            {
                explain: 'How long a pulse keeps the soft start current limit, in µs. Only used while the soft ' +
                    'start current is above 0.',
                label: 'Soft start time',
                name: 'softstart_time',
                suggest: (get, option) => {
                    const kHz = get('start_freq');
                    const us = suggestedSoftStartTime(kHz, option.min ?? 5, option.max ?? 10000);
                    return us === undefined ? undefined : {
                        shown: `${us} µs`,
                        value: String(us),
                        why: `${SOFT_START_CYCLES} cycles of the resonant frequency of ${kHz} kHz`,
                    };
                },
            },
        ],
        intro: 'Optional. With soft start every pulse begins with a lower current limit and gets its normal limit a ' +
            'moment later. It helps coils whose sparks start in the wrong place (not at the breakout point) when a ' +
            'pulse begins at full power. If your sparks start where they should, or you don\'t know yet, leave the ' +
            'current at 0 (off); you can switch it on later in the Settings tab.',
        title: 'Soft start',
    },
    {
        fields: [
            {explain: 'The coil stops above this temperature of sensor 1, in °C.', label: 'Max temperature 1',
                name: 'temp1_max'},
            {explain: 'The fan switches on above this temperature of sensor 1, in °C.', label: 'Fan on at',
                name: 'temp1_setpoint'},
            {explain: 'The coil stops above this temperature of sensor 2, in °C.', label: 'Max temperature 2',
                name: 'temp2_max'},
            {explain: 'What sensor 2 switches: 0 nothing, 1 the fan, 3 relay 3, 4 relay 4.',
                label: 'Sensor 2 switches', name: 'temp2_mode'},
            {explain: 'Temperature of sensor 2 at which that output switches, in °C (0: off).',
                label: 'Sensor 2 switches at', name: 'temp2_setpoint'},
        ],
        intro: 'Temperature sensors protect the bridge; the fan output cools it.',
        title: 'Temperatures',
    },
    {
        fields: [
            {explain: 'How the bus is charged and switched (see the UD3 documentation for the schemes).',
                label: 'Power supply scheme', name: 'ps_scheme'},
            {explain: 'Time in ms the charge relay waits before bridging the precharge resistors.',
                label: 'Charge delay', name: 'charge_delay'},
            {explain: '1: the coil stops when the connection to the PC is lost (recommended).',
                label: 'Watchdog', name: 'watchdog'},
            {explain: 'How long the connection may be silent before the watchdog stops the coil, in ms.',
                label: 'Watchdog timeout', name: 'watchdog_timeout'},
        ],
        intro: 'Bus charging and the safety stop when Teslaterm loses the connection.',
        title: 'Power supply and safety',
    },
];

/** Same value, also written differently ("42" and "42.0") */
function sameValue(a: string, b: string) {
    const numeric = /^\s*-?[0-9.]+\s*$/;
    return a === b || (numeric.test(a) && numeric.test(b) && Number(a) === Number(b));
}

function changesOf(options: UD3ConfigOption[], edits: {[name: string]: string}) {
    return Object.entries(edits).filter(([name, value]) => {
        const current = options.find((o) => o.name === name)?.current;
        return current === undefined || !sameValue(current, value);
    });
}

export function SetupAssistant(props: {
    coil: CoilID | undefined, coilName: string, onHide: () => any,
    // "Measure…" next to the resonant frequency: hides the assistant and shows the coil's Tune tab (without it the
    // button is not shown). The assistant keeps what was entered until it is opened again for the same coil.
    onMeasure?: (coil: CoilID) => any,
}) {
    const {coil} = props;
    // The coil the assistant was left for with "Measure…": opening it again for that coil goes on where it was
    const measuring = useRef<CoilID>(undefined);
    const [options, setOptions] = useState<UD3ConfigOption[]>();
    const [edits, setEdits] = useState<{[name: string]: string}>({});
    const [step, setStep] = useState(0);
    const [done, setDone] = useState<string>();
    useEffect(() => {
        if (coil === undefined) {
            return;
        }
        const resumed = measuring.current === coil;
        measuring.current = undefined;
        setOptions(undefined);
        if (resumed) {
            // Back from the Tune tab: everything entered stays, except the resonant frequency, which is read from
            // the coil again (it was probably set there)
            setEdits((old) => Object.fromEntries(Object.entries(old).filter(([name]) => name !== 'start_freq')));
        } else {
            setEdits({});
            setStep(0);
            setDone(undefined);
        }
        actions.requestSettings(coil);
    }, [coil]);
    useIPCListener(getToRenderIPCPerCoil(coil ?? 0).udConfig, (received: UD3ConfigOption[]) => {
        if (coil !== undefined) {
            setOptions(received);
        }
    });
    // Only the steps with options this UD3 has, and only those options
    const steps = STEPS.map((s) => ({...s, fields: s.fields.filter((f) => options?.some((o) => o.name === f.name))}))
        .filter((s) => s.fields.length > 0);
    const last = steps.length;
    const changes = options ? changesOf(options, edits) : [];
    const send = (save: boolean) => {
        processIPC.send(getToMainIPCPerCoil(coil).commands.setParms, new Map(changes));
        if (save) {
            // After the values are in
            window.setTimeout(() => actions.saveEEPROM(coil), 500);
        }
        setDone(save ? 'The settings were sent and saved to the EEPROM.' :
            'The settings were sent. They are lost when the UD3 is switched off until you save them to the EEPROM.');
    };
    const current = steps[step];
    // A setting's value as it stands in the assistant, for the suggestions
    const valueOf = (name: string) => {
        const text = edits[name] ?? options?.find((o) => o.name === name)?.current;
        const number = Number(text);
        return text === undefined || text.trim() === '' || !Number.isFinite(number) ? undefined : number;
    };
    return <Modal show={coil !== undefined} onHide={props.onHide} size={'lg'} centered backdrop={'static'}>
        <Modal.Header closeButton>
            <Modal.Title>Setup assistant · {props.coilName}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
            {!options && <div className={'tt-empty-note'}>Reading the settings of the UD3…</div>}
            {options && <div className={'tt-assistant-steps'}>
                {[...steps.map((s) => s.title), 'Check and save'].map((title, i) => <span key={title}
                    className={'tt-assistant-step' + (i === step ? ' tt-assistant-step-on' : '') +
                        (i < step ? ' tt-assistant-step-done' : '')}>{i + 1}. {title}</span>)}
            </div>}
            {options && current && <>
                <p>{current.intro}</p>
                {current.fields.map((field) => {
                    const option = options.find((o) => o.name === field.name);
                    const value = edits[field.name] ?? option.current;
                    const changed = !sameValue(value, option.current);
                    const measure = field.name === 'start_freq' && props.onMeasure;
                    const suggestion = field.suggest?.(valueOf, option);
                    const useSuggestion = suggestion && !sameValue(value, suggestion.value);
                    return <div className={'tt-assistant-field' +
                        (measure || suggestion ? ' tt-assistant-field-action' : '')}
                        key={field.name}>
                        <label className={'tt-assistant-label'} htmlFor={'tt-as-' + field.name}>
                            {field.label}
                            <span className={'tt-quick-id'}>{field.name}</span>
                        </label>
                        <input
                            id={'tt-as-' + field.name}
                            className={'form-control form-control-sm tt-assistant-input' + (changed ? ' tt-quick-dirty' : '')}
                            value={value}
                            onChange={(ev) => setEdits({...edits, [field.name]: ev.target.value})}
                        />
                        {measure && <Hint hint={'Measure the resonant frequency with a frequency sweep: opens the ' +
                            'Tune tab of this coil. The assistant keeps everything you entered; come back with ' +
                            '"Setup assistant" in the Tune tab. The resonant frequency is then read from the coil ' +
                            'again, so a value typed here is replaced.'}>
                            <button type={'button'} className={'btn btn-outline-secondary btn-sm'} onClick={() => {
                                measuring.current = coil;
                                props.onMeasure(coil);
                            }}><Icon name={'soundwave'}/> Measure…</button>
                        </Hint>}
                        {suggestion && <Hint hint={useSuggestion ?
                            `Fills in ${suggestion.shown}: ${suggestion.why}. Nothing is sent before the last step.` :
                            `This is the suggested value: ${suggestion.why}.`}>
                            <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                                disabled={!useSuggestion}
                                onClick={() => setEdits({...edits, [field.name]: suggestion.value})}>
                                <Icon name={'magic'}/> Use {suggestion.shown}
                            </button>
                        </Hint>}
                        <div className={'tt-note'}>
                            {field.explain}
                            {suggestion && ` Suggested: ${suggestion.shown} (${suggestion.why}).`}
                            {option.min !== undefined && option.max !== undefined &&
                                ` (allowed: ${option.min} to ${option.max})`}
                            {changed && ` Was ${option.current}.`}
                        </div>
                    </div>;
                })}
            </>}
            {options && step === last && !done && <>
                <p>{changes.length === 0 ? 'Nothing was changed.' : 'These settings change:'}</p>
                {changes.length > 0 && <table className={'tt-shortcut-table'}><tbody>
                    {changes.map(([name, value]) => <tr key={name}>
                        <td>{STEPS.flatMap((s) => s.fields).find((f) => f.name === name)?.label ?? name}</td>
                        <td>{options.find((o) => o.name === name)?.current} → <b>{value}</b></td>
                    </tr>)}
                </tbody></table>}
                <p className={'tt-note'}>
                    Saving to the EEPROM keeps the settings when the UD3 is switched off (and clears an EEPROM fault).
                </p>
            </>}
            {done && <p><Icon name={'check-lg'}/> {done}</p>}
        </Modal.Body>
        <Modal.Footer>
            {!done && step > 0 && <button type={'button'} className={'btn btn-outline-secondary'}
                onClick={() => setStep(step - 1)}>Back</button>}
            {!done && options && step < last && <button type={'button'} className={'btn btn-primary'}
                onClick={() => setStep(step + 1)}>Next</button>}
            {!done && options && step === last && <>
                <Hint hint={'Send the changes without saving them permanently'}>
                    <button type={'button'} className={'btn btn-outline-secondary'} disabled={changes.length === 0}
                        onClick={() => send(false)}>Send only</button>
                </Hint>
                <button type={'button'} className={'btn btn-primary'} onClick={() => send(true)}>
                    <Icon name={'save'}/> {changes.length > 0 ? 'Send and save to EEPROM' : 'Save to EEPROM'}
                </button>
            </>}
            {done && <button type={'button'} className={'btn btn-primary'} onClick={props.onHide}>Close</button>}
        </Modal.Footer>
    </Modal>;
}
