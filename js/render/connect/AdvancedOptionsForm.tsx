import {webUtils} from "electron";
import React, {useRef, useState} from "react";
import {Collapse, Form} from "react-bootstrap";
import {AdvancedOptions, MidiConfig, NetSidConfig, PhysicalMixerConfig, PhysicalMixerType} from "../../common/Options";
import {Hint, Icon} from "../TTWidgets";

export interface AdvancedOptionsProps {
    options: AdvancedOptions;
    setOptions: (newOptions: AdvancedOptions) => any;
    // The X-Touch only does something in show mode
    multipleCoils: boolean;
}

interface OptionRowProps {
    id: string;
    title: string;
    description: string;
    hint?: string;
    enabled: boolean;
    setEnabled: (enabled: boolean) => any;
    disabled?: boolean;
    children?: React.ReactNode;
}

/** An on/off switch with an explanation, plus settings that are only shown while it is on */
function OptionRow(props: OptionRowProps) {
    return <div className={'tt-option-row' + (props.disabled ? ' tt-option-row-disabled' : '')}>
        <Hint hint={props.hint} placement={'left'} className={'tt-option-row-main'}>
            <Form.Check
                type={'switch'}
                id={props.id}
                checked={props.enabled}
                disabled={props.disabled}
                onChange={(ev) => props.setEnabled(ev.target.checked)}
                label={<span>
                    <span className={'tt-option-title'}>{props.title}</span>
                    <span className={'tt-option-desc'}>{props.description}</span>
                </span>}
            />
        </Hint>
        {props.enabled && props.children && <div className={'tt-option-settings'}>{props.children}</div>}
    </div>;
}

function SmallField(props: {id: string, label: string, hint?: string, children: React.ReactNode}) {
    return <div className={'tt-field'}>
        <Form.Label htmlFor={props.id} className={'tt-field-label'}>
            {props.label}
            {props.hint && <Hint hint={props.hint}><Icon name={'question-circle'} className={'tt-field-help'}/></Hint>}
        </Form.Label>
        {props.children}
    </div>;
}

function NumberInput(props: {id: string, value: number, set: (v: number) => any}) {
    return <Form.Control
        id={props.id}
        type={'number'}
        size={'sm'}
        min={1}
        max={65535}
        value={Number.isFinite(props.value) ? props.value : ''}
        onChange={(ev) => props.set(Number.parseInt(ev.target.value, 10))}
    />;
}

/** @return short names of the options that are switched on, for the summary of the collapsed section */
function activeOptionNames(options: AdvancedOptions, multipleCoils: boolean): string[] {
    const active: string[] = [];
    if (options.vmsFile) { active.push('VMS file'); }
    if (options.sidSongLengthsFile) { active.push('SID lengths'); }
    if (options.enableMIDIInput) { active.push('MIDI devices'); }
    if (options.midiOptions.runMidiServer) { active.push('Network MIDI'); }
    if (options.netSidOptions.enabled) { active.push('NetSID'); }
    if (multipleCoils && options.mixerOptions.type !== PhysicalMixerType.none) { active.push('X-Touch'); }
    return active;
}

/**
 * Optional ways to feed music into Teslaterm and control it, which apply to the whole session rather than one coil.
 * Collapsed by default since most users never need them.
 */
export function AdvancedOptionsForm(props: AdvancedOptionsProps) {
    const [expanded, setExpanded] = useState(false);
    const options = props.options;
    const set = (update: Partial<AdvancedOptions>) => props.setOptions({...options, ...update});
    const setMidi = (update: Partial<MidiConfig>) => set({midiOptions: {...options.midiOptions, ...update}});
    const setSid = (update: Partial<NetSidConfig>) => set({netSidOptions: {...options.netSidOptions, ...update}});
    const setMixer = (update: Partial<PhysicalMixerConfig>) => set({
        mixerOptions: {...options.mixerOptions, ...update},
    });
    const active = activeOptionNames(options, props.multipleCoils);
    const vmsPicker = useRef<HTMLInputElement>(null);
    const lengthsPicker = useRef<HTMLInputElement>(null);
    const xTouchOn = options.mixerOptions.type === PhysicalMixerType.behringer_x_touch;
    return <div className={'tt-advanced' + (expanded ? ' tt-advanced-open' : '')}>
        <button
            type={'button'}
            className={'tt-advanced-toggle'}
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
        >
            <Icon name={'chevron-right'} className={'tt-advanced-chevron'}/>
            <span className={'tt-advanced-title'}>Advanced options</span>
            <span className={'tt-advanced-summary'}>
                {active.length > 0 ? active.join(' · ') : 'Music inputs and mixer console'}
            </span>
        </button>
        <Collapse in={expanded}>
            <div>
                <div className={'tt-advanced-body'}>
                    <input
                        ref={vmsPicker}
                        type={'file'}
                        accept={'.tcf,.json,.mcf'}
                        style={{display: 'none'}}
                        onChange={(ev) => {
                            const file = ev.target.files?.[0];
                            ev.target.value = '';
                            if (file) {
                                set({vmsFile: webUtils.getPathForFile(file)});
                            }
                        }}
                    />
                    <OptionRow
                        id={'adv-vms-file'}
                        title={'VMS presets from a file'}
                        description={'Load these sound presets at every start instead of the built-in default.'}
                        hint={'Teslaterm starts with these presets and checks on connect that the coils hold them. ' +
                            'Opening other presets later replaces them until Teslaterm is restarted.'}
                        enabled={!!options.vmsFile}
                        setEnabled={(on) => on ? vmsPicker.current?.click() : set({vmsFile: undefined})}
                    >
                        <span className={'tt-vms-file-path'} title={options.vmsFile}>
                            {options.vmsFile?.replace(/^.*[\\/]/, '')}
                        </span>
                        <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                            onClick={() => vmsPicker.current?.click()}>Choose…</button>
                    </OptionRow>
                    <input
                        ref={lengthsPicker}
                        type={'file'}
                        accept={'.md5,.txt'}
                        style={{display: 'none'}}
                        onChange={(ev) => {
                            const file = ev.target.files?.[0];
                            ev.target.value = '';
                            if (file) {
                                set({sidSongLengthsFile: webUtils.getPathForFile(file)});
                            }
                        }}
                    />
                    <OptionRow
                        id={'adv-sid-lengths'}
                        title={'SID song lengths (HVSC)'}
                        description={'Use the HVSC song length database (Songlengths.md5) for the length of .sid tunes.'}
                        hint={'The file comes with the High Voltage SID Collection (DOCUMENTS/Songlengths.md5). ' +
                            'Without it, or for tunes not in it, Teslaterm finds the length by playing the tune ' +
                            'through quickly (up to 4 minutes).'}
                        enabled={!!options.sidSongLengthsFile}
                        setEnabled={(on) => on ? lengthsPicker.current?.click() : set({sidSongLengthsFile: undefined})}
                    >
                        <span className={'tt-vms-file-path'} title={options.sidSongLengthsFile}>
                            {options.sidSongLengthsFile?.replace(/^.*[\\/]/, '')}
                        </span>
                        <button type={'button'} className={'btn btn-outline-secondary btn-sm'}
                            onClick={() => lengthsPicker.current?.click()}>Choose…</button>
                    </OptionRow>
                    <OptionRow
                        id={'adv-midi-input'}
                        title={'Use MIDI devices on this computer'}
                        description={'Play the coil live from a MIDI keyboard or other MIDI device.'}
                        hint={'Note: due to a Chromium limitation Teslaterm then occupies all MIDI ports of this ' +
                            'computer, which can get in the way of other programs or external interrupters.'}
                        enabled={options.enableMIDIInput}
                        setEnabled={(enableMIDIInput) => set({enableMIDIInput})}
                    />
                    <OptionRow
                        id={'adv-rtpmidi'}
                        title={'Network MIDI (RTP-MIDI)'}
                        description={'Receive MIDI from other computers or a DAW over the network.'}
                        hint={'Starts an RTP-MIDI / AppleMIDI session that other devices can connect to, ' +
                            'e.g. with rtpMIDI on Windows or Audio MIDI Setup on macOS.'}
                        enabled={options.midiOptions.runMidiServer}
                        setEnabled={(runMidiServer) => setMidi({runMidiServer})}
                    >
                        <SmallField id={'adv-rtpmidi-port'} label={'Port'} hint={'Default: 12001'}>
                            <NumberInput
                                id={'adv-rtpmidi-port'}
                                value={options.midiOptions.port}
                                set={(port) => setMidi({port})}
                            />
                        </SmallField>
                        <SmallField
                            id={'adv-rtpmidi-local'}
                            label={'Session name'}
                            hint={'Name of the MIDI session shown to the devices that connect'}
                        >
                            <Form.Control
                                id={'adv-rtpmidi-local'}
                                size={'sm'}
                                value={options.midiOptions.localName}
                                onChange={(ev) => setMidi({localName: ev.target.value})}
                            />
                        </SmallField>
                        <SmallField
                            id={'adv-rtpmidi-bonjour'}
                            label={'Network name'}
                            hint={'Name under which Teslaterm is announced on the network (Bonjour / mDNS)'}
                        >
                            <Form.Control
                                id={'adv-rtpmidi-bonjour'}
                                size={'sm'}
                                value={options.midiOptions.bonjourName}
                                onChange={(ev) => setMidi({bonjourName: ev.target.value})}
                            />
                        </SmallField>
                    </OptionRow>
                    <OptionRow
                        id={'adv-netsid'}
                        title={'NetSID server'}
                        description={'Play C64 SID music sent over the network, e.g. from ACID64.'}
                        hint={'Emulates a network SID device: SID players that support NetSID can send their ' +
                            'music to the coil.'}
                        enabled={options.netSidOptions.enabled}
                        setEnabled={(enabled) => setSid({enabled})}
                    >
                        <SmallField id={'adv-netsid-port'} label={'Port'} hint={'Default: 6581'}>
                            <NumberInput
                                id={'adv-netsid-port'}
                                value={options.netSidOptions.port}
                                set={(port) => setSid({port})}
                            />
                        </SmallField>
                    </OptionRow>
                    <OptionRow
                        id={'adv-xtouch'}
                        title={'Connect X-Touch console'}
                        description={props.multipleCoils ?
                            'Control the show mixer with the faders of a Behringer X-Touch.' :
                            'Only available when connecting to more than one coil (show mode).'}
                        hint={'The X-Touch is connected over the network and controls the volume faders of the ' +
                            'show mixer, which is only used with more than one coil.'}
                        enabled={xTouchOn}
                        disabled={!props.multipleCoils}
                        setEnabled={(on) => setMixer({
                            type: on ? PhysicalMixerType.behringer_x_touch : PhysicalMixerType.none,
                        })}
                    >
                        <SmallField id={'adv-xtouch-ip'} label={'IP address'} hint={'IP address of the X-Touch'}>
                            <Form.Control
                                id={'adv-xtouch-ip'}
                                size={'sm'}
                                value={options.mixerOptions.ip}
                                onChange={(ev) => setMixer({ip: ev.target.value})}
                            />
                        </SmallField>
                        <SmallField id={'adv-xtouch-port'} label={'Port'} hint={'Default: 5004'}>
                            <NumberInput
                                id={'adv-xtouch-port'}
                                value={options.mixerOptions.port}
                                set={(port) => setMixer({port})}
                            />
                        </SmallField>
                    </OptionRow>
                </div>
            </div>
        </Collapse>
    </div>;
}
