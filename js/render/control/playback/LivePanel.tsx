import React, {useContext, useEffect, useSyncExternalStore} from "react";
import {UIConfigContext} from "../../Contexts";
import {IPC_CONSTANTS_TO_MAIN} from "../../../common/IPCConstantsToMain";
import {processIPC} from "../../ipc/IPCProvider";
import {Hint, Icon} from "../../TTWidgets";

/*
 * Live mode: MIDI from a keyboard or program on this computer plays on the coils (main/midi/MidiComms.ts
 * playLiveMidi). The input stays open while Teslaterm runs (also on other tabs); the main process only plays it in
 * Live mode. The chosen input is remembered and opened again when it shows up (e.g. a keyboard plugged in later).
 */

const STORAGE_KEY = 'tt.live.input';

interface LiveInputState {
    inputs: string[];
    selected?: string;
    error?: string;
}

let state: LiveInputState = {inputs: [], selected: loadSelected()};
let access: MIDIAccess | undefined;
let requested = false;
const listeners = new Set<() => any>();

function loadSelected() {
    try {
        return localStorage.getItem(STORAGE_KEY) || undefined;
    } catch (e) {
        return undefined;
    }
}

function update(patch: Partial<LiveInputState>) {
    state = {...state, ...patch};
    listeners.forEach((l) => l());
}

function forward(message: MIDIMessageEvent) {
    if (message.data) {
        processIPC.send(IPC_CONSTANTS_TO_MAIN.midiMessage, message.data);
    }
}

/** Listens to the chosen input only */
function attach() {
    if (!access) {
        return;
    }
    const inputs: string[] = [];
    for (const input of access.inputs.values()) {
        inputs.push(input.name || input.id);
        input.onmidimessage = (input.name || input.id) === state.selected ? forward : null;
    }
    update({inputs});
}

function requestAccess() {
    if (requested) {
        return;
    }
    requested = true;
    if (!navigator.requestMIDIAccess) {
        update({error: 'MIDI input is not available here'});
        return;
    }
    navigator.requestMIDIAccess().then((result) => {
        access = result;
        access.onstatechange = attach;
        attach();
    }).catch((e) => update({error: `No access to MIDI inputs: ${e?.message || e}`}));
}

export function selectLiveInput(name: string | undefined) {
    try {
        if (name) {
            localStorage.setItem(STORAGE_KEY, name);
        } else {
            localStorage.removeItem(STORAGE_KEY);
        }
    } catch (e) {
        // Only a convenience
    }
    update({selected: name});
    attach();
}

/** @param open the MIDI devices of this computer may be opened (advanced option: it occupies all of them) */
export function useLiveInput(open: boolean) {
    useEffect(() => {
        if (open) {
            requestAccess();
        }
    }, [open]);
    return useSyncExternalStore((l) => {
        listeners.add(l);
        return () => listeners.delete(l);
    }, () => state);
}

/** The input chooser at the top of the Live panel */
export function LiveInputBar() {
    const config = useContext(UIConfigContext);
    const enabled = !!config?.advancedOptions.enableMIDIInput;
    const network = !!config?.advancedOptions.midiOptions.runMidiServer;
    const input = useLiveInput(enabled);
    const present = !!input.selected && input.inputs.includes(input.selected);
    if (!enabled) {
        return <div className={'tt-live-bar'}>
            <Icon name={'keyboard'}/>
            <span className={'tt-note'}>
                {network ? 'Network MIDI (RTP-MIDI) plays here. ' : ''}To play from a MIDI keyboard or program on this
                computer, switch on "Use MIDI devices on this computer" in the advanced options of the connect screen
                (Teslaterm then occupies all MIDI ports of this computer).
            </span>
        </div>;
    }
    return <div className={'tt-live-bar'}>
        <Icon name={'keyboard'}/>
        <Hint hint={'The MIDI keyboard or program on this computer whose notes play on the coils (only in Live mode)'}>
            <span className={'tt-field-label'}>MIDI input</span>
        </Hint>
        <select
            className={'form-select form-select-sm tt-live-select'}
            aria-label={'MIDI input'}
            value={input.selected ?? ''}
            onChange={(ev) => selectLiveInput(ev.target.value || undefined)}
        >
            <option value={''}>None</option>
            {input.selected && !present && <option value={input.selected}>{input.selected} (not connected)</option>}
            {input.inputs.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <span className={'tt-note'}>
            {input.error ?? (input.inputs.length === 0 ? 'No MIDI input found: connect a keyboard or start a virtual ' +
                'MIDI port.' : input.selected && !present ? 'Waiting for the input to be connected.' :
                'The faders scale the input\'s volume; a sound preset chosen for a channel replaces the program ' +
                'changes of the input.')}
        </span>
    </div>;
}
