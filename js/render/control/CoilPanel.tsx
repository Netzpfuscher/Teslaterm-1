import React, {useEffect, useState} from "react";
import {ConnectionStatus, getToRenderIPCPerCoil} from "../../common/IPCConstantsToRenderer";
import {useIPCListener} from "../TTComponent";
import {PopOutBar} from "../PopOutControls";
import {PopOutWindow, PoppedOutNote} from "../PopOutWindow";
import {Hint, Icon} from "../TTWidgets";
import {actions} from "./Actions";
import {CoilInfo, coilColor, coilName, isArmed, isConnected} from "./CoilModel";
import {StatusPill} from "./Controls";
import {QCWControls} from "./qcw/QCWControls";
import {SignalPanel} from "./SignalPanel";
import {SettingsTab} from "./settings/SettingsTab";
import {settingsStore, useSweepRunning, useUnsentSettings} from "./settings/SettingsStore";
import {ScreenModel} from "./ScreenModel";
import {Oscilloscope} from "./scope/Oscilloscope";
import {Terminal} from "./Terminal";
import {getTuneStore} from "./tune/TuneStore";
import {TuneView} from "./tune/TuneView";
import {CoilVersionHint} from "../updates/UpdateNotices";
import {onFibernetTabRequest, useFibernetState} from "../fibernet/FibernetStore";

type SubTab = 'scope' | 'tune' | 'console' | 'fibernet' | 'settings' | 'signals' | 'qcw';

// What the Fibernet tab says about the UD3 behind the Fibernet, if that is not "fine"
const FIBERNET_UD3_NOTES: {[state: string]: string} = {
    bootloader: 'Fibernet says the UD3 behind it runs only its bootloader (no firmware).',
    lost: 'Fibernet says the UD3 behind it stopped answering.',
    noid: 'Fibernet says the UD3 behind it has not answered since it was switched on.',
    waiting: 'Fibernet has just started and is still waiting for the UD3 behind it.',
};

export interface CoilPanelProps {
    model: ScreenModel;
    coil: CoilInfo;
    visible: boolean;
    // Settings were sent to the UD3 but not saved to its EEPROM yet
    eepromDirty: boolean;
    setEepromDirty: (dirty: boolean) => any;
    // Disconnect, after asking if settings are not saved yet
    requestDisconnect: () => any;
}

/** Tab of one coil: header with its safety controls, then scope, console, settings and signals as sub-tabs */
export function CoilPanel(props: CoilPanelProps) {
    const {coil, model} = props;
    const [chosenSub, setSub] = useState<SubTab>('scope');
    // Settings can't be changed during a show (tuning changes them)
    // Fibernet (the network interface) of this coil, if it has its own terminal (newer Fibernet firmware)
    const fibernet = useFibernetState(coil.id);
    const hasFibernetTab = !!fibernet?.fiberTerm;
    const sub: SubTab = ((chosenSub === 'settings' || chosenSub === 'tune') && model.showMode) ||
        (chosenSub === 'fibernet' && !hasFibernetTab) ? 'scope' : chosenSub;
    // "Open Fibernet terminal" of the recovery popup and the notice
    useEffect(() => onFibernetTabRequest(coil.id, () => setSub('fibernet')), [coil.id]);
    // The setup assistant's "Measure…" opens the Tune tab
    useEffect(() => getTuneStore(coil.id).onShowRequest(() => setSub('tune')), [coil.id]);
    // The settings and their unsent changes live outside this component (settings/SettingsStore.ts), so they stay
    // while another tab is shown; the UD3's settings arrive here whenever they were read
    useIPCListener(getToRenderIPCPerCoil(coil.id).coilSettings, (settings) => settingsStore(coil.id).receive(settings));
    const unsentSettings = useUnsentSettings(coil.id);
    // The UD3 can't save while a tuning sweep holds temporary values in its settings
    const sweepRunning = useSweepRunning(coil.id);
    // Scope and console can be shown in their own windows
    const [scopeOut, setScopeOut] = useState(false);
    const [consoleOut, setConsoleOut] = useState(false);
    const [tuneOut, setTuneOut] = useState(false);
    const ui = model.ui(coil.id);
    const connected = isConnected(coil);
    const scope = <Oscilloscope
        coil={coil.id}
        isQCW={coil.ud.isQCW}
        state={!connected ? 'nolink' : isArmed(coil) && model.firing(coil) ? 'live' : 'idle'}
    />;
    const terminal = <div className={'tt-console-wrap'}>
        <Terminal coil={coil.id} disabled={!connected || model.showMode}/>
        <div className={'tt-note'}>
            Type UD3 commands here ("help" lists them). ↑ / ↓ go through earlier commands, Tab completes a command or
            parameter name; both are handled by the UD3 itself.
        </div>
    </div>;
    const fibernetTerminal = hasFibernetTab && <div className={'tt-console-wrap'}>
        <Terminal coil={coil.id} fibernet disabled={!fibernet.open || model.showMode}/>
        <div className={'tt-note'}>
            This is the terminal of the Fibernet, the coil's network interface at {fibernet.address}, not of the UD3.
            It works even when the UD3 does not answer. Type "help" for its commands.
            {fibernet.ud3State && FIBERNET_UD3_NOTES[fibernet.ud3State] && <> {FIBERNET_UD3_NOTES[fibernet.ud3State]}</>}
            {!fibernet.open && ' The connection is closed: reconnect the coil to type here.'}
            {fibernet.open && model.showMode && ' Typing is switched off in Show mode.'}
        </div>
    </div>;
    const tune = <TuneView
        model={model}
        coil={coil}
        visible={tuneOut || (props.visible && sub === 'tune')}
        eepromDirty={props.eepromDirty}
        setEepromDirty={props.setEepromDirty}
        openConsole={() => setSub('console')}
    />;
    const subTab = (key: SubTab, icon: string, label: string, marker?: React.ReactNode) => <button
        type={'button'}
        className={'tt-subtab' + (sub === key ? ' tt-subtab-on' : '')}
        aria-pressed={sub === key}
        onClick={() => setSub(key)}
    ><Icon name={icon}/>{label}{marker}</button>;
    const connectionButton = (() => {
        switch (coil.connection) {
            case ConnectionStatus.IDLE:
                return <Hint hint={'Try to connect to this coil again'}>
                    <button type={'button'} className={'btn btn-outline-secondary'} onClick={() => actions.reconnect(coil.id)}>
                        <Icon name={'arrow-repeat'}/> Reconnect
                    </button>
                </Hint>;
            case ConnectionStatus.CONNECTED:
                return <Hint hint={'Disconnect from this coil'}>
                    <button type={'button'} className={'btn btn-outline-secondary'} onClick={props.requestDisconnect}>
                        <Icon name={'plug'}/> Disconnect
                    </button>
                </Hint>;
            default:
                return <button type={'button'} className={'btn btn-outline-secondary'} onClick={() => actions.disconnect(coil.id)}>
                    Abort
                </button>;
        }
    })();
    return <div className={'tt-coil-panel'} hidden={!props.visible}>
        <div className={'tt-coil-head'}>
            <span className={'tt-color-bar tt-color-bar-big'} style={{background: coilColor(coil.index)}}/>
            {/* Hover: the firmware and hardware the UD3 reports */}
            <CoilVersionHint coil={coil.id}>
                <span className={'tt-coil-title'}>{coilName(coil)}</span>
            </CoilVersionHint>
            <StatusPill status={model.status(coil)}/>
            {connected && coil.ud.killBitSet && <span className={'tt-kill-box'}>
                Kill bit set
                <Hint hint={'Clear the kill bit and faults so the coil can fire again'}>
                    <button type={'button'} className={'btn btn-danger btn-sm'} onClick={() => {
                        actions.setKill(coil.id, false);
                        model.log('info', 'Kill bit reset', coil.id);
                    }}>Reset kill bit</button>
                </Hint>
            </span>}
            <span className={'tt-spacer'}/>
            {connected && !coil.ud.killBitSet && <Hint hint={'Stop this coil from firing until the kill bit is reset'}>
                <button type={'button'} className={'btn tt-btn-outline-danger'} onClick={() => {
                    actions.setKill(coil.id, true);
                    model.log('warn', 'Kill bit set by hand', coil.id);
                }}>Set kill bit</button>
            </Hint>}
            <Hint hint={'Keep off: exclude this coil from arming, also from "Hold to arm all"'}>
                <button
                    type={'button'}
                    className={'btn btn-outline-secondary' + (ui.keptOff ? ' active' : '')}
                    aria-pressed={ui.keptOff}
                    onClick={() => model.setUI(coil.id, {keptOff: !ui.keptOff})}
                ><Icon name={ui.keptOff ? 'lock-fill' : 'unlock'}/> Keep off: {ui.keptOff ? 'on' : 'off'}</button>
            </Hint>
            <Hint hint={sweepRunning ?
                'A tuning sweep is running: the settings can be saved when it has ended' : props.eepromDirty ?
                'Settings were changed but not saved: they are lost when the UD3 is switched off. Click to save.' :
                'Save the current settings permanently in the UD3 (EEPROM)'}>
                <button
                    type={'button'}
                    className={'btn btn-outline-secondary' + (props.eepromDirty ? ' tt-btn-dirty' : '')}
                    disabled={!connected || model.showMode || sweepRunning}
                    onClick={() => {
                        actions.saveEEPROM(coil.id);
                        props.setEepromDirty(false);
                        model.log('info', 'Settings saved to EEPROM', coil.id);
                    }}
                >{props.eepromDirty && <span className={'tt-dirty-dot'}/>}Save to EEPROM</button>
            </Hint>
            {!model.showMode && connectionButton}
        </div>
        <div className={'tt-subtabs'}>
            {subTab('scope', 'graph-up', 'Scope')}
            {!model.showMode && <Hint hint={'Find the coil\'s resonance with a frequency sweep and set its start ' +
                'frequency'}>
                {subTab('tune', 'soundwave', 'Tune')}
            </Hint>}
            {subTab('console', 'terminal', 'Console')}
            {hasFibernetTab && <Hint hint={'Terminal of the Fibernet, the network interface between this computer ' +
                'and the UD3. It answers even when the UD3 does not; the Console tab is the UD3\'s own terminal.'}>
                {subTab('fibernet', 'hdd-network', 'Fibernet')}
            </Hint>}
            {!model.showMode && <Hint hint={unsentSettings > 0 ?
                `All settings of this UD3. ${unsentSettings} change${unsentSettings === 1 ? ' was' : 's were'} ` +
                    'made there but not sent to the UD3 yet.' :
                'All settings of this UD3 (tuning, limits, duty compressor, mains breaker, stereo …)'}>
                {subTab('settings', 'gear', 'Settings', unsentSettings > 0 &&
                    <span className={'tt-subtab-marker'}>{unsentSettings}</span>)}
            </Hint>}
            {subTab('signals', 'activity', 'Signals')}
            {coil.ud.isQCW && subTab('qcw', 'sliders', 'QCW')}
            <span className={'tt-spacer'}/>
            {(sub === 'scope' || sub === 'console' || sub === 'tune') && <Hint
                hint={sub === 'scope' ? 'Show the scope in its own window' :
                    sub === 'tune' ? 'Show the Tune view in its own window' : 'Show the console in its own window'}
                placement={'left'}
            >
                <button
                    type={'button'}
                    className={'tt-chip-btn'}
                    aria-label={'Pop out'}
                    disabled={sub === 'scope' ? scopeOut : sub === 'tune' ? tuneOut : consoleOut}
                    onClick={() => sub === 'scope' ? setScopeOut(true) : sub === 'tune' ? setTuneOut(true) :
                        setConsoleOut(true)}
                ><Icon name={'box-arrow-up-right'}/> Pop out</button>
            </Hint>}
        </div>
        <div className={'tt-coil-body' + (sub === 'settings' ? ' tt-coil-body-settings' : '')}>
            <div className={'tt-coil-scope'} hidden={sub !== 'scope'}>
                {scopeOut ?
                    <PoppedOutNote what={'The scope'} bringBack={() => setScopeOut(false)}/> :
                    scope}
            </div>
            <div className={'tt-coil-console'} hidden={sub !== 'console'}>
                {consoleOut ?
                    <PoppedOutNote what={'The console'} bringBack={() => setConsoleOut(false)}/> :
                    terminal}
            </div>
            {hasFibernetTab && <div className={'tt-coil-console'} hidden={sub !== 'fibernet'}>
                {fibernetTerminal}
            </div>}
            {sub === 'tune' && <div className={'tt-coil-scope'}>
                {tuneOut ? <PoppedOutNote what={'The Tune view'} bringBack={() => setTuneOut(false)}/> : tune}
            </div>}
            {tuneOut && <PopOutWindow
                title={`Tune · ${coilName(coil)}`}
                kind={'tune'}
                width={960}
                height={620}
                onClose={() => setTuneOut(false)}
            >
                <PopOutBar onDock={() => setTuneOut(false)}/>
                <div className={'tt-popout-scope'}>{tune}</div>
            </PopOutWindow>}
            {scopeOut && <PopOutWindow
                title={`Scope · ${coilName(coil)}`}
                kind={'scope'}
                width={960}
                height={620}
                onClose={() => setScopeOut(false)}
            >
                <PopOutBar onDock={() => setScopeOut(false)}/>
                <div className={'tt-popout-scope'}>{scope}</div>
            </PopOutWindow>}
            {consoleOut && <PopOutWindow
                title={`Console · ${coilName(coil)}`}
                kind={'console'}
                width={860}
                height={540}
                onClose={() => setConsoleOut(false)}
            >
                <PopOutBar onDock={() => setConsoleOut(false)}/>
                <div className={'tt-popout-console'}>{terminal}</div>
            </PopOutWindow>}
            {coil.ud.isQCW && sub === 'qcw' && <QCWControls coil={coil.id}/>}
            {sub === 'signals' && (isConnected(coil) ?
                <SignalPanel coil={coil.id} active={props.visible}/> :
                <div className={'tt-empty-note'}>Connect to {coilName(coil)} to see its signals.</div>)}
            {sub === 'settings' && <SettingsTab
                coil={coil}
                visible={props.visible}
                openAssistant={() => model.openAssistant(coil.id)}
                onSent={(saved) => {
                    props.setEepromDirty(!saved);
                    model.log('info', saved ? 'Settings changed and saved to EEPROM' : 'Settings changed', coil.id);
                }}
            />}
        </div>
    </div>;
}
