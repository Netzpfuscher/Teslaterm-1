import React, {useEffect, useState} from "react";
import {Button, Form, ToggleButton, ToggleButtonGroup} from "react-bootstrap";
import Dropdown from "react-bootstrap/Dropdown";
import {
    CONNECTION_TYPE_INFO,
    ConnectionTarget,
    DEFAULT_BAUDRATE,
    DEFAULT_UDP_PORT,
    DEFAULT_USB_PRODUCT,
    DEFAULT_USB_VENDOR,
    getConnectionTypeInfo,
} from "../../common/ConnectionConfig";
import {isSimulatorType, UD3ConnectionType} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {AvailableSerialPort, IPC_CONSTANTS_TO_RENDERER, IUDPConnectionSuggestion} from "../../common/IPCConstantsToRenderer";
import {SerialConnectionOptions, SimConnectionOptions, UDPConnectionOptions} from "../../common/SingleConnectionOptions";
import {describeSimProgram, SimBuildState} from "../../common/SimProgram";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {TTDropdown} from "../TTDropdown";
import {Hint, Icon, IconButton} from "../TTWidgets";
import {ConnectedDevices} from "./ConnectedDevices";

export interface DeviceSuggestions {
    serialPorts: AvailableSerialPort[];
    udpDevices: IUDPConnectionSuggestion[];
    // Coils Teslaterm cached the settings of (for a simulated coil)
    cachedCoils: Array<{name: string, savedAt: string}>;
    // The simulator program chosen last ('' if none yet): new simulated coils start with it
    lastSimProgram: string;
    // The simulator Teslaterm builds itself
    simBuild: SimBuildState;
}

export interface TargetFormProps {
    target: ConnectionTarget;
    setTarget: (newTarget: ConnectionTarget) => any;
    suggestions: DeviceSuggestions;
    // Unique per form instance, used for element IDs
    idPrefix: string;
}

const COMMON_BAUDRATES = [115_200, 230_400, 460_800, 921_600];

export function connectionTypeIcon(type: UD3ConnectionType) {
    switch (type) {
        case UD3ConnectionType.udp_min:
            return 'ethernet';
        case UD3ConnectionType.serial_min:
            return 'usb-symbol';
        case UD3ConnectionType.serial_plain:
            return 'terminal';
        case UD3ConnectionType.sim_min:
            return 'cpu';
        case UD3ConnectionType.sim_fibernet:
            return 'router';
    }
}

/** A labelled input with an optional explanation shown when hovering the label */
function Field(props: {label: string, hint?: string, htmlFor: string, children: React.ReactNode, wide?: boolean}) {
    return <div className={'tt-field' + (props.wide ? ' tt-field-wide' : '')}>
        <Form.Label htmlFor={props.htmlFor} className={'tt-field-label'}>
            {props.label}
            {props.hint && <Hint hint={props.hint}><Icon name={'question-circle'} className={'tt-field-help'}/></Hint>}
        </Form.Label>
        {props.children}
    </div>;
}

/** Two-option switch, e.g. "find the coil by port / by USB ID" */
function ModeSwitch<T extends string>(props: {
    name: string,
    value: T,
    options: Array<{value: T, label: string, hint: string}>,
    onChange: (value: T) => any,
}) {
    return <ToggleButtonGroup
        type={'radio'}
        name={props.name}
        value={props.value}
        onChange={props.onChange}
        className={'tt-mode-switch'}
    >
        {props.options.map((option) => (
            <ToggleButton
                key={option.value}
                id={`${props.name}-${option.value}`}
                value={option.value}
                variant={'outline-secondary'}
                size={'sm'}
            >
                <Hint hint={option.hint}>{option.label}</Hint>
            </ToggleButton>
        ))}
    </ToggleButtonGroup>;
}

function ConnectionTypeSelector(props: {type: UD3ConnectionType, setType: (type: UD3ConnectionType) => any}) {
    const current = getConnectionTypeInfo(props.type);
    const items = CONNECTION_TYPE_INFO.map((info) => (
        <Dropdown.Item
            key={info.type}
            // "Simulated Coil" is both simulator types: it keeps the Fibernet choice
            onClick={() => info.type !== current.type && props.setType(info.type)}
            active={info.type === current.type}
            className={'tt-type-item'}
        >
            <Icon name={connectionTypeIcon(info.type)} className={'tt-type-item-icon'}/>
            <span>
                <span className={'tt-type-item-label'}>{info.label}</span>
                <span className={'tt-type-item-desc'}>{info.hint}</span>
            </span>
        </Dropdown.Item>
    ));
    return <TTDropdown
        title={<><Icon name={connectionTypeIcon(props.type)}/> {current.label}</>}
        variant={'outline-secondary'}
        className={'tt-select-toggle'}
        menuClassName={'tt-type-menu'}
        menuMinWidth={340}
        ariaLabel={'Connection type'}
    >
        {items}
    </TTDropdown>;
}

function SerialFields(props: TargetFormProps & {openBrowser: () => any}) {
    const serial = props.target.serialOptions;
    const set = (update: Partial<SerialConnectionOptions>) => props.setTarget({
        ...props.target, serialOptions: {...serial, ...update},
    });
    const id = props.idPrefix;
    const findBy = <Field label={'Find the UD3 by'} htmlFor={`${id}-findby`} wide>
        <ModeSwitch
            name={`${id}-findby`}
            value={serial.autoconnect ? 'usb' : 'port'}
            onChange={(mode) => set({autoconnect: mode === 'usb'})}
            options={[
                {
                    hint: 'Connect to a fixed port, e.g. COM3. Pick it from the list of ports on this computer.',
                    label: 'Port',
                    value: 'port',
                },
                {
                    hint: 'Find the UD3 by the ID of its USB-serial adapter. Keeps working when the port name ' +
                        'changes, e.g. after plugging it into a different USB socket.',
                    label: 'USB device ID',
                    value: 'usb',
                },
            ]}
        />
    </Field>;
    const browseButton = <IconButton
        icon={'search'}
        hint={'Show the serial ports found on this computer'}
        onClick={props.openBrowser}
        className={'tt-input-addon'}
    />;
    const location = serial.autoconnect ?
        <>
            <Field label={'Vendor ID'} htmlFor={`${id}-vid`} hint={'USB vendor ID (hex) of the adapter in the UD3'}>
                <div className={'tt-input-with-addon'}>
                    <Form.Control
                        id={`${id}-vid`}
                        value={serial.autoVendorID}
                        placeholder={DEFAULT_USB_VENDOR}
                        onChange={(ev) => set({autoVendorID: ev.target.value})}
                    />
                    {browseButton}
                </div>
            </Field>
            <Field label={'Product ID'} htmlFor={`${id}-pid`} hint={'USB product ID (hex) of the adapter in the UD3'}>
                <Form.Control
                    id={`${id}-pid`}
                    value={serial.autoProductID}
                    placeholder={DEFAULT_USB_PRODUCT}
                    onChange={(ev) => set({autoProductID: ev.target.value})}
                />
            </Field>
        </> :
        <Field label={'Port'} htmlFor={`${id}-port`}>
            <div className={'tt-input-with-addon'}>
                <Form.Control
                    id={`${id}-port`}
                    value={serial.serialPort}
                    placeholder={props.suggestions.serialPorts[0]?.path || 'e.g. COM3'}
                    list={`${id}-port-list`}
                    onChange={(ev) => set({serialPort: ev.target.value})}
                />
                {browseButton}
            </div>
            <datalist id={`${id}-port-list`}>
                {props.suggestions.serialPorts.map((port) => <option key={port.path} value={port.path}>
                    {port.manufacturer}
                </option>)}
            </datalist>
        </Field>;
    return <>
        {findBy}
        {location}
        <Field
            label={'Baud rate'}
            htmlFor={`${id}-baud`}
            hint={`Speed of the serial connection. Must match the setting on the UD3 (default ${DEFAULT_BAUDRATE}).`}
        >
            <Form.Control
                id={`${id}-baud`}
                type={'number'}
                min={1}
                value={Number.isFinite(serial.baudrate) ? serial.baudrate : ''}
                list={`${id}-baud-list`}
                onChange={(ev) => set({baudrate: Number.parseInt(ev.target.value, 10)})}
            />
            <datalist id={`${id}-baud-list`}>
                {COMMON_BAUDRATES.map((rate) => <option key={rate} value={rate}/>)}
            </datalist>
        </Field>
    </>;
}

function UDPFields(props: TargetFormProps & {openBrowser: () => any}) {
    const udp = props.target.udpOptions;
    const set = (update: Partial<UDPConnectionOptions>) => props.setTarget({
        ...props.target, udpOptions: {...udp, ...update},
    });
    const id = props.idPrefix;
    const browseButton = <IconButton
        icon={'search'}
        hint={'Show the UD3s found on the network'}
        onClick={props.openBrowser}
        className={'tt-input-addon'}
    />;
    const location = udp.useDesc ?
        <Field
            label={'UD3 name'}
            htmlFor={`${id}-name`}
            hint={'The name set on the UD3. Teslaterm looks for a UD3 with this name on the network.'}
        >
            <div className={'tt-input-with-addon'}>
                <Form.Control
                    id={`${id}-name`}
                    value={udp.remoteDesc}
                    list={`${id}-name-list`}
                    onChange={(ev) => set({remoteDesc: ev.target.value})}
                />
                {browseButton}
            </div>
            <datalist id={`${id}-name-list`}>
                {props.suggestions.udpDevices.filter((dev) => dev.desc).map((dev) => (
                    <option key={dev.remoteIP} value={dev.desc}>
                        {dev.remoteIP}{dev.networkName ? ` · ${dev.networkName}` : ''}
                    </option>
                ))}
            </datalist>
        </Field> :
        <Field label={'IP address'} htmlFor={`${id}-ip`}>
            <div className={'tt-input-with-addon'}>
                <Form.Control
                    id={`${id}-ip`}
                    value={udp.remoteIP}
                    placeholder={'e.g. 192.168.0.50'}
                    list={`${id}-ip-list`}
                    onChange={(ev) => set({remoteIP: ev.target.value})}
                />
                {browseButton}
            </div>
            <datalist id={`${id}-ip-list`}>
                {props.suggestions.udpDevices.map((dev) => (
                    <option key={dev.remoteIP} value={dev.remoteIP}>
                        {dev.desc}{dev.networkName ? ` · ${dev.networkName}` : ''}
                    </option>
                ))}
            </datalist>
        </Field>;
    return <>
        <Field label={'Find the UD3 by'} htmlFor={`${id}-findby`} wide>
            <ModeSwitch
                name={`${id}-findby`}
                value={udp.useDesc ? 'name' : 'ip'}
                onChange={(mode) => set({useDesc: mode === 'name'})}
                options={[
                    {hint: 'Connect to a fixed IP address.', label: 'IP address', value: 'ip'},
                    {
                        hint: 'Search the network for a UD3 with this name. Keeps working when its IP address ' +
                            'changes.',
                        label: 'UD3 name',
                        value: 'name',
                    },
                ]}
            />
        </Field>
        {location}
        <Field
            label={'Port'}
            htmlFor={`${id}-udpport`}
            hint={`UDP port of the UD3 (default ${DEFAULT_UDP_PORT}). Only change it if it was changed on the UD3.`}
        >
            <Form.Control
                id={`${id}-udpport`}
                type={'number'}
                min={1}
                max={65535}
                value={Number.isFinite(udp.udpMinPort) ? udp.udpMinPort : ''}
                onChange={(ev) => set({udpMinPort: Number.parseInt(ev.target.value, 10)})}
            />
        </Field>
    </>;
}

const IS_WINDOWS = typeof process !== 'undefined' && process.platform === 'win32';

function formatCacheDate(iso: string) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, {dateStyle: 'medium'});
}

/** The simulator Teslaterm builds itself: where from, whether it is built, and the buttons to build it */
function SimBuildBox(props: {state: SimBuildState}) {
    const {state} = props;
    const chooseSource = () => processIPC.send(IPC_CONSTANTS_TO_MAIN.connect.chooseSimSource, undefined);
    const build = () => processIPC.send(IPC_CONSTANTS_TO_MAIN.connect.buildSim, undefined);
    const where = IS_WINDOWS ? ' On Windows it is built and runs in WSL (Windows Subsystem for Linux).' : '';
    let status: React.ReactNode;
    if (state.building) {
        status = <><Icon name={'hammer'}/> Building the simulator: {state.building}</>;
    } else if (state.built === undefined) {
        status = 'Looking for the simulator…';
    } else if (state.built) {
        status = <><Icon name={'check-circle'}/> The simulator is ready.</>;
    } else {
        status = <>Not built yet: Teslaterm builds it when you connect (only the first time; it takes a few seconds
            up to a minute).{where}</>;
    }
    return <div className={'tt-sim-build'}>
        <div className={'tt-sim-build-status'} role={'status'}>{status}</div>
        {state.sourceProblem && !state.building && <div className={'tt-sim-build-problem'}>
            <Icon name={'exclamation-triangle'}/> {state.sourceProblem}
            {state.built ? ' The simulator that is built already still works.' : ''}
        </div>}
        {state.error && !state.building && <div className={'tt-sim-build-error'} role={'alert'}>{state.error}</div>}
        {state.source && <div className={'tt-field-note'}>
            UD3 firmware source: <span className={'tt-sim-build-path'}>{state.source}</span>
        </div>}
        <div className={'tt-sim-build-buttons'}>
            <Hint hint={'Choose the folder of the UD3 firmware source the simulator is built from (the folder with ' +
                '"common" and "simulator" in it). Teslaterm only reads it and builds in a folder of its own.'}>
                <Button variant={'outline-secondary'} size={'sm'} onClick={chooseSource} disabled={!!state.building}>
                    <Icon name={'folder2-open'}/> Source folder…
                </Button>
            </Hint>
            <Hint hint={state.built ?
                'Build the simulator again, e.g. after the UD3 firmware source changed. Only what changed is ' +
                'compiled. Simulated coils that are running keep the old one until they are started again.' :
                'Build the simulator now instead of at the first connect.' + where}>
                <Button
                    variant={'outline-secondary'}
                    size={'sm'}
                    onClick={build}
                    disabled={!!state.building || !!state.sourceProblem}
                >
                    <Icon name={'hammer'}/> {state.built ? 'Build again' : 'Build now'}
                </Button>
            </Hint>
        </div>
    </div>;
}

/** Simulated Coil: which settings it starts with, behind a Fibernet or not, and which simulator program runs it */
function SimFields(props: TargetFormProps) {
    const sim = props.target.simOptions;
    const set = (update: Partial<SimConnectionOptions>) => props.setTarget({
        ...props.target, simOptions: {...sim, ...update},
    });
    const id = props.idPrefix;
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connect.simConfigFileChosen, (chosen) => {
        if (chosen.requestId === id) {
            set({configFile: chosen.path});
        }
    });
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connect.simProgramChosen, (chosen) => {
        if (chosen.requestId === id) {
            set({program: chosen.path});
        }
    });
    // A program of the user's own: start with the one that was used last
    const lastProgram = props.suggestions.lastSimProgram;
    useEffect(() => {
        if (sim.ownProgram && !sim.program.trim() && lastProgram) {
            set({program: lastProgram});
        }
    }, [sim.ownProgram, sim.program, lastProgram]);
    const chooseProgram = () => processIPC.send(
        IPC_CONSTANTS_TO_MAIN.connect.chooseSimProgram, {current: sim.program, requestId: id},
    );
    const programNote = sim.program.trim() ?
        describeSimProgram(sim.program, IS_WINDOWS, sim.wslDistro) :
        'Choose the simulator you built yourself: in the UD3 firmware source the file simulator/build/ud3sim (made ' +
        'with "make" in the folder "simulator").' +
        (IS_WINDOWS ? ' On Windows it is built and runs in WSL: the dialog opens in the Linux files.' : '');
    const cached = props.suggestions.cachedCoils;
    const sourceValue = sim.configSource === 'cached' ? 'cached:' + sim.cachedCoil : sim.configSource;
    const unknownCoil = sim.configSource === 'cached' && !cached.some((coil) => coil.name === sim.cachedCoil);
    const chooseFile = () => processIPC.send(IPC_CONSTANTS_TO_MAIN.connect.chooseSimConfigFile, id);
    const sourceNote = {
        cached: 'The simulated coil starts with the settings this coil had when it was last connected. "Save to ' +
            'EEPROM" on the simulated coil keeps changes until it stops; the kept settings stay as they are.',
        default: 'Every start begins with the firmware\'s default settings. Like a new UD3 it reports an EEPROM ' +
            'fault, since nothing is saved yet.',
        file: sim.writeBack ?
            '"Save to EEPROM" on the simulated UD3 writes the settings into this file.' :
            'The file is only read: "Save to EEPROM" keeps changes until the simulator stops.',
    }[sim.configSource];
    return <>
        <Field
            label={'Settings'}
            htmlFor={`${id}-simconfig`}
            hint={'The settings (EEPROM) the simulated coil starts with: the firmware defaults, the settings of a ' +
                'coil you connected to before (Teslaterm keeps them from each coil\'s last connect), or a settings ' +
                'file as saved with Export JSON in the UD3 settings.'}
            wide
        >
            <Form.Select
                id={`${id}-simconfig`}
                value={sourceValue}
                onChange={(ev) => {
                    const value = ev.target.value;
                    if (value.startsWith('cached:')) {
                        set({cachedCoil: value.substring('cached:'.length), configSource: 'cached'});
                    } else {
                        set({configSource: value as SimConnectionOptions['configSource']});
                    }
                }}
            >
                <option value={'default'}>Default settings (fresh UD3)</option>
                {(cached.length > 0 || unknownCoil) && <optgroup label={'Like a coil you connected before'}>
                    {cached.map((coil) => <option key={coil.name} value={'cached:' + coil.name}>
                        {coil.name}{formatCacheDate(coil.savedAt) && ` (${formatCacheDate(coil.savedAt)})`}
                    </option>)}
                    {unknownCoil && <option value={'cached:' + sim.cachedCoil}>
                        {sim.cachedCoil || '(no coil)'} (no settings kept)
                    </option>}
                </optgroup>}
                <option value={'file'}>Settings file…</option>
            </Form.Select>
            <div className={'tt-field-note'}>{sourceNote}</div>
        </Field>
        {sim.configSource === 'file' && <>
            <Field label={'Settings file'} htmlFor={`${id}-simfile`} wide>
                <div className={'tt-input-with-addon'}>
                    <Form.Control
                        id={`${id}-simfile`}
                        value={sim.configFile}
                        placeholder={'ud3-config.json'}
                        onChange={(ev) => set({configFile: ev.target.value})}
                    />
                    <IconButton
                        icon={'folder2-open'}
                        hint={'Choose the settings file'}
                        onClick={chooseFile}
                        className={'tt-input-addon'}
                    />
                </div>
            </Field>
            <Hint className={'tt-field-wide'} hint={'On: "Save to EEPROM" on the simulated UD3 writes the settings into the file (it is created ' +
                'if it doesn\'t exist yet), so the next start has them. Off: the file is never changed.'}>
                <Form.Check
                    type={'switch'}
                    id={`${id}-simwrite`}
                    checked={sim.writeBack}
                    onChange={(ev) => set({writeBack: ev.target.checked})}
                    label={'Save EEPROM changes into the file'}
                />
            </Hint>
        </>}
        <Hint
            className={'tt-field-wide'}
            hint={'On: the simulated coil behaves like a UD3 behind a Fibernet. The connection is as slow as the ' +
                'fiber link of a real Fibernet (460800 baud) and packets are dropped when its queue is full. For ' +
                'testing how Teslaterm copes with a slow link. Off: a fast, direct connection.'}
        >
            <Form.Check
                type={'switch'}
                id={`${id}-simfibernet`}
                checked={props.target.type === UD3ConnectionType.sim_fibernet}
                onChange={(ev) => props.setTarget({
                    ...props.target,
                    type: ev.target.checked ? UD3ConnectionType.sim_fibernet : UD3ConnectionType.sim_min,
                })}
                label={'Behind a simulated Fibernet (slow link)'}
            />
        </Hint>
        <Field
            label={'Simulator'}
            htmlFor={`${id}-simsource`}
            hint={'The simulator is the real UD3 firmware, built as a program for this PC. Teslaterm starts it in ' +
                'the background when connecting and stops it when you go back to the connection screen.' +
                (IS_WINDOWS ? ' On Windows it runs in WSL (Windows Subsystem for Linux).' : '')}
            wide
        >
            <ModeSwitch
                name={`${id}-simsource`}
                value={sim.ownProgram ? 'own' : 'auto'}
                onChange={(mode) => set({ownProgram: mode === 'own'})}
                options={[
                    {
                        hint: 'Teslaterm builds the simulator from the UD3 firmware source the first time it is ' +
                            'needed. Nothing to install or choose by hand.',
                        label: 'Built by Teslaterm',
                        value: 'auto',
                    },
                    {
                        hint: 'Use a simulator program you built yourself, e.g. from a firmware version you are ' +
                            'working on.',
                        label: 'Own program',
                        value: 'own',
                    },
                ]}
            />
        </Field>
        {!sim.ownProgram && <SimBuildBox state={props.suggestions.simBuild}/>}
        {sim.ownProgram && <Field
            label={'Simulator program'}
            htmlFor={`${id}-simprog`}
            hint={'The simulator program (ud3sim) you built from the UD3 firmware source.' +
                (IS_WINDOWS ? ' On Windows it runs in WSL (Windows Subsystem for Linux).' : '')}
            wide
        >
            <div className={'tt-input-with-addon'}>
                <Form.Control
                    id={`${id}-simprog`}
                    value={sim.program}
                    placeholder={IS_WINDOWS ? '\\\\wsl.localhost\\Ubuntu\\home\\…\\ud3sim' : '…/simulator/build/ud3sim'}
                    onChange={(ev) => set({program: ev.target.value})}
                />
                <IconButton
                    icon={'folder2-open'}
                    hint={'Choose the simulator program'}
                    onClick={chooseProgram}
                    className={'tt-input-addon'}
                />
            </div>
            {programNote && <div className={'tt-field-note'}>{programNote}</div>}
        </Field>}
    </>;
}

/** Settings for connecting to one coil: connection type and where to find the coil */
export function TargetForm(props: TargetFormProps) {
    const [browserOpen, setBrowserOpen] = useState(false);
    const isUDP = props.target.type === UD3ConnectionType.udp_min;
    const isSim = isSimulatorType(props.target.type);
    const fields = isSim ? <SimFields {...props}/> : isUDP ?
        <UDPFields {...props} openBrowser={() => setBrowserOpen(true)}/> :
        <SerialFields {...props} openBrowser={() => setBrowserOpen(true)}/>;
    const browser = isSim ? undefined : isUDP ?
        <ConnectedDevices
            title={'UD3s found on the network'}
            emptyText={'No UD3 found. Make sure it is powered and on the same network as one of the network cards ' +
                'of this computer (all cards are searched).'}
            columnTitles={['Name', 'IP address', 'Found on']}
            rows={props.suggestions.udpDevices.map((dev) => ({
                columns: [
                    dev.desc || '(no name)',
                    dev.remoteIP,
                    dev.networkName ?
                        `${dev.networkName} (${dev.localAddress})` +
                        (dev.otherSubnet ? " · not in this card's network" : '') :
                        '',
                ],
                key: dev.remoteIP,
                select: () => props.setTarget({
                    ...props.target,
                    udpOptions: {...props.target.udpOptions, remoteDesc: dev.desc || '', remoteIP: dev.remoteIP},
                }),
            }))}
            shown={browserOpen}
            close={() => setBrowserOpen(false)}
        /> :
        <ConnectedDevices
            title={'Serial ports on this computer'}
            emptyText={'No serial ports found. Check the USB cable and that the driver of the adapter is installed.'}
            columnTitles={['Port', 'Manufacturer', 'Vendor ID', 'Product ID']}
            rows={props.suggestions.serialPorts.map((port) => ({
                columns: [port.path, port.manufacturer || '', port.vendorID || '', port.productID || ''],
                key: port.path,
                select: () => props.setTarget({
                    ...props.target,
                    serialOptions: {
                        ...props.target.serialOptions,
                        autoProductID: port.productID || props.target.serialOptions.autoProductID,
                        autoVendorID: port.vendorID || props.target.serialOptions.autoVendorID,
                        serialPort: port.path,
                    },
                }),
            }))}
            shown={browserOpen}
            close={() => setBrowserOpen(false)}
        />;
    return <div className={'tt-target-form'}>
        <Field
            label={'Connection'}
            htmlFor={`${props.idPrefix}-type`}
            hint={getConnectionTypeInfo(props.target.type).hint}
            wide
        >
            <ConnectionTypeSelector
                type={props.target.type}
                setType={(type) => props.setTarget({...props.target, type})}
            />
        </Field>
        {fields}
        {browser}
    </div>;
}
