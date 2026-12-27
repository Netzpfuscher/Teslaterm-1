import React, {useEffect, useMemo, useRef, useState} from "react";
import {Button, Form} from "react-bootstrap";
import {isSimulatorType, UD3ConnectionType} from "../../common/constants";
import {
    ConnectionTarget,
    describeTarget,
    Favourite,
    getConnectionTypeInfo,
    getTargetProblem,
    sameCoilAs,
    targetsEqual,
} from "../../common/ConnectionConfig";
import {
    FirmwareCoilState,
    FirmwareFileInfo,
    FirmwareKind,
    FirmwareLogLine,
    FirmwareUpdateRequest,
    FirmwareUpdateState,
} from "../../common/FirmwareUpdateTypes";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {
    describeFirmware,
    describeHardware,
    FIRMWARE_TARGETS,
    firmwareAssetName,
    FirmwareTarget,
    firmwareTargetOf,
    LastSeenUD3,
    UpdateState,
} from "../../common/UpdateTypes";
import {HoldButton} from "../control/Controls";
import {formatDate, updateActions, useUpdateState} from "../updates/UpdateStore";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint, Icon} from "../TTWidgets";
import {entryDisplayName} from "./CoilList";
import {connectionTypeIcon} from "./TargetForm";

/*
 * Firmware update window, opened from the connect screen (main/connection/firmware/FirmwareUpdater.ts does the work).
 * Choose the firmware files and the coils, then every coil gets the kill bit and "bus off", and the update only starts
 * once all buses are discharged.
 */

const channels = IPC_CONSTANTS_TO_MAIN.firmware;

const EMPTY_STATE: FirmwareUpdateState = {
    coils: [], dischargedVolts: 10, fileErrors: {}, files: {}, log: [], phase: 'setup',
};

/** Shared with the connect screen: the update state from the main process */
export function useFirmwareState(): FirmwareUpdateState {
    const [state, setState] = useState<FirmwareUpdateState>(EMPTY_STATE);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.firmwareState, setState);
    useEffect(() => processIPC.send(channels.requestState, undefined), []);
    return state;
}

export function isFirmwareUpdateRunning(state: FirmwareUpdateState) {
    return state.phase === 'securing' || state.phase === 'updating';
}

interface Candidate {
    key: string;
    name: string;
    target: ConnectionTarget;
    // In the connect screen's list (selected at first) or only a favourite
    fromList: boolean;
}

/** The coils of the connect list, then the favourites that aren't in it */
function collectCandidates(listTargets: ConnectionTarget[], favourites: Favourite[]): Candidate[] {
    const result: Candidate[] = [];
    const add = (target: ConnectionTarget, fromList: boolean) => {
        // A simulated UD3 has no firmware to update
        if (getTargetProblem(target) || isSimulatorType(target.type) ||
            result.some((c) => targetsEqual(c.target, target))) {
            return;
        }
        result.push({
            fromList, key: `${fromList ? 'l' : 'f'}${result.length}`, name: entryDisplayName(favourites, target), target,
        });
    };
    listTargets.forEach((target) => add(target, true));
    favourites.forEach((fav) => add(fav.target, false));
    return result;
}

function isNetwork(target: ConnectionTarget) {
    return target.type === UD3ConnectionType.udp_min;
}

/** Is this the network coil behind the Fibernet at this address (or with this name, for coils connected by name)? */
function isRecoveryTarget(target: ConnectionTarget, recover: {address: string, name?: string}[]) {
    if (!isNetwork(target)) {
        return false;
    }
    const udp = target.udpOptions;
    const typed = udp.remoteIP.trim();
    return recover.some((fibernet) => udp.useDesc ?
        !!fibernet.name && udp.remoteDesc.trim() === fibernet.name :
        // The address field may hold "name (address)"
        typed === fibernet.address || typed.endsWith(`(${fibernet.address})`));
}

function formatSize(bytes: number) {
    return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`;
}

// ---- Firmware files ----

interface FileSlotProps {
    kind: FirmwareKind;
    title: string;
    hint: string;
    extension: string;
    file?: FirmwareFileInfo;
    error?: string;
    locked: boolean;
    // Not used by any selected coil (Fibernet image without a network coil)
    unused?: string;
    // Another way to get the file, shown below the buttons (UD3: the newest release from GitHub)
    extraAction?: React.ReactNode;
}

function FileSlot(props: FileSlotProps) {
    const [dragOver, setDragOver] = useState(false);
    const choose = () => processIPC.send(channels.chooseFile, props.kind);
    const onDrop = async (ev: React.DragEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        setDragOver(false);
        const file = ev.dataTransfer.files[0];
        if (file && !props.locked) {
            const bytes = [...new Uint8Array(await file.arrayBuffer())];
            processIPC.send(channels.loadFile, [props.kind, {bytes, name: file.name}]);
        }
    };
    const classes = ['tt-fw-file'];
    if (props.file) {
        classes.push('tt-fw-file-set');
    }
    if (dragOver) {
        classes.push('tt-fw-file-drag');
    }
    if (props.unused && props.file) {
        classes.push('tt-fw-file-unused');
    }
    return <div
        className={classes.join(' ')}
        onDragOver={(ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            setDragOver(!props.locked);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
    >
        <span className={'tt-fw-file-icon'}>
            <Icon name={props.kind === 'ud3' ? 'cpu' : 'router'}/>
        </span>
        <div className={'tt-fw-file-text'}>
            <div className={'tt-fw-file-title'}>
                {props.title}
                <Hint hint={props.hint}><Icon name={'question-circle'} className={'tt-field-help'}/></Hint>
            </div>
            {props.file ? <>
                <div className={'tt-fw-file-name'} title={props.file.path}>{props.file.name}</div>
                <div className={'tt-fw-file-detail'}>{props.file.detail} · {formatSize(props.file.sizeBytes)}</div>
                {props.file.release && <div className={'tt-fw-file-detail'}>
                    <Icon name={'github'}/> Release {props.file.release.version} for {props.file.release.target} boards,
                    downloaded from GitHub
                </div>}
                {props.unused && <div className={'tt-fw-file-detail tt-fw-warn-text'}>
                    <Icon name={'info-circle'}/> {props.unused}
                </div>}
            </> : <div className={'tt-fw-file-detail'}>
                Choose or drop a <code>.{props.extension}</code> file{props.kind === 'fibernet' ? ' (optional)' : ''}
            </div>}
            {props.error && <div className={'tt-fw-file-error'}><Icon name={'exclamation-triangle-fill'}/> {props.error}</div>}
        </div>
        <div className={'tt-fw-file-actions'}>
            {props.file && <Hint hint={'Don\'t install this file'}>
                <Button
                    variant={'outline-secondary'} size={'sm'} className={'tt-square-btn'} disabled={props.locked}
                    onClick={() => processIPC.send(channels.clearFile, props.kind)} aria-label={'Remove file'}
                >
                    <Icon name={'x-lg'}/>
                </Button>
            </Hint>}
            <Button variant={props.file ? 'outline-secondary' : 'primary'} size={'sm'} onClick={choose} disabled={props.locked}>
                <Icon name={'folder2-open'}/> {props.file ? 'Change…' : 'Choose…'}
            </Button>
        </div>
        {props.extraAction && <div className={'tt-fw-file-extra'}>{props.extraAction}</div>}
    </div>;
}

// ---- Coils ----

const PHASE_LABELS: {[phase in FirmwareCoilState['phase']]: string} = {
    confirm: 'Needs you',
    connecting: 'Connecting',
    discharging: 'Discharging',
    done: 'Updated',
    failed: 'Failed',
    flashing: 'Flashing',
    ready: 'Safe',
    skipped: 'Skipped',
    verifying: 'Restarting',
    waiting: 'Waiting',
};

const PHASE_ICONS: {[phase in FirmwareCoilState['phase']]: string} = {
    confirm: 'hand-index-thumb',
    connecting: 'plug',
    discharging: 'battery-half',
    done: 'check-circle-fill',
    failed: 'x-circle-fill',
    flashing: 'lightning-charge-fill',
    ready: 'shield-check',
    skipped: 'dash-circle',
    verifying: 'arrow-repeat',
    waiting: 'hourglass-split',
};

function methodLabel(target: ConnectionTarget) {
    return isNetwork(target) ? 'FTP via Fibernet' : 'Serial bootloader';
}

function BusReadout(props: {coil: FirmwareCoilState, dischargedVolts: number}) {
    const {coil} = props;
    if (coil.busVolts === undefined && coil.killSet === undefined) {
        return null;
    }
    const discharged = coil.busVolts !== undefined && coil.busVolts < props.dischargedVolts;
    return <div className={'tt-fw-readouts'}>
        {coil.busVolts !== undefined && <Hint hint={`Bus voltage. Counts as discharged below ${props.dischargedVolts} V.`}>
            <span className={'tt-fw-chip ' + (discharged ? 'tt-fw-chip-good' : 'tt-fw-chip-warn')}>
                <Icon name={discharged ? 'battery' : 'battery-charging'}/> {coil.busVolts.toFixed(0)} V
            </span>
        </Hint>}
        {coil.killSet !== undefined && <span className={'tt-fw-chip ' + (coil.killSet ? 'tt-fw-chip-good' : 'tt-fw-chip-warn')}>
            <Icon name={coil.killSet ? 'shield-lock-fill' : 'shield-exclamation'}/> {coil.killSet ? 'Kill bit set' : 'Kill bit not set'}
        </span>}
        {coil.busActive !== undefined && <span className={'tt-fw-chip ' + (coil.busActive ? 'tt-fw-chip-warn' : 'tt-fw-chip-good')}>
            <Icon name={'power'}/> {coil.busActive ? 'Bus on' : 'Bus off'}
        </span>}
    </div>;
}

function RunningCoil(props: {coil: FirmwareCoilState, index: number, dischargedVolts: number}) {
    const {coil} = props;
    const [tooShort, setTooShort] = useState(false);
    const active = ['connecting', 'discharging', 'flashing', 'verifying'].includes(coil.phase);
    return <li className={`tt-fw-coil tt-fw-coil-${coil.phase}`}>
        <div className={'tt-fw-coil-row'}>
            <span className={'tt-coil-icon'}>
                <Icon name={connectionTypeIcon(coil.connectionType)}/>
            </span>
            <span className={'tt-coil-titles'}>
                <span className={'tt-coil-name'}>
                    {coil.name}
                    {coil.udName && coil.udName !== coil.name && <span className={'tt-fw-udname'}> · {coil.udName}</span>}
                </span>
                <span className={'tt-coil-subtitle'}>{coil.description}</span>
            </span>
            <span className={`tt-fw-status tt-fw-status-${coil.phase}`}>
                {active ?
                    <span className={'spinner-border spinner-border-sm'} role={'status'}/> :
                    <Icon name={PHASE_ICONS[coil.phase]}/>}
                {PHASE_LABELS[coil.phase]}
            </span>
        </div>
        <div className={'tt-fw-coil-detail'}>
            {coil.part && <div
                className={'tt-fw-part'}
                title={coil.part.total > 1 ?
                    'This coil gets two updates, one after the other: first the UD3 firmware (the coil\'s driver), ' +
                    'then the Fibernet firmware (its network interface)' :
                    'The firmware that is being updated on this coil'}
            >
                {coil.part.total > 1 ? `Update ${coil.part.index} of ${coil.part.total}: ` : 'Updating: '}
                <b>{coil.part.what}</b>
                {coil.updated && coil.phase !== 'done' ? ` (${coil.updated}: done)` : ''}
            </div>}
            {!coil.part && coil.updated && coil.phase === 'done' &&
                <div className={'tt-fw-part'}>Updated: <b>{coil.updated}</b></div>}
            <div className={'tt-fw-step'}>{coil.step}</div>
            {coil.phase === 'flashing' || coil.phase === 'verifying' ?
                <div className={'tt-fw-bar' + (coil.progress === undefined ? ' tt-fw-bar-busy' : '')}>
                    <div className={'tt-fw-bar-fill'} style={{width: `${((coil.progress ?? 1) * 100).toFixed(1)}%`}}/>
                </div> : null}
            <BusReadout coil={coil} dischargedVolts={props.dischargedVolts}/>
            {coil.error && <div className={'tt-fw-file-error'}><Icon name={'exclamation-triangle-fill'}/> {coil.error}</div>}
            {coil.phase === 'confirm' && <div className={'tt-fw-confirm'}>
                <div className={'tt-fw-confirm-text'}>
                    <Icon name={'exclamation-triangle-fill'}/>
                    <span>
                        {coil.confirmReason === 'stillCharged' ?
                            <>The bus voltage doesn't drop below {props.dischargedVolts} V. Only continue if you have
                                checked that the bus is discharged (e.g. with a meter): the reading may be off.</> :
                            <>Teslaterm can't read the bus voltage of this coil. Check that the bus is switched off and
                                discharged before you continue.</>}
                        {tooShort && <strong> Hold the button until it is filled.</strong>}
                    </span>
                </div>
                <HoldButton
                    holdMs={1500}
                    className={'btn btn-warning btn-sm'}
                    onComplete={() => processIPC.send(channels.confirmDischarged, props.index)}
                    onTooShort={() => setTooShort(true)}
                    hint={'Hold to confirm that the bus of this coil is discharged'}
                    label={'Bus is discharged'}
                >
                    <Icon name={'hand-index-thumb'}/> Hold: bus is discharged
                </HoldButton>
            </div>}
        </div>
    </li>;
}

// ---- Newest release from GitHub ----

const BOARD_HELP: {[target in FirmwareTarget]: string} = {
    QFN: 'QFN board: the processor is a small square chip without legs (its contacts are underneath), marked ' +
        'CY8C5888LTI',
    TQFP: 'TQFP board: the processor is a larger square chip with fine legs on all four sides, marked CY8C5868AXI',
};

interface ReleasePanelProps {
    state: UpdateState;
    // The selected coils and what they reported at their last connect (if they were connected with this Teslaterm)
    coils: Array<{name: string, seen?: LastSeenUD3}>;
    locked: boolean;
    // Opened from the update notice: the download starts by itself if the board is known
    autoStart: boolean;
    close: () => any;
}

function ReleasePanel(props: ReleasePanelProps) {
    const {state} = props;
    const release = state.firmwareLatest;
    const knownTargets = props.coils.map((c) => firmwareTargetOf(c.seen?.version)).filter((t) => !!t);
    const distinct = [...new Set(knownTargets)];
    const suggested = distinct.length === 1 ? distinct[0] : undefined;
    const [picked, setPicked] = useState<FirmwareTarget>();
    const target = picked ?? suggested;
    const busy = state.download.phase === 'busy';
    const custom = props.coils.filter((c) => c.seen?.version.fwVersion && c.seen.version.fwBuild !== 'release');
    // Looked up when the panel opens without a release (the user asked for it by opening the panel)
    useEffect(() => {
        if (state.enabled && !release && !state.checking) {
            updateActions.checkNow();
        }
    }, [state.enabled]);
    const started = useRef(false);
    useEffect(() => {
        if (props.autoStart && !started.current && state.enabled && release && suggested && !props.locked && !busy) {
            started.current = true;
            updateActions.downloadFirmware(suggested);
        }
    }, [props.autoStart, state.enabled, release?.version, suggested, props.locked, busy]);
    const asset = release && target ? release.assets.find((a) => a.name === firmwareAssetName(target)) : undefined;
    return <div className={'tt-fw-release'}>
        <div className={'tt-fw-release-head'}>
            <Icon name={'github'}/>
            <span className={'tt-fw-release-title'}>
                {release ? `UD3 firmware ${release.version}` : 'Newest UD3 firmware release'}
            </span>
            {release && <span className={'tt-fw-section-note'}>
                {formatDate(release.publishedAt) && `released ${formatDate(release.publishedAt)} · `}
                github.com/{state.firmwareRepo}
            </span>}
            <Hint hint={'Close this without downloading'}>
                <Button variant={'outline-secondary'} size={'sm'} className={'tt-square-btn'} onClick={props.close}
                    aria-label={'Close'}>
                    <Icon name={'x-lg'}/>
                </Button>
            </Hint>
        </div>
        {!state.enabled ? <div className={'tt-fw-release-row'}>
            <span>
                The online check is switched off, so Teslaterm doesn't contact github.com. Switch it on to look up
                and download the newest release (it also checks for new releases once a day; see "Updates…" on the
                connect screen).
            </span>
            <Button size={'sm'} onClick={() => updateActions.setEnabled(true)}>Switch the online check on</Button>
        </div> : !release ? <div className={'tt-fw-release-row'}>
            {state.checking ?
                <span><span className={'spinner-border spinner-border-sm'} role={'status'}/> Asking github.com…</span> :
                <span>{state.lastError || 'No release is known yet.'}</span>}
            <Button variant={'outline-secondary'} size={'sm'} disabled={state.checking} onClick={updateActions.checkNow}>
                <Icon name={'arrow-repeat'}/> Try again
            </Button>
        </div> : <>
            {/* Plain text: release notes are never shown as HTML */}
            <pre className={'tt-fw-release-notes'}>{release.notes.trim() || 'This release has no notes.'}</pre>
            <div className={'tt-fw-release-board'}>
                <span className={'tt-fw-release-label'}>
                    Board
                    <Hint hint={'A release has one file per UD3 board type. ' + BOARD_HELP.TQFP + '. ' + BOARD_HELP.QFN +
                        '. Newer firmware reports its board, so Teslaterm knows it for UD3s that were connected ' +
                        'before.'}>
                        <Icon name={'question-circle'} className={'tt-field-help'}/>
                    </Hint>
                </span>
                {FIRMWARE_TARGETS.map((option) => <Hint key={option} hint={BOARD_HELP[option]}>
                    <Form.Check
                        type={'radio'}
                        inline
                        name={'fw-release-board'}
                        id={`fw-release-board-${option}`}
                        label={option}
                        checked={target === option}
                        disabled={props.locked || busy}
                        onChange={() => setPicked(option)}
                    />
                </Hint>)}
                <span className={'tt-spacer'}/>
                <Hint hint={!target ? 'Choose the board first' : !asset ?
                    `Release ${release.version} has no file for ${target} boards` :
                    `Downloads ${asset.name} from github.com, checks that it is a complete firmware file and puts ` +
                    'it in as the UD3 firmware above. Nothing is written to a UD3 yet.'}>
                    <Button size={'sm'} disabled={!target || !asset || props.locked || busy}
                        onClick={() => updateActions.downloadFirmware(target)}>
                        {busy ? <span className={'spinner-border spinner-border-sm'} role={'status'}/> :
                            <Icon name={'cloud-download'}/>} Download and use{target ? ` (${target})` : ''}
                    </Button>
                </Hint>
            </div>
            <div className={'tt-fw-release-info'}>
                {props.coils.filter((c) => firmwareTargetOf(c.seen?.version)).map((c) => <div key={c.name}>
                    <Icon name={'check2'}/> {c.name} reported a {firmwareTargetOf(c.seen.version)} board when it was
                    last connected ({formatDate(c.seen.seenAt)})
                </div>)}
                {distinct.length > 1 && <div className={'tt-fw-warn-text'}>
                    <Icon name={'exclamation-triangle'}/> The selected coils have different boards. One update installs
                    one file: update the {distinct.join(' and the ')} coils in separate runs.
                </div>}
                {(props.coils.length === 0 || knownTargets.length < props.coils.length) && <div>
                    <Icon name={'info-circle'}/> {props.coils.length === 0 ? 'No coil is selected yet. ' :
                        knownTargets.length === 0 ? 'The board of the selected coils is not known (older firmware ' +
                            'doesn\'t report it): look at the UD3 and choose. ' :
                            'The board of some selected coils is not known (older firmware doesn\'t report it). '}
                    {BOARD_HELP.TQFP}. {BOARD_HELP.QFN}.
                </div>}
                <div>
                    <Icon name={'shield-check'}/> Safety net: before anything is written, the UD3's bootloader reports
                    its chip, and a file made for the other board's chip is refused. A UD3 that reports its board
                    (newer firmware) is checked against the file even before that. Neither check can tell whether a
                    firmware version suits your coil.
                </div>
                {custom.map((c) => <div key={c.name} className={'tt-fw-warn-text'}>
                    <Icon name={'exclamation-triangle'}/> {c.name} runs a custom firmware
                    build, {describeFirmware(c.seen.version).replace(/^Custom firmware, /, '')}. Installing the
                    release replaces it.
                </div>)}
            </div>
        </>}
        {state.download.phase !== 'idle' && state.download.text && <div
            className={state.download.phase === 'error' ? 'tt-fw-file-error' : 'tt-fw-release-status'}
            role={'status'}
        >
            <Icon name={state.download.phase === 'error' ? 'exclamation-triangle-fill' :
                state.download.phase === 'done' ? 'check-circle-fill' : 'cloud-download'}/> {state.download.text}
        </div>}
    </div>;
}

interface SetupCoilProps {
    // What the UD3 at this address reported when it was last connected
    seen?: LastSeenUD3;
    // The chosen file is a release file for another board than this UD3 reported
    boardWarning?: string;
    candidate: Candidate;
    selected: boolean;
    toggle: () => any;
    inBootloader: boolean;
    setInBootloader: (value: boolean) => any;
    installs: string[];
    hasFiles: boolean;
    problem?: string;
}

function SetupCoil(props: SetupCoilProps) {
    const {candidate} = props;
    const network = isNetwork(candidate.target);
    return <li className={'tt-fw-coil tt-fw-pick' + (props.selected ? ' tt-fw-pick-on' : '')}>
        <div
            className={'tt-fw-coil-row tt-fw-pick-row'}
            role={'checkbox'}
            aria-checked={props.selected}
            tabIndex={0}
            onClick={props.toggle}
            onKeyDown={(ev) => {
                if (ev.key === ' ' || ev.key === 'Enter') {
                    ev.preventDefault();
                    props.toggle();
                }
            }}
        >
            <span className={'tt-fw-check'}><Icon name={props.selected ? 'check-square-fill' : 'square'}/></span>
            <span className={'tt-coil-icon'}><Icon name={connectionTypeIcon(candidate.target.type)}/></span>
            <span className={'tt-coil-titles'}>
                <span className={'tt-coil-name'}>{candidate.name}</span>
                <span className={'tt-coil-subtitle'}>
                    {describeTarget(candidate.target)} · {getConnectionTypeInfo(candidate.target.type).label}
                    {!candidate.fromList && ' · favourite'}
                </span>
            </span>
            <Hint hint={network ?
                'The firmware is uploaded to the Fibernet interface by FTP, which writes it to the UD3. A Fibernet ' +
                'firmware is installed the same way.' :
                'The UD3 is restarted into its bootloader and the firmware is written over the serial connection.'}>
                <span className={'tt-fw-chip'}><Icon name={network ? 'hdd-network' : 'usb-plug'}/> {methodLabel(candidate.target)}</span>
            </Hint>
        </div>
        {props.selected && <div className={'tt-fw-pick-detail'}>
            {props.problem ?
                <span className={'tt-coil-problem'}><Icon name={'exclamation-triangle'}/> {props.problem}</span> :
                props.installs.length > 0 ?
                    <span className={'tt-fw-installs'}><Icon name={'arrow-down-circle'}/> Installs {props.installs.join(' and ')}</span> :
                    props.hasFiles ?
                        <span className={'tt-coil-problem'}><Icon name={'info-circle'}/> Nothing to install on this coil</span> :
                        <span className={'tt-muted-text'}>Choose a firmware file above</span>}
            {props.seen && <Hint hint={`What ${props.seen.name} reported when it was last connected with this ` +
                `Teslaterm (${formatDate(props.seen.seenAt)}). ${describeHardware(props.seen.version)}`}>
                <span className={'tt-fw-seen'}>
                    <Icon name={'cpu'}/> {describeFirmware(props.seen.version)}
                    {firmwareTargetOf(props.seen.version) && ` · ${firmwareTargetOf(props.seen.version)} board`}
                </span>
            </Hint>}
            {props.boardWarning && <span className={'tt-coil-problem'}>
                <Icon name={'exclamation-triangle'}/> {props.boardWarning}
            </span>}
            <Hint hint={network ?
                'Use this if an earlier update failed and the UD3 is stuck in its bootloader (Fibernet answers, but ' +
                'the UD3 doesn\'t connect). Teslaterm then only talks to Fibernet, which writes the firmware to the ' +
                'UD3 again. The kill bit and bus checks are skipped: the bootloader doesn\'t run the coil, but you ' +
                'have to confirm the bus is discharged. A Fibernet firmware can\'t be installed this way.' :
                'Use this if an earlier update failed and the UD3 is stuck in its bootloader (it ' +
                'doesn\'t connect normally). The kill bit and bus checks are skipped: the bootloader doesn\'t run ' +
                'the coil, but you have to confirm the bus is discharged.'}>
                <Form.Check
                    type={'switch'}
                    id={`fw-bl-${candidate.key}`}
                    className={'tt-fw-switch'}
                    label={'Already in the bootloader'}
                    checked={props.inBootloader}
                    onChange={(ev) => props.setInBootloader(ev.target.checked)}
                />
            </Hint>
        </div>}
    </li>;
}

// ---- Log ----

function LogView(props: {log: FirmwareLogLine[], coilNames: string[]}) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = ref.current;
        if (el) {
            el.scrollTop = el.scrollHeight;
        }
    }, [props.log.length]);
    if (props.log.length === 0) {
        return null;
    }
    const icon = {error: 'x-circle-fill', info: 'dot', ok: 'check-circle-fill', warn: 'exclamation-triangle-fill'};
    return <div className={'tt-fw-log'} ref={ref} aria-live={'polite'}>
        {props.log.map((line, i) => <div key={i} className={`tt-fw-log-line tt-fw-log-${line.level}`}>
            <span className={'tt-fw-log-time'}>{new Date(line.time).toLocaleTimeString()}</span>
            <Icon name={icon[line.level]} className={'tt-fw-log-icon'}/>
            {line.coil !== undefined && <span className={'tt-fw-log-coil'}>{props.coilNames[line.coil]}</span>}
            <span className={'tt-fw-log-text'}>{line.text}</span>
        </div>)}
    </div>;
}

// ---- Window ----

export interface FirmwareUpdateProps {
    // The coils of the connect screen's list
    listTargets: ConnectionTarget[];
    favourites: Favourite[];
    // Closes the update window (back to the connect screen)
    onClose?: () => any;
    // Opened from the update notice: the newest release from GitHub is offered right away
    offerRelease?: boolean;
    // Opened from the recovery popup (render/fibernet): the Fibernets whose UD3 didn't answer. Their coils start
    // selected with "Already in the bootloader" on, and the release panel is open (nothing is downloaded by itself)
    recover?: {address: string, name?: string}[];
    // Opened from the Fibernet firmware notice: the newest Fibernet release is downloaded into its slot right away
    offerFibernetRelease?: boolean;
}

export function FirmwareUpdate(props: FirmwareUpdateProps) {
    const state = useFirmwareState();
    const candidates = useMemo(
        () => collectCandidates(props.listTargets, props.favourites),
        [props.listTargets, props.favourites],
    );
    const recovering = (props.recover ?? []).length > 0 ?
        candidates.filter((c) => isRecoveryTarget(c.target, props.recover)) : [];
    const [selected, setSelected] = useState<Set<string>>(
        // A recovery is for the silent UD3s only; the others can be added by hand
        () => new Set((recovering.length > 0 ? recovering : candidates.filter((c) => c.fromList)).map((c) => c.key)),
    );
    const [inBootloader, setInBootloader] = useState<Set<string>>(() => new Set(recovering.map((c) => c.key)));
    const [installUD3, setInstallUD3] = useState(true);
    const [installFibernet, setInstallFibernet] = useState(true);
    const [confirming, setConfirming] = useState(false);
    // Versions, the newest release and the download (main/updates/UpdateCheck.ts)
    const updates = useUpdateState();
    const [releaseOpen, setReleaseOpen] = useState(!!props.offerRelease || recovering.length > 0);
    useEffect(() => {
        if (props.offerFibernetRelease) {
            updateActions.downloadFibernet();
        }
    }, []);
    const fibernetDownload = updates?.fibernetDownload;
    const seenFor = (c: Candidate) => updates?.lastSeen[describeTarget(c.target)];

    const setup = state.phase === 'setup';
    const hasUD3 = !!state.files.ud3 && installUD3;
    const hasFibernet = !!state.files.fibernet && installFibernet;
    const chosen = candidates.filter((c) => selected.has(c.key));
    const installsFor = (c: Candidate) => [
        hasUD3 && 'the UD3 firmware',
        // Fibernet is restarted through the UD3: not while the UD3 is in its bootloader
        hasFibernet && isNetwork(c.target) && !inBootloader.has(c.key) && 'the Fibernet firmware',
    ].filter((s): s is string => !!s);
    const problemFor = (c: Candidate) => {
        for (const other of chosen) {
            if (other.key !== c.key && candidates.indexOf(other) < candidates.indexOf(c)) {
                const same = sameCoilAs(other.target, c.target);
                if (same) {
                    return `Same UD3 as "${other.name}" (${same})`;
                }
            }
        }
        return undefined;
    };
    const boardWarningFor = (c: Candidate) => {
        const release = hasUD3 ? state.files.ud3?.release : undefined;
        const board = firmwareTargetOf(seenFor(c)?.version);
        return release && board && board !== release.target ?
            `The chosen file is for ${release.target} boards, but this UD3 reported a ${board} board when it was ` +
            'last connected. If that is still the UD3 at this address, the update will refuse it.' : undefined;
    };
    const customChosen = hasUD3 ? chosen.filter((c) => {
        const version = seenFor(c)?.version;
        return version?.fwVersion && version.fwBuild !== 'release';
    }) : [];
    const fibernetUnused = state.files.fibernet && !chosen.some((c) => isNetwork(c.target)) ?
        'Only used for coils connected over the network' : undefined;

    const startProblem = (() => {
        if (!state.files.ud3 && !state.files.fibernet) {
            return 'Choose a firmware file first';
        }
        if (!hasUD3 && !hasFibernet) {
            return 'Nothing to install';
        }
        if (chosen.length === 0) {
            return 'Select the coils to update';
        }
        const duplicate = chosen.find((c) => problemFor(c));
        if (duplicate) {
            return `${duplicate.name}: ${problemFor(duplicate)}`;
        }
        if (chosen.some((c) => installsFor(c).length === 0)) {
            return 'A selected coil gets nothing (a Fibernet firmware needs a network connection and a running ' +
                'UD3): deselect it';
        }
        return undefined;
    })();

    const start = () => {
        const request: FirmwareUpdateRequest = {
            fibernet: hasFibernet,
            targets: chosen.map((c) => ({
                alreadyInBootloader: inBootloader.has(c.key),
                name: c.name,
                target: c.target,
            })),
            ud3: hasUD3,
        };
        setConfirming(false);
        processIPC.send(channels.start, request);
    };
    const toggle = (set: Set<string>, key: string) => {
        const next = new Set(set);
        if (next.has(key)) {
            next.delete(key);
        } else {
            next.add(key);
        }
        return next;
    };

    const phaseInfo: {[phase in FirmwareUpdateState['phase']]: [string, string, string]} = {
        aborted: ['x-octagon', 'Stopped, nothing was flashed', 'tt-fw-pill-bad'],
        finished: state.coils.some((c) => c.phase === 'failed') ?
            ['exclamation-triangle', 'Finished with errors', 'tt-fw-pill-bad'] :
            ['check-circle', 'Finished', 'tt-fw-pill-good'],
        securing: ['shield-lock', 'Making the coils safe', 'tt-fw-pill-busy'],
        setup: ['sliders', 'Choose files and coils', ''],
        updating: ['lightning-charge', 'Updating', 'tt-fw-pill-busy'],
    };
    const [pillIcon, pillText, pillClass] = phaseInfo[state.phase];
    const waitingForUser = state.coils.filter((c) => c.phase === 'confirm').length;

    return <div className={'tt-fw'}>
        <header className={'tt-fw-header'}>
            <span className={'tt-fw-header-icon'}><Icon name={'cpu'}/></span>
            <div className={'tt-fw-header-text'}>
                <h1 className={'tt-fw-title'}>Firmware update</h1>
                <div className={'tt-card-subtitle'}>
                    Every coil gets the kill bit and its bus switched off, and its settings are saved. Flashing only
                    starts once all buses are discharged.
                </div>
            </div>
            <Button
                variant={'outline-secondary'}
                size={'sm'}
                className={'tt-fw-header-button'}
                title={'Before every update Teslaterm saves each UD3\'s settings in this folder, one file per coil and ' +
                    'update. To restore them, open the coil\'s Settings and use "Import JSON".'}
                onClick={() => processIPC.send(channels.openBackupFolder, undefined)}
            >
                <Icon name={'folder2-open'}/> Settings backups
            </Button>
            <span className={'tt-fw-pill ' + pillClass}><Icon name={pillIcon}/> {pillText}</span>
        </header>
        <div className={'tt-fw-body'}>
            <section className={'tt-fw-section'}>
                <h2 className={'tt-fw-section-title'}><span className={'tt-fw-num'}>1</span> Firmware</h2>
                <div className={'tt-fw-files'}>
                    <FileSlot
                        kind={'ud3'}
                        title={'UD3 firmware'}
                        extension={'cyacd'}
                        hint={'The UD3 firmware image (.cyacd) from the UD3 release or your own build. Its chip-ID is ' +
                            'checked against the UD3 before anything is written.'}
                        file={state.files.ud3}
                        error={state.fileErrors.ud3}
                        locked={!setup}
                        extraAction={<Hint hint={'Looks up the newest release of the UD3 firmware on github.com ' +
                            '(Netzpfuscher/UD3), shows what is new and downloads the file for your board. It is ' +
                            'checked and then used like a file you chose yourself.'}>
                            <Button variant={'outline-secondary'} size={'sm'} disabled={!setup}
                                aria-expanded={releaseOpen} onClick={() => setReleaseOpen(!releaseOpen)}>
                                <Icon name={'cloud-download'}/> Get latest release from GitHub
                            </Button>
                        </Hint>}
                    />
                    <FileSlot
                        kind={'fibernet'}
                        title={'Fibernet firmware'}
                        extension={'hex'}
                        hint={'Firmware of the Fibernet network interface (.hex). Only for coils connected over the ' +
                            'network; it is installed after the UD3 firmware.'}
                        file={state.files.fibernet}
                        error={state.fileErrors.fibernet}
                        locked={!setup}
                        unused={fibernetUnused}
                        extraAction={<>
                            <Hint hint={'Looks up the newest release of the Fibernet firmware on github.com ' +
                                `(${updates?.fibernetRepo ?? 'TMaxElectronics/UD3-Fibernet-Firmware'}) and downloads its ` +
                                'image. Its size and checksum are compared with the release\'s own file list, then ' +
                                'it is used like a file you chose yourself. Nothing is installed by this.'}>
                                <Button variant={'outline-secondary'} size={'sm'}
                                    disabled={!setup || fibernetDownload?.phase === 'busy'}
                                    onClick={updateActions.downloadFibernet}>
                                    <Icon name={'cloud-download'}/> Get latest release from GitHub
                                </Button>
                            </Hint>
                            {fibernetDownload && fibernetDownload.phase !== 'idle' && fibernetDownload.text && <div
                                className={fibernetDownload.phase === 'error' ? 'tt-fw-file-error' :
                                    'tt-fw-release-status'}
                                role={'status'}
                            >
                                <Icon name={fibernetDownload.phase === 'error' ? 'exclamation-triangle-fill' :
                                    fibernetDownload.phase === 'done' ? 'check-circle-fill' : 'cloud-download'}/>
                                {' '}{fibernetDownload.text}
                            </div>}
                        </>}
                    />
                </div>
                {setup && releaseOpen && updates && <ReleasePanel
                    state={updates}
                    coils={chosen.map((c) => {
                        const seen = seenFor(c);
                        return {name: seen && seen.name !== c.name ? `${seen.name} (${c.name})` : c.name, seen};
                    })}
                    locked={!setup}
                    autoStart={!!props.offerRelease}
                    close={() => setReleaseOpen(false)}
                />}
                {setup && state.files.ud3 && state.files.fibernet && <div className={'tt-fw-which'}>
                    <Form.Check type={'checkbox'} id={'fw-install-ud3'} inline label={'Install the UD3 firmware'}
                        checked={installUD3} onChange={(ev) => setInstallUD3(ev.target.checked)}/>
                    <Form.Check type={'checkbox'} id={'fw-install-fn'} inline label={'Install the Fibernet firmware'}
                        checked={installFibernet} onChange={(ev) => setInstallFibernet(ev.target.checked)}/>
                </div>}
            </section>
            <section className={'tt-fw-section'}>
                <h2 className={'tt-fw-section-title'}>
                    <span className={'tt-fw-num'}>2</span> Coils
                    {setup && <span className={'tt-fw-section-note'}>
                        From the connect list and your favourites · {chosen.length} selected
                    </span>}
                </h2>
                {setup && recovering.length > 0 && <div className={'tt-fw-recovery-note'}>
                    <Icon name={'life-preserver'}/>
                    <span>
                        Firmware recovery for <strong>{recovering.map((c) => c.name).join(', ')}</strong>: the UD3 did
                        not answer, so "Already in the bootloader" is switched on. Teslaterm then only talks to the
                        Fibernet (network interface), which writes the firmware to the UD3 again. Choose a firmware
                        file above, or get the latest release from GitHub, then start the update.
                    </span>
                </div>}
                {setup ? candidates.length === 0 ?
                    <div className={'tt-empty tt-empty-small'}>
                        <div className={'tt-empty-title'}>No coils</div>
                        <div className={'tt-empty-text'}>Add the coils to the connect list (or your favourites) first.</div>
                    </div> :
                    <ul className={'tt-fw-coils'}>
                        {candidates.map((c) => <SetupCoil
                            key={c.key}
                            candidate={c}
                            selected={selected.has(c.key)}
                            toggle={() => setSelected(toggle(selected, c.key))}
                            inBootloader={inBootloader.has(c.key)}
                            setInBootloader={(on) => setInBootloader(on !== inBootloader.has(c.key) ?
                                toggle(inBootloader, c.key) : inBootloader)}
                            installs={installsFor(c)}
                            hasFiles={!!state.files.ud3 || !!state.files.fibernet}
                            problem={problemFor(c)}
                            seen={seenFor(c)}
                            boardWarning={boardWarningFor(c)}
                        />)}
                    </ul> :
                    <ul className={'tt-fw-coils'}>
                        {state.coils.map((coil, i) => <RunningCoil
                            key={i} coil={coil} index={i} dischargedVolts={state.dischargedVolts}
                        />)}
                    </ul>}
            </section>
            {state.log.length > 0 && <section className={'tt-fw-section'}>
                <h2 className={'tt-fw-section-title'}><span className={'tt-fw-num'}>3</span> Log</h2>
                <LogView log={state.log} coilNames={state.coils.map((c) => c.name)}/>
            </section>}
        </div>
        <footer className={'tt-fw-footer'}>
            {setup && !confirming && <>
                <div className={'tt-fw-footer-info'}>
                    {startProblem ?
                        <><Icon name={'info-circle'}/> {startProblem}</> :
                        <><Icon name={'shield-check'}/> {chosen.length === 1 ? '1 coil' : `${chosen.length} coils`} ready
                            to be made safe and updated</>}
                </div>
                <Button size={'lg'} disabled={!!startProblem} onClick={() => setConfirming(true)}>
                    <Icon name={'lightning-charge-fill'}/> Start update…
                </Button>
            </>}
            {setup && confirming && <div className={'tt-fw-final'}>
                <div className={'tt-fw-final-text'}>
                    <strong>Ready to update {chosen.length === 1 ? `"${chosen[0].name}"` : `${chosen.length} coils`}?</strong>
                    <span>
                        Teslaterm connects to {chosen.length === 1 ? 'the coil' : 'every coil'}, saves its settings,
                        sets the kill bit, switches the bus off and waits for it to discharge. Don't power off or unplug
                        a coil while it is flashed.
                        {customChosen.length > 0 && <strong className={'tt-fw-warn-text'}>
                            {' '}{customChosen.map((c) => c.name).join(', ')} {customChosen.length === 1 ? 'runs' : 'run'} a
                            custom firmware build: this update replaces it.
                        </strong>}
                    </span>
                </div>
                <Button variant={'outline-secondary'} onClick={() => setConfirming(false)}>Back</Button>
                <Button variant={'danger'} onClick={start} autoFocus><Icon name={'lightning-charge-fill'}/> Start update</Button>
            </div>}
            {state.phase === 'securing' && <>
                <div className={'tt-fw-footer-info'}>
                    <span className={'spinner-border spinner-border-sm'} role={'status'}/>
                    {waitingForUser > 0 ?
                        `Waiting for you to confirm ${waitingForUser === 1 ? 'one bus' : `${waitingForUser} buses`}` :
                        'Making the coils safe. Nothing has been written yet.'}
                </div>
                <Button variant={'outline-secondary'} onClick={() => processIPC.send(channels.cancel, undefined)}>
                    Cancel
                </Button>
            </>}
            {state.phase === 'updating' && <div className={'tt-fw-footer-info'}>
                <Icon name={'exclamation-triangle-fill'} className={'tt-fw-warn-text'}/>
                Updating. Don't power off or unplug the coils.
            </div>}
            {(state.phase === 'finished' || state.phase === 'aborted') && <>
                <div className={'tt-fw-footer-info'}>
                    {state.phase === 'finished' ?
                        'The coils are disconnected. Connect them as usual from the connect screen.' :
                        'Nothing was flashed. Check the log, then try again.'}
                </div>
                <Button onClick={() => processIPC.send(channels.reset, undefined)}>
                    <Icon name={'arrow-counterclockwise'}/> {state.phase === 'finished' ? 'New update' : 'Back to setup'}
                </Button>
                {state.phase === 'finished' && props.onClose && <Button
                    variant={'outline-secondary'}
                    onClick={() => {
                        processIPC.send(channels.reset, undefined);
                        props.onClose();
                    }}
                >
                    <Icon name={'plug'}/> Back to connection menu
                </Button>}
            </>}
        </footer>
    </div>;
}
