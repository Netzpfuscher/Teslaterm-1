import React, {useContext, useRef, useState} from "react";
import {Modal} from "react-bootstrap";
import {ConnectionStatus, getToRenderIPCPerCoil, UD3ConfigOption} from "../../common/IPCConstantsToRenderer";
import {TTConfig} from "../../common/TTConfig";
import {UIConfigContext} from "../Contexts";
import {useIPCListener} from "../TTComponent";
import {PopOutBar} from "../PopOutControls";
import {PopOutWindow, PoppedOutNote} from "../PopOutWindow";
import {Hint, Icon} from "../TTWidgets";
import {actions} from "./Actions";
import {CoilInfo, coilColor, coilName, isArmed, isConnected} from "./CoilModel";
import {StatusPill} from "./Controls";
import {QCWControls} from "./qcw/QCWControls";
import {SignalPanel} from "./SignalPanel";
import {QuickSettingsPanel, QuickSettingsPending} from "./QuickSettings";
import {assistantOpenFor} from "./SetupAssistant";
import {ScreenModel} from "./ScreenModel";
import {Oscilloscope} from "./scope/Oscilloscope";
import {Terminal} from "./Terminal";
import {UD3Config} from "./UD3Config";

type SubTab = 'scope' | 'console' | 'quick' | 'signals' | 'qcw';

export interface CoilPanelProps {
    model: ScreenModel;
    coil: CoilInfo;
    visible: boolean;
    ttConfig: TTConfig;
    // Settings were sent to the UD3 but not saved to its EEPROM yet
    eepromDirty: boolean;
    setEepromDirty: (dirty: boolean) => any;
    // Disconnect, after asking if settings are not saved yet
    requestDisconnect: () => any;
}

/** Tab of one coil: header with its safety controls and settings, scope and console */
export function CoilPanel(props: CoilPanelProps) {
    const {coil, model} = props;
    const [sub, setSubNow] = useState<SubTab>('scope');
    // Leaving Quick settings with unsent changes: asks first (the sub-tab to go to)
    const quickPending = useRef<QuickSettingsPending>(undefined);
    const [leaveTo, setLeaveTo] = useState<SubTab>();
    const setSub = (key: SubTab) => {
        if (sub === 'quick' && key !== 'quick' && (quickPending.current?.count ?? 0) > 0) {
            setLeaveTo(key);
        } else {
            setSubNow(key);
        }
    };
    const leave = (what: 'send' | 'discard' | 'stay') => {
        if (what === 'send') {
            quickPending.current?.send();
        } else if (what === 'discard') {
            quickPending.current?.discard();
        }
        if (what !== 'stay' && leaveTo) {
            setSubNow(leaveTo);
        }
        setLeaveTo(undefined);
    };
    // Scope and console can be shown in their own windows
    const [scopeOut, setScopeOut] = useState(false);
    const [consoleOut, setConsoleOut] = useState(false);
    const [settings, setSettings] = useState<UD3ConfigOption[]>(undefined);
    // While the setup assistant is open for this coil, the settings are for it, not for the settings window
    useIPCListener(getToRenderIPCPerCoil(coil.id).udConfig, (received: UD3ConfigOption[]) => {
        if (!assistantOpenFor.has(coil.id)) {
            setSettings(received);
        }
    });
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
    const subTab = (key: SubTab, icon: string, label: string) => <button
        type={'button'}
        className={'tt-subtab' + (sub === key ? ' tt-subtab-on' : '')}
        aria-pressed={sub === key}
        onClick={() => setSub(key)}
    ><Icon name={icon}/>{label}</button>;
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
            <span className={'tt-coil-title'}>{coilName(coil)}</span>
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
            <Hint hint={'All settings of this UD3 (limits, feedback, network …)'}>
                <button
                    type={'button'}
                    className={'btn btn-outline-secondary'}
                    disabled={!connected || model.showMode}
                    onClick={() => actions.requestSettings(coil.id)}
                ><Icon name={'gear'}/> Settings</button>
            </Hint>
            <Hint hint={props.eepromDirty ?
                'Settings were changed but not saved: they are lost when the UD3 is switched off. Click to save.' :
                'Save the current settings permanently in the UD3 (EEPROM)'}>
                <button
                    type={'button'}
                    className={'btn btn-outline-secondary' + (props.eepromDirty ? ' tt-btn-dirty' : '')}
                    disabled={!connected || model.showMode}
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
            {subTab('console', 'terminal', 'Console')}
            {!model.showMode && subTab('quick', 'sliders2', 'Quick settings')}
            {subTab('signals', 'activity', 'Signals')}
            {coil.ud.isQCW && subTab('qcw', 'sliders', 'QCW')}
            <span className={'tt-spacer'}/>
            {(sub === 'scope' || sub === 'console') && <Hint
                hint={sub === 'scope' ? 'Show the scope in its own window' : 'Show the console in its own window'}
                placement={'left'}
            >
                <button
                    type={'button'}
                    className={'tt-chip-btn'}
                    aria-label={'Pop out'}
                    disabled={sub === 'scope' ? scopeOut : consoleOut}
                    onClick={() => sub === 'scope' ? setScopeOut(true) : setConsoleOut(true)}
                ><Icon name={'box-arrow-up-right'}/> Pop out</button>
            </Hint>}
        </div>
        <div className={'tt-coil-body'}>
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
            {sub === 'quick' && !model.showMode && <QuickSettingsPanel
                coil={coil}
                visible={props.visible}
                onPending={(pending) => quickPending.current = pending}
                onSent={() => {
                    props.setEepromDirty(true);
                    model.log('info', 'Settings changed', coil.id);
                }}
            />}
        </div>
        <Modal show={leaveTo !== undefined} onHide={() => leave('stay')} centered>
            <Modal.Header>
                <Modal.Title>Send the changed settings to {coilName(coil)}?</Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {quickPending.current?.count ?? 0} changed value{(quickPending.current?.count ?? 0) === 1 ? '' : 's'} in
                Quick settings {(quickPending.current?.count ?? 0) === 1 ? 'was' : 'were'} not sent to the UD3 yet.
            </Modal.Body>
            <Modal.Footer>
                <button type={'button'} className={'btn btn-primary'} autoFocus onClick={() => leave('send')}>
                    <Icon name={'send'}/> Send
                </button>
                <button type={'button'} className={'btn btn-outline-secondary'} onClick={() => leave('discard')}>
                    Discard
                </button>
                <button type={'button'} className={'btn btn-outline-secondary'} onClick={() => leave('stay')}>
                    Stay here
                </button>
            </Modal.Footer>
        </Modal>
        <Modal show={settings !== undefined} size={'xl'} onHide={() => setSettings(undefined)}>
            <Modal.Body>
                {settings && <UD3Config
                    original={settings}
                    close={() => setSettings(undefined)}
                    openAssistant={() => {
                        setSettings(undefined);
                        model.openAssistant(coil.id);
                    }}
                    ttConfig={props.ttConfig}
                    coil={coil.id}
                    onSent={(saved) => {
                        props.setEepromDirty(!saved);
                        model.log('info', saved ? 'Settings changed and saved to EEPROM' : 'Settings changed', coil.id);
                    }}
                />}
            </Modal.Body>
        </Modal>
    </div>;
}
