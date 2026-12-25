import React from "react";
import {Hint, Icon} from "../../TTWidgets";
import {CoilSettingsState, SettingsStore} from "./SettingsStore";

/*
 * Parts shared by the visual editors of the Settings tab. A visual editor sits at the top of its section and edits the
 * same pending values as the plain rows below it (SettingsStore): nothing is sent before "Send".
 */

export interface EditorProps {
    state: CoilSettingsState;
    store: SettingsStore;
    // The UD3's name (for what Teslaterm remembers per UD3)
    coilKey: string;
    // Values of the UD3 itself were sent to it (and are not in its EEPROM yet)
    onSent: () => any;
}

export function hasOptions(state: CoilSettingsState, names: string[]) {
    return names.every((name) => state.options?.some((o) => o.name === name));
}

export function editorNumber(store: SettingsStore, name: string) {
    return Number(store.value(name)) || 0;
}

/** One set of buttons per visual editor: back to the defaults, back to the UD3's values, send only this editor */
export function EditorTools(props: EditorProps & {
    // The settings of this editor
    names: string[],
    defaults: {[name: string]: string},
    // What the defaults are, in words
    defaultsText: string,
    // Where the values go, if not to the UD3
    target?: string,
}) {
    const {store, names} = props;
    const changed = store.changedNames(names).length;
    const present = names.filter((name) => props.state.options?.some((o) => o.name === name));
    const atDefault = present.every((name) => props.defaults[name] === undefined ||
        Number(store.value(name)) === Number(props.defaults[name]));
    return <span className={'tt-option-tools'}>
        <Hint hint={`Back to the defaults (${props.defaultsText}); not sent yet`}>
            <button type={'button'} className={'tt-icon-btn'} aria-label={'Defaults'} disabled={atDefault}
                onClick={() => store.editAll(Object.fromEntries(
                    present.filter((name) => props.defaults[name] !== undefined).map((n) => [n, props.defaults[n]]),
                ))}>
                <Icon name={'arrow-counterclockwise'}/>
            </button>
        </Hint>
        <Hint hint={changed > 0 ? `Back to the values the UD3 has (drops ${changed} changed here)` : 'Nothing changed here'}>
            <button type={'button'} className={'tt-icon-btn'} aria-label={'Drop the changes'} disabled={changed === 0}
                onClick={() => store.discard(names)}>
                <Icon name={'x-lg'}/>
            </button>
        </Hint>
        <Hint hint={props.state.sweepRunning ? 'A tuning sweep is running: values can be sent when it has ended' :
            changed > 0 ?
            `Send only these ${changed} changed value${changed === 1 ? '' : 's'} ${props.target ?? 'to the UD3. ' +
                'Save them to its EEPROM to keep them after a restart'}` : 'Nothing changed here'}>
            <button type={'button'} className={'tt-icon-btn' + (changed > 0 ? ' tt-icon-btn-accent' : '')}
                aria-label={'Send'} disabled={changed === 0 || props.state.sweepRunning} onClick={() => {
                    if (store.send(false, names)) {
                        props.onSent();
                    }
                }}>
                <Icon name={'upload'}/>
            </button>
        </Hint>
    </span>;
}

/** A slider of a visual editor: plain name with the UD3's name, the slider, and the value in plain units */
export function EditorSlider(props: {
    store: SettingsStore,
    name: string,
    label: string,
    hint: string,
    min: number,
    max: number,
    step?: number,
    // The value in plain words
    shown: string,
    disabled?: boolean,
    // Double-click sets this
    reset?: number,
    // The raw name is not a UD3 setting (Teslaterm's own): don't call it one
    local?: boolean,
}) {
    const {store, name} = props;
    return <label className={'tt-quick-row'}>
        <Hint hint={props.hint + (props.local ? '' : ` (UD3 setting "${name}")`) +
            (props.reset !== undefined ? ' Double-click the slider to reset it.' : '')}>
            <span className={'tt-quick-name'}>{props.label}<span className={'tt-quick-id'}>{name}</span></span>
        </Hint>
        <input
            type={'range'}
            className={'form-range tt-quick-range'}
            min={props.min}
            max={props.max}
            step={props.step ?? 1}
            value={editorNumber(store, name)}
            disabled={props.disabled}
            aria-valuetext={props.shown}
            onChange={(ev) => store.edit(name, ev.target.value)}
            onDoubleClick={() => props.reset !== undefined && store.edit(name, String(props.reset))}
        />
        <span className={'tt-quick-value'}>{props.shown}</span>
    </label>;
}

/** Frame of a visual editor: a head line (switches, tools), then the picture next to the controls */
export function EditorFrame(props: {head: React.ReactNode, tools: React.ReactNode, note?: React.ReactNode,
    picture: React.ReactNode, children: React.ReactNode}) {
    return <div className={'tt-set-visual'}>
        <div className={'tt-set-visual-head'}>
            <span className={'tt-set-visual-tag'}><Icon name={'easel2'}/> Visual editor</span>
            {props.head}
            <span className={'tt-spacer'}/>
            {props.tools}
        </div>
        {props.note && <div className={'tt-note'}>{props.note}</div>}
        <div className={'tt-set-visual-body'}>
            <div className={'tt-set-visual-picture'}>{props.picture}</div>
            <div className={'tt-set-visual-controls'}>{props.children}</div>
        </div>
    </div>;
}
