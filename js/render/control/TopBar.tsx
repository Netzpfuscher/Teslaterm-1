import React, {useContext, useEffect, useState} from "react";
import {UIConfigContext} from "../Contexts";
import {Dropdown} from "react-bootstrap";
import {ColorPalette, MainView} from "../../common/UIConfig";
import {TTDropdown} from "../TTDropdown";
import {Hint, Icon} from "../TTWidgets";
import {actions} from "./Actions";
import {busVoltage, CoilInfo, coilName, isArmed, isConnected} from "./CoilModel";

// Above this bus voltage a coil is not safe to touch, armed or not (SELV limit). The Tune view asks before it sweeps
// above it.
export const SELV_LIMIT_V = 50;
import {HoldButton} from "./Controls";
import {ShortcutEditor} from "./ShortcutEditor";
import {UpdateSettingsDialog} from "../updates/UpdateSettings";
import {killReasons} from "./KillReasons";
import {PreviewBadge} from "./FaderBank";
import {isPaused, isPlaying, PlayMode, ScreenModel} from "./ScreenModel";

const ARM_ALL_MS = 1500;

const PALETTES: Array<{id: ColorPalette, label: string, hint: string}> = [
    {hint: 'The usual colours', id: 'standard', label: 'Standard colours'},
    {hint: 'For protanopia and deuteranopia (red-green colour blindness): ready is blue, live and faults orange-red, ' +
        'warnings yellow', id: 'red-green', label: 'Red-green safe'},
    {hint: 'For tritanopia (blue-yellow colour blindness): ready is teal, live and faults red, warnings magenta',
        id: 'blue-yellow', label: 'Blue-yellow safe'},
];

/** "Color theme" in the ⋯ menu: opens in place (clicking it keeps the menu open), light / dark and the palettes */
function ColorThemeMenu(props: {darkMode: boolean, setDarkMode: (dark: boolean) => any, palette: ColorPalette,
    setPalette: (palette: ColorPalette) => any}) {
    const [open, setOpen] = useState(false);
    const check = (on: boolean) => <Icon name={on ? 'check-lg' : 'dot'} className={on ? '' : 'tt-invisible'}/>;
    return <>
        <button
            type={'button'}
            className={'dropdown-item tt-submenu-toggle'}
            aria-expanded={open}
            onClick={(ev) => {
                // Keep the menu open
                ev.stopPropagation();
                setOpen(!open);
            }}
        >
            <Icon name={'palette'}/> Color theme
            <Icon name={open ? 'chevron-down' : 'chevron-right'} className={'tt-submenu-chevron'}/>
        </button>
        {open && <div className={'tt-submenu'}>
            <Dropdown.Item as={'button'} onClick={() => props.setDarkMode(false)}>
                {check(!props.darkMode)} <Icon name={'sun'}/> Light
            </Dropdown.Item>
            <Dropdown.Item as={'button'} onClick={() => props.setDarkMode(true)}>
                {check(props.darkMode)} <Icon name={'moon'}/> Dark
            </Dropdown.Item>
            <Dropdown.Divider/>
            {PALETTES.map((p) => <Dropdown.Item as={'button'} key={p.id} title={p.hint}
                onClick={() => props.setPalette(p.id)}>
                {check((props.palette || 'standard') === p.id)} {p.label}
            </Dropdown.Item>)}
        </div>}
    </>;
}
// After "Disarm all", the arm button shows this long at most while waiting for the telemetry
const DISARM_PENDING_MS = 3000;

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
    colorPalette: ColorPalette;
    setColorPalette: (palette: ColorPalette) => any;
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

/** Why the killed coils are killed, as far as known (fault bits from the signal monitor) */
function killedReasonText(killed: CoilInfo[]) {
    const lines = killed.map((c) => {
        const faults = killReasons(c.id);
        return faults.length > 0 ? `${coilName(c)}: ${faults.join(', ')}` : undefined;
    }).filter((line) => line !== undefined);
    return lines.length > 0 ? '. Faults: ' + lines.join('; ') : '';
}

// Leaving show mode needs a hold, so it isn't left by accident
const SHOW_OFF_MS = 1000;

export function TopBar(props: TopBarProps) {
    const {model} = props;
    // Live mode needs a MIDI input: the MIDI devices of this computer or network MIDI (advanced options)
    const config = useContext(UIConfigContext);
    const liveInputs = !!config?.advancedOptions.enableMIDIInput || !!config?.advancedOptions.midiOptions.runMidiServer;
    const [modeMessage, setModeMessage] = useState(false);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [updatesOpen, setUpdatesOpen] = useState(false);
    const [viewMessage, setViewMessage] = useState(false);
    const killed = model.coils.filter((c) => isConnected(c) && c.ud.killBitSet);
    const anyArmedNow = model.coils.some(isArmed);
    // "Disarm all" was clicked: show "Arm" at once instead of waiting for the telemetry (the state indicator on the
    // right still follows the telemetry)
    const [disarmClicked, setDisarmClicked] = useState(false);
    useEffect(() => {
        if (!disarmClicked) {
            return;
        }
        const timer = window.setTimeout(() => setDisarmClicked(false), DISARM_PENDING_MS);
        return () => window.clearTimeout(timer);
    }, [disarmClicked]);
    useEffect(() => {
        if (!anyArmedNow) {
            setDisarmClicked(false);
        }
    }, [anyArmedNow]);
    const anyArmed = anyArmedNow && !disarmClicked;
    // Coils whose bus is above the SELV limit (still charged after disarming, or charged without arming)
    const charged = model.coils.filter((coil) => (busVoltage(coil)?.value ?? 0) > SELV_LIMIT_V).map((coil) => coilName(coil));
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
        <ShortcutEditor show={shortcutsOpen} onHide={() => setShortcutsOpen(false)}/>
        <UpdateSettingsDialog show={updatesOpen} onHide={() => setUpdatesOpen(false)}/>
        <Hint placement={'bottom'} hint={'Emergency stop: sets the kill bit on every coil, disarms them and stops playback and TR. ' +
            'Shortcut: Esc'}>
            <button type={'button'} className={'tt-estop'} onClick={props.onEmergencyStop}>
                <Icon name={'sign-stop'}/>E-stop<span className={'tt-kbd'}>Esc</span>
            </button>
        </Hint>
        <Hint placement={'bottom'} hint={killed.length > 0 ?
            (killed.length === 1 ? 'Reset the kill bit of the coil that has it set' : `Reset the kill bit of all ${killed.length} coils that have it set`) +
            killedReasonText(killed) :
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
                        setDisarmClicked(true);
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
            {(liveInputs || model.mode === 'live') && modeButton('live', 'keyboard', 'Live', 'Live mode: play from ' +
                'a MIDI keyboard or program on this computer (or network MIDI), mixed per channel; songs don\'t play ' +
                'meanwhile')}
        </div>
        {model.showMode ?
            <HoldButton
                holdMs={SHOW_OFF_MS}
                className={'tt-bar-btn tt-show-on'}
                hint={'Show mode is on: settings, files, editing and closing Teslaterm are locked; volume, duty, the ' +
                    'mix, the player and TR work. Hold to switch it off.'}
                placement={'bottom'}
                label={'Show mode on'}
                onTooShort={() => model.flash('Hold the button to leave show mode')}
                onComplete={() => model.setShowMode(false)}
            ><Icon name={'lock-fill'}/>Show</HoldButton> :
            <Hint placement={'bottom'} hint={'Show mode: locks settings, files, editing and closing Teslaterm, so ' +
                'nothing risky can happen by accident during a show. Volume, duty, the mix, the player and TR keep ' +
                'working.'}>
                <button type={'button'} className={'tt-bar-btn'} onClick={() => model.setShowMode(true)}>
                    <Icon name={'unlock'}/>Show
                </button>
            </Hint>}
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
                        } else if (anyArmedNow) {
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
            <ColorThemeMenu
                darkMode={props.darkMode}
                setDarkMode={props.setDarkMode}
                palette={props.colorPalette}
                setPalette={props.setColorPalette}
            />
            <Dropdown.Item as={'button'} onClick={() => setShortcutsOpen(true)}>
                <Icon name={'keyboard'}/> Keyboard Settings…
            </Dropdown.Item>
            <Dropdown.Item as={'button'} onClick={props.openShowOptions}>
                <Icon name={'sliders'}/> Playback options…
            </Dropdown.Item>
            <Dropdown.Item
                as={'button'}
                onClick={() => setUpdatesOpen(true)}
                title={'Firmware and hardware versions of the connected UD3s and their Fibernets (network ' +
                    'interfaces), the online check for new releases (on / off), and the versions and devices ' +
                    'you chose to ignore'}
            >
                <Icon name={'arrow-up-circle'}/> Updates and versions…
            </Dropdown.Item>
            <Dropdown.Item
                as={'button'}
                onClick={props.saveFlightLog}
                title={'Save the recent telemetry and events of every coil to a file (one per coil). ' +
                    'Teslaterm asks where to save each file'}
            >
                <span className={'tt-rec-dot'}/> Save black box recording…
            </Dropdown.Item>
            <Dropdown.Divider/>
            {props.backToConnect ?
                <Dropdown.Item as={'button'} onClick={props.backToConnect} disabled={model.showMode}>
                    <Icon name={'box-arrow-left'}/> Back to the connection screen
                </Dropdown.Item> :
                <Dropdown.Item as={'button'} onClick={props.disconnectAll} disabled={model.showMode}>
                    <Icon name={'plug'}/> Disconnect all coils
                </Dropdown.Item>}
        </TTDropdown>
        {anyArmedNow || charged.length > 0 ?
            <Hint placement={'bottom'} hint={anyArmedNow ? 'At least one coil is armed (bus charged)' :
                `Bus above ${SELV_LIMIT_V} V on ${charged.join(', ')}: not safe to touch, even though nothing is armed`}>
                <div className={'tt-safety tt-safety-live'}><Icon name={'lightning-charge-fill'}/>Energised</div>
            </Hint> :
            <Hint placement={'bottom'} hint={`No coil is armed and every bus is below ${SELV_LIMIT_V} V`}>
                <div className={'tt-safety tt-safety-safe'}><Icon name={'shield-check'}/>Safe</div>
            </Hint>}
    </div>;
}
