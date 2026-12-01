import React, {useState} from "react";
import {Dropdown} from "react-bootstrap";
import {MainView} from "../../common/UIConfig";
import {TTDropdown} from "../TTDropdown";
import {Hint, Icon} from "../TTWidgets";
import {actions} from "./Actions";
import {CoilInfo, isArmed, isConnected} from "./CoilModel";
import {HoldButton} from "./Controls";
import {PreviewBadge} from "./FaderBank";
import {isPaused, isPlaying, PlayMode, ScreenModel} from "./ScreenModel";

const ARM_ALL_MS = 1500;

export interface TopBarProps {
    model: ScreenModel;
    setMode: (mode: PlayMode) => any;
    trRunning: boolean;
    onEmergencyStop: () => any;
    saveFlightLog: () => any;
    scriptName?: string;
    startScript: () => any;
    stopScript: () => any;
    darkMode: boolean;
    setDarkMode: (dark: boolean) => any;
    openShowOptions: () => any;
    disconnectAll: () => any;
    backToConnect?: () => any;
    view: MainView;
    setView: (view: MainView) => any;
    // Standard view: alarms bell in the bar (the advanced view has the sidebar instead)
    alarmBell?: React.ReactNode;
}

function armable(model: ScreenModel, coil: CoilInfo) {
    return isConnected(coil) && coil.ud.busControllable && !coil.ud.killBitSet && !model.ui(coil.id).keptOff &&
        !isArmed(coil);
}

export function TopBar(props: TopBarProps) {
    const {model} = props;
    const [modeMessage, setModeMessage] = useState(false);
    const [viewMessage, setViewMessage] = useState(false);
    const killed = model.coils.filter((c) => isConnected(c) && c.ud.killBitSet);
    const anyArmed = model.coils.some(isArmed);
    // A paused song counts too: switching modes would change what Play does when it continues
    const outputRunning = isPlaying(model.media) || isPaused(model.media) || props.trRunning;
    const setMode = (mode: PlayMode) => {
        if (mode === model.mode) {
            return;
        }
        if (outputRunning) {
            setModeMessage(true);
            window.setTimeout(() => setModeMessage(false), 2500);
        } else {
            props.setMode(mode);
        }
    };
    const modeButton = (mode: PlayMode, icon: string, label: string, hint: string) => <Hint placement={'bottom'} hint={hint}>
        <button
            type={'button'}
            className={'tt-seg-btn' + (model.mode === mode ? ' tt-seg-btn-on' : '')}
            aria-pressed={model.mode === mode}
            onClick={() => setMode(mode)}
        ><Icon name={icon}/>{label}</button>
    </Hint>;
    return <div className={'tt-topbar'}>
        <Hint placement={'bottom'} hint={'Emergency stop: sets the kill bit on every coil, disarms them and stops playback and TR. ' +
            'Shortcut: Esc'}>
            <button type={'button'} className={'tt-estop'} onClick={props.onEmergencyStop}>
                <Icon name={'sign-stop'}/>E-stop<span className={'tt-kbd'}>Esc</span>
            </button>
        </Hint>
        <Hint placement={'bottom'} hint={killed.length > 0 ?
            killed.length === 1 ? 'Reset the kill bit of the coil that has it set' : `Reset the kill bit of all ${killed.length} coils that have it set` :
            'No coil has its kill bit set'}>
            <button
                type={'button'}
                className={'tt-bar-btn' + (killed.length > 0 ? ' tt-bar-btn-danger' : '')}
                disabled={killed.length === 0}
                onClick={() => {
                    killed.forEach((c) => actions.setKill(c.id, false));
                    model.log('info', 'Kill bit reset');
                }}
            >
                <Icon name={'arrow-counterclockwise'}/>{killed.length > 0 ? `Reset kill (${killed.length})` : 'Reset kill'}
            </button>
        </Hint>
        {anyArmed ?
            <Hint placement={'bottom'} hint={'Disarm all coils: discharges the buses without setting the kill bit'}>
                <button
                    type={'button'}
                    className={'tt-bar-btn tt-bar-btn-strong'}
                    onClick={() => {
                        model.coils.filter(isArmed).forEach((c) => actions.disarm(c.id));
                        model.log('info', 'All coils disarmed');
                    }}
                ><Icon name={'lightning-charge'}/>Disarm all</button>
            </Hint> :
            <HoldButton
                holdMs={ARM_ALL_MS}
                className={'tt-bar-btn tt-arm-all'}
                hint={'Hold to arm all coils, except coils that are kept off or have their kill bit set'}
                placement={'bottom'}
                label={'Hold to arm all'}
                disabled={!model.coils.some((c) => armable(model, c))}
                onTooShort={() => model.flash('Hold the button to arm all coils')}
                onComplete={() => {
                    model.coils.filter((c) => armable(model, c)).forEach((c) => actions.arm(c.id));
                    model.log('info', 'All coils armed');
                }}
            ><Icon name={'lightning-charge'}/>Hold to arm all</HoldButton>}
        <div className={'tt-bar-divider'}/>
        <div className={'tt-seg'} role={'group'} aria-label={'Mode'}>
            {modeButton('music', 'music-note-beamed', 'Music', 'Music mode: play MIDI and SID files')}
            {modeButton('tr', 'activity', 'TR', 'TR mode: the coils fire at a fixed frequency (transient mode)')}
        </div>
        {modeMessage && <span className={'tt-inline-msg'}>Stop playback/TR before switching mode</span>}
        <div className={'tt-spacer'}/>
        {props.alarmBell}
        {viewMessage && <span className={'tt-inline-msg'}>Disarm all coils before switching the view</span>}
        <div className={'tt-seg'} role={'group'} aria-label={'View'}>
            {(['standard', 'advanced'] as MainView[]).map((view) => <Hint
                key={view}
                placement={'bottom'}
                hint={view === 'standard' ?
                    'Standard view: the essentials for one or two coils' :
                    'Advanced view: all tracks, sound presets, scope, console and gauges'}
            >
                <button
                    type={'button'}
                    className={'tt-seg-btn' + (props.view === view ? ' tt-seg-btn-on' : '')}
                    aria-pressed={props.view === view}
                    onClick={() => {
                        if (view === props.view) {
                            return;
                        } else if (anyArmed) {
                            setViewMessage(true);
                            window.setTimeout(() => setViewMessage(false), 2500);
                        } else {
                            props.setView(view);
                        }
                    }}
                >{view === 'standard' ? 'Standard' : 'Advanced'}</button>
            </Hint>)}
        </div>
        <PreviewBadge model={model} compact={true}/>
        {props.scriptName && <Hint placement={'bottom'} hint={'A script is loaded (from a .zip with a .js file)'}>
            <span className={'tt-script-chip'}>
                <Icon name={'file-earmark-code'}/>{props.scriptName}
                <button type={'button'} className={'tt-chip-btn'} onClick={props.startScript}>Run</button>
                <button type={'button'} className={'tt-chip-btn'} onClick={props.stopScript}>Stop</button>
            </span>
        </Hint>}
        <TTDropdown
            title={<Icon name={'three-dots'}/>}
            ariaLabel={'More'}
            variant={'outline-secondary'}
            className={'tt-bar-menu'}
            menuMinWidth={220}
        >
            <Dropdown.Item as={'button'} onClick={() => props.setDarkMode(!props.darkMode)}>
                <Icon name={props.darkMode ? 'sun' : 'moon'}/> {props.darkMode ? 'Light mode' : 'Dark mode'}
            </Dropdown.Item>
            <Dropdown.Item as={'button'} onClick={props.openShowOptions}>
                <Icon name={'sliders'}/> Playback options…
            </Dropdown.Item>
            <Dropdown.Item
                as={'button'}
                onClick={props.saveFlightLog}
                title={'Flight recorder: save the recent telemetry and events of every coil to a file'}
            >
                <span className={'tt-rec-dot'}/> Save flight log…
            </Dropdown.Item>
            <Dropdown.Divider/>
            {props.backToConnect ?
                <Dropdown.Item as={'button'} onClick={props.backToConnect}>
                    <Icon name={'box-arrow-left'}/> Back to the connection screen
                </Dropdown.Item> :
                <Dropdown.Item as={'button'} onClick={props.disconnectAll}>
                    <Icon name={'plug'}/> Disconnect all coils
                </Dropdown.Item>}
        </TTDropdown>
        {anyArmed ?
            <Hint placement={'bottom'} hint={'At least one coil is armed (bus charged)'}>
                <div className={'tt-safety tt-safety-live'}><Icon name={'lightning-charge-fill'}/>Energised</div>
            </Hint> :
            <Hint placement={'bottom'} hint={'No coil is armed'}>
                <div className={'tt-safety tt-safety-safe'}><Icon name={'shield-check'}/>Safe</div>
            </Hint>}
    </div>;
}
