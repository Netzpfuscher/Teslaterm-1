import React, {useEffect, useMemo, useState} from "react";
import {Button, Modal} from "react-bootstrap";
import {
    ConnectionSetup,
    ConnectionTarget,
    ConnectRequest,
    describeTarget,
    Favourite,
    getTargetProblem,
    makeDefaultTarget,
    makeId,
    sameCoilAs,
    targetsEqual,
} from "../../common/ConnectionConfig";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {AdvancedOptions} from "../../common/Options";
import {SimBuildState} from "../../common/SimProgram";
import {SyncedUIConfig} from "../../common/UIConfig";
import {ExtraScreen, TopScreen} from "../App";
import {selectFileForFRViewer} from "../flightrecord/FlightRecordingScreen";
import {processIPC} from "../ipc/IPCProvider";
import {useIPCListener} from "../TTComponent";
import {Hint, Icon, useConfirm} from "../TTWidgets";
import {AdvancedOptionsForm} from "./AdvancedOptionsForm";
import {CoilEntry, CoilList, entryDisplayName, findFavourite} from "./CoilList";
import {Favourites} from "./Favourites";
import {SetupPicker} from "./SetupPicker";
import {DeviceSuggestions} from "./TargetForm";
import {FirmwareUpdate, isFirmwareUpdateRunning, useFirmwareState} from "./FirmwareUpdate";
import {PopOutWindow} from "../PopOutWindow";
import {Toasts} from "../control/Toasts";
import {AppUpdateNotice} from "../updates/UpdateNotices";
import {UpdateSettingsDialog} from "../updates/UpdateSettings";

// Opening the coils takes longer than this: the dialog offers to go back
const OPENING_SLOW_MS = 15_000;

export interface ConnectScreenProps {
    config: SyncedUIConfig;
    connecting: boolean;
    setDarkMode: (newVal: boolean) => void;
    openExtraScreen: (screen: ExtraScreen) => void;
    // The session was closed to update firmware (update notice): open the firmware update window now
    openFirmwareNow?: boolean;
    firmwareOpened?: () => any;
    // With openFirmwareNow, from the recovery popup: the Fibernets whose UD3 didn't answer (common/FibernetTypes.ts)
    firmwareRecover?: {address: string, name?: string}[];
    // With openFirmwareNow, from the Fibernet firmware notice: the newest Fibernet release is fetched right away
    firmwareFibernet?: boolean;
}

function makeEntry(target: ConnectionTarget, pristine: boolean): CoilEntry {
    return {key: makeId(), pristine, target: structuredClone(target)};
}

function sameList(targets: ConnectionTarget[], entries: CoilEntry[]) {
    return targets.length === entries.length && targets.every((t, i) => targetsEqual(t, entries[i].target));
}

const saveConfig = (update: Partial<SyncedUIConfig>) => processIPC.send(IPC_CONSTANTS_TO_MAIN.setUIConfig, update);

function uniqueName(base: string, taken: string[]) {
    if (!taken.includes(base)) {
        return base;
    }
    for (let i = 2; ; ++i) {
        const candidate = `${base} (${i})`;
        if (!taken.includes(candidate)) {
            return candidate;
        }
    }
}

/** Polls the main process for serial ports / UD3s on the network to suggest in the forms */
function useDeviceSuggestions(): DeviceSuggestions {
    const [serialPorts, setSerialPorts] = useState([]);
    const [udpDevices, setUDPDevices] = useState([]);
    const [cachedCoils, setCachedCoils] = useState([]);
    const [lastSimProgram, setLastSimProgram] = useState('');
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connect.setSerialSuggestions, setSerialPorts);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connect.setUDPSuggestions, setUDPDevices);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connect.setCachedCoils, setCachedCoils);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connect.setLastSimProgram, setLastSimProgram);
    const [simBuild, setSimBuild] = useState<SimBuildState>({built: undefined, source: ''});
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connect.simBuildState, setSimBuild);
    useEffect(() => {
        const request = () => processIPC.send(IPC_CONSTANTS_TO_MAIN.connect.requestSuggestions, undefined);
        request();
        const timer = setInterval(request, 10000);
        return () => clearInterval(timer);
    }, []);
    return useMemo(
        () => ({cachedCoils, lastSimProgram, serialPorts, simBuild, udpDevices}),
        [cachedCoils, lastSimProgram, serialPorts, simBuild, udpDevices],
    );
}

interface TopBarProps extends ConnectScreenProps {
    firmwareOpen: boolean;
    firmwareRunning: boolean;
    openFirmware: () => any;
    openUpdates: () => any;
}

function TopBar(props: TopBarProps) {
    const dark = props.config.darkMode;
    return <header className={'tt-connect-topbar'}>
        <Hint
            hint={props.firmwareRunning ?
                'A firmware update is running. Click to show its window.' :
                'Update the firmware of your coils (UD3 over USB/serial or Fibernet, Fibernet itself over the ' +
                'network). Opens its own window: the coils are made safe (kill bit, bus off and discharged) first.'}
            placement={'bottom'}
        >
            <Button
                variant={props.firmwareRunning ? 'warning' : 'outline-secondary'}
                size={'sm'}
                active={props.firmwareOpen}
                onClick={props.openFirmware}
            >
                {props.firmwareRunning ?
                    <><span className={'spinner-border spinner-border-sm'} role={'status'}/> Firmware update running…</> :
                    <><Icon name={'cpu'}/> Firmware update…</>}
            </Button>
        </Hint>
        <Hint
            hint={'Open a black box recording (.zip) to look at the telemetry and events of an earlier session, e.g. ' +
                'after a fault. While connected, save one from the top bar menu: Save black box recording'}
            placement={'bottom'}
        >
            <Button
                variant={'outline-secondary'}
                size={'sm'}
                onClick={() => {
                    props.openExtraScreen(TopScreen.flight_recording);
                    selectFileForFRViewer();
                }}
            >
                <Icon name={'activity'}/> Open black box recording…
            </Button>
        </Hint>
        <Hint
            hint={'The online check for new releases of the UD3 firmware and of Teslaterm (on / off), what it found, ' +
                'and the versions and UD3s you chose to ignore'}
            placement={'bottom'}
        >
            <Button variant={'outline-secondary'} size={'sm'} onClick={props.openUpdates}>
                <Icon name={'arrow-up-circle'}/> Updates…
            </Button>
        </Hint>
        <Hint hint={dark ? 'Switch to light mode' : 'Switch to dark mode'} placement={'bottom-end'}>
            <Button
                variant={'outline-secondary'}
                size={'sm'}
                className={'tt-square-btn'}
                onClick={() => props.setDarkMode(!dark)}
                aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
                <Icon name={dark ? 'sun' : 'moon-stars'}/>
            </Button>
        </Hint>
    </header>;
}

export function ConnectScreen(props: ConnectScreenProps) {
    const config = props.config;
    const suggestions = useDeviceSuggestions();
    const [entries, setEntries] = useState<CoilEntry[]>(
        () => config.connectionList.map((target) => makeEntry(target, false)),
    );
    const [selectedKey, setSelectedKey] = useState(() => entries[0]?.key);
    const [advanced, setAdvanced] = useState<AdvancedOptions>(config.advancedOptions);
    const [activeSetupId, setActiveSetupId] = useState<string>();
    const [renamingFavId, setRenamingFavId] = useState<string>();
    const [confirmDialog, confirm] = useConfirm();
    const [firmwareOpen, setFirmwareOpen] = useState(false);
    // Opened by "Close session and update firmware" of the update notice: the newest release is offered right away
    const [firmwareWithRelease, setFirmwareWithRelease] = useState(false);
    const [firmwareRecover, setFirmwareRecover] = useState<{address: string, name?: string}[]>([]);
    const [firmwareWithFibernet, setFirmwareWithFibernet] = useState(false);
    useEffect(() => {
        if (props.openFirmwareNow) {
            // A recovery doesn't download by itself: the window opens with the coils set to recovery
            setFirmwareWithRelease(!props.firmwareRecover?.length && !props.firmwareFibernet);
            setFirmwareWithFibernet(!!props.firmwareFibernet);
            setFirmwareRecover(props.firmwareRecover ?? []);
            setFirmwareOpen(true);
            props.firmwareOpened?.();
        }
    }, [props.openFirmwareNow]);
    const closeFirmware = () => {
        setFirmwareOpen(false);
        setFirmwareRecover([]);
        setFirmwareWithRelease(false);
        setFirmwareWithFibernet(false);
    };
    const [updatesOpen, setUpdatesOpen] = useState(false);
    const firmwareRunning = isFirmwareUpdateRunning(useFirmwareState());

    // The firmware updater uses the coils itself
    const firmwareBlock = firmwareRunning ? 'A firmware update is running. Connect once it is finished.' :
        firmwareOpen ? 'Close the firmware update window first' : undefined;
    const firstProblem = (() => {
        for (let i = 0; i < entries.length; ++i) {
            const problem = getTargetProblem(entries[i].target);
            if (problem) {
                const which = entries.length > 1 ? `Coil ${i + 1} ("${entryDisplayName(config.favourites, entries[i].target)}")` : 'Coil';
                return `${which}: ${problem.charAt(0).toLowerCase()}${problem.substring(1)}`;
            }
        }
        // The same UD3 twice: the second connection would fight the first one
        for (let i = 0; i < entries.length; ++i) {
            for (let j = 0; j < i; ++j) {
                const same = sameCoilAs(entries[j].target, entries[i].target);
                if (same) {
                    return `Coil ${j + 1} and coil ${i + 1} are the same UD3 (${same}). Remove one or change its address.`;
                }
            }
        }
        return undefined;
    })();
    const activeSetup = config.setups.find((setup) => setup.id === activeSetupId);
    const setupModified = activeSetup !== undefined && (
        !sameList(activeSetup.targets, entries) || JSON.stringify(activeSetup.advanced) !== JSON.stringify(advanced)
    );

    // ---- Coil list ----
    const setTarget = (key: string, target: ConnectionTarget) => setEntries((old) => old.map(
        (entry) => entry.key === key ? {...entry, pristine: false, target} : entry,
    ));
    const addEntry = (target?: ConnectionTarget, pristine: boolean = true) => {
        const defaultPort = suggestions.serialPorts[0]?.path || '';
        const entry = makeEntry(target || makeDefaultTarget(defaultPort), pristine);
        setEntries((old) => [...old, entry]);
        setSelectedKey(entry.key);
    };
    const removeEntry = (key: string) => {
        const index = entries.findIndex((entry) => entry.key === key);
        const remaining = entries.filter((entry) => entry.key !== key);
        setEntries(remaining);
        if (selectedKey === key) {
            setSelectedKey(remaining[Math.min(index, remaining.length - 1)]?.key);
        }
    };
    // Opening the coils: the button is locked and a dialog shows until the main screen appears (this screen goes away)
    const [opening, setOpening] = useState<{count: number, names: string[], since: number, error?: string}>();
    const [, tick] = useState(0);
    useIPCListener(IPC_CONSTANTS_TO_RENDERER.connect.connectFailed, (error: string) =>
        setOpening((old) => old ? {...old, error} : old));
    useEffect(() => {
        if (!opening || opening.error) {
            return;
        }
        // For the "takes longer than usual" note
        const timer = window.setInterval(() => tick((n) => n + 1), 1000);
        return () => window.clearInterval(timer);
    }, [opening]);
    const connect = (targets: ConnectionTarget[], advancedOptions: AdvancedOptions) => {
        if (opening && !opening.error) {
            // Already opening: a second click (or Enter) would open every coil twice
            return;
        }
        if (firmwareBlock) {
            return;
        }
        setOpening({count: targets.length, names: targets.map((t) => entryDisplayName(config.favourites, t)),
            since: Date.now()});
        const request: ConnectRequest = {advanced: advancedOptions, targets};
        processIPC.send(IPC_CONSTANTS_TO_MAIN.connect.connect, request);
    };
    const slow = opening && !opening.error && Date.now() - opening.since > OPENING_SLOW_MS;
    const openingDialog = <Modal show={!!opening} centered backdrop={'static'} keyboard={false}>
        <Modal.Header>
            <Modal.Title>{opening?.error ? 'Couldn\'t open the coils' :
                `Opening ${opening?.count === 1 ? 'the coil' : `${opening?.count} coils`}…`}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
            {opening?.error ? <>
                <p>{opening.error}</p>
                <p className={'tt-note'}>Check the settings and try again.</p>
            </> : <>
                <p><span className={'spinner-border spinner-border-sm'} role={'status'}/> {opening?.names.join(', ')}</p>
                <p className={'tt-note'}>
                    The main screen opens as soon as the coils are set up; the connections finish there.
                </p>
                {slow && <p className={'tt-note'}>
                    This takes longer than usual. If nothing happens, go back and check the settings (and that
                    no other Teslaterm uses the same ports).
                </p>}
            </>}
        </Modal.Body>
        {(opening?.error || slow) && <Modal.Footer>
            <Button variant={opening?.error ? 'primary' : 'outline-secondary'} onClick={() => {
                if (!opening?.error) {
                    // Gives up: whatever was started is closed, the screen can try again
                    processIPC.send(IPC_CONSTANTS_TO_MAIN.clearCoils, undefined);
                }
                setOpening(undefined);
            }}>{opening?.error ? 'OK' : 'Back'}</Button>
        </Modal.Footer>}
    </Modal>;

    // ---- Favourites ----
    const addFavouriteToList = (fav: Favourite) => {
        const selected = entries.find((entry) => entry.key === selectedKey);
        if (selected?.pristine) {
            // Fill the empty slot the user just added instead of adding yet another coil
            setEntries((old) => old.map((entry) => entry.key === selected.key ?
                {...entry, pristine: false, target: structuredClone(fav.target)} :
                entry,
            ));
        } else {
            addEntry(fav.target, false);
        }
    };
    const toggleFavourite = async (entry: CoilEntry) => {
        const existing = findFavourite(config.favourites, entry.target);
        if (existing) {
            const ok = await confirm({
                body: <>Remove <strong>{existing.name}</strong> from the favourites? The coil stays in the list.</>,
                confirmLabel: 'Remove',
                danger: true,
                title: 'Remove favourite',
            });
            if (ok) {
                saveConfig({favourites: config.favourites.filter((fav) => fav.id !== existing.id)});
            }
        } else {
            const fav: Favourite = {
                id: makeId(),
                name: uniqueName(describeTarget(entry.target), config.favourites.map((f) => f.name)),
                target: structuredClone(entry.target),
            };
            saveConfig({favourites: [...config.favourites, fav]});
            // Let the user type a name right away, like a new folder in a file manager
            setRenamingFavId(fav.id);
        }
    };
    const updateFavourite = (fav: Favourite) => saveConfig({
        favourites: config.favourites.map((old) => old.id === fav.id ? fav : old),
    });
    const removeFavourite = async (fav: Favourite) => {
        const ok = await confirm({
            body: <>Delete the favourite <strong>{fav.name}</strong>?</>,
            confirmLabel: 'Delete',
            danger: true,
            title: 'Delete favourite',
        });
        if (ok) {
            saveConfig({favourites: config.favourites.filter((old) => old.id !== fav.id)});
        }
    };

    // ---- Setups ----
    const loadSetup = (setup: ConnectionSetup) => {
        const newEntries = setup.targets.map((target) => makeEntry(target, false));
        setEntries(newEntries);
        setSelectedKey(newEntries[0]?.key);
        setAdvanced(structuredClone(setup.advanced));
        setActiveSetupId(setup.id);
    };
    const saveNewSetup = () => {
        const setup: ConnectionSetup = {
            advanced: structuredClone(advanced),
            id: makeId(),
            name: uniqueName('New setup', config.setups.map((s) => s.name)),
            targets: entries.map((entry) => structuredClone(entry.target)),
        };
        saveConfig({setups: [...config.setups, setup]});
        setActiveSetupId(setup.id);
        return setup.id;
    };
    const overwriteSetup = async (setup: ConnectionSetup) => {
        const coils = entries.length === 1 ? '1 coil' : `${entries.length} coils`;
        const ok = await confirm({
            body: <>Replace what is saved in <strong>{setup.name}</strong> with the current list ({coils}) and the
                current advanced options?</>,
            confirmLabel: 'Update setup',
            title: 'Update setup',
        });
        if (ok) {
            saveConfig({
                setups: config.setups.map((old) => old.id === setup.id ? {
                    ...old,
                    advanced: structuredClone(advanced),
                    targets: entries.map((entry) => structuredClone(entry.target)),
                } : old),
            });
            setActiveSetupId(setup.id);
        }
    };
    const removeSetup = async (setup: ConnectionSetup) => {
        const ok = await confirm({
            body: <>Delete the setup <strong>{setup.name}</strong>? The coils in it stay in your favourites.</>,
            confirmLabel: 'Delete',
            danger: true,
            title: 'Delete setup',
        });
        if (ok) {
            saveConfig({setups: config.setups.filter((old) => old.id !== setup.id)});
            if (activeSetupId === setup.id) {
                setActiveSetupId(undefined);
            }
        }
    };

    const multiple = entries.length > 1;
    const connectLabel = multiple ? `Connect ${entries.length} coils` : 'Connect';
    return <div className={'tt-connect-screen'}>
        <TopBar
            {...props}
            firmwareOpen={firmwareOpen}
            firmwareRunning={firmwareRunning}
            openFirmware={() => setFirmwareOpen(true)}
            openUpdates={() => setUpdatesOpen(true)}
        />
        <UpdateSettingsDialog show={updatesOpen} onHide={() => setUpdatesOpen(false)}/>
        <Toasts toasts={[]} closeToast={() => {}}>
            <AppUpdateNotice/>
        </Toasts>
        {firmwareOpen && <PopOutWindow
            title={'Teslaterm – Firmware update'}
            width={860}
            height={780}
            onClose={closeFirmware}
        >
            <FirmwareUpdate
                listTargets={entries.map((entry) => entry.target)}
                favourites={config.favourites}
                onClose={closeFirmware}
                offerRelease={firmwareWithRelease}
                recover={firmwareRecover}
                offerFibernetRelease={firmwareWithFibernet}
            />
        </PopOutWindow>}
        <main className={'tt-connect-layout'}>
            <section className={'tt-card tt-coils-card'} aria-label={'Coils to connect'}>
                <div className={'tt-card-heading'}>
                    <div>
                        <h2 className={'tt-card-title'}>Coils to connect</h2>
                        <div className={'tt-card-subtitle'}>Click a coil to show its settings</div>
                    </div>
                    <SetupPicker
                        setups={config.setups}
                        activeId={activeSetupId}
                        modified={setupModified}
                        canSave={!firstProblem}
                        load={loadSetup}
                        connect={(setup) => connect(setup.targets, setup.advanced)}
                        overwrite={overwriteSetup}
                        rename={(setup, name) => saveConfig({
                            setups: config.setups.map((old) => old.id === setup.id ? {...old, name} : old),
                        })}
                        remove={removeSetup}
                        saveNew={saveNewSetup}
                    />
                </div>
                <div className={'tt-card-scroll'}>
                    <form onSubmit={(ev) => {
                        ev.preventDefault();
                        if (!firstProblem) {
                            connect(entries.map((entry) => entry.target), advanced);
                        }
                    }}>
                        <CoilList
                            entries={entries}
                            selectedKey={selectedKey}
                            select={setSelectedKey}
                            setTarget={setTarget}
                            remove={removeEntry}
                            add={() => addEntry()}
                            toggleFavourite={toggleFavourite}
                            favourites={config.favourites}
                            suggestions={suggestions}
                        />
                        {/* Lets Enter in any field connect */}
                        <button type={'submit'} hidden/>
                    </form>
                    <AdvancedOptionsForm options={advanced} setOptions={setAdvanced}/>
                </div>
                <div className={'tt-connect-footer'}>
                    <div className={'tt-connect-footer-info'}>
                        {multiple && <><Icon name={'collection-play'}/> <span>
                            <strong>Show mode:</strong> all coils are controlled together, with a mixer.
                        </span></>}
                    </div>
                    <Hint hint={firmwareBlock || firstProblem} placement={'top-end'}>
                        <Button
                            size={'lg'}
                            className={'tt-connect-button'}
                            disabled={!!firstProblem || !!firmwareBlock || (!!opening && !opening.error)}
                            onClick={() => connect(entries.map((entry) => entry.target), advanced)}
                        >
                            <Icon name={'plug-fill'}/> {connectLabel}
                        </Button>
                    </Hint>
                    {openingDialog}
                </div>
            </section>
            <aside className={'tt-card tt-fav-card'} aria-label={'Favourites'}>
                <div className={'tt-card-heading'}>
                    <div>
                        <h2 className={'tt-card-title'}><Icon name={'heart-fill'} className={'tt-heart-title'}/> Favourites</h2>
                        <div className={'tt-card-subtitle'}>Click to add to the list · Ctrl+click to connect</div>
                    </div>
                </div>
                <div className={'tt-card-scroll'}>
                    <Favourites
                        favourites={config.favourites}
                        listTargets={entries.map((entry) => entry.target)}
                        renamingId={renamingFavId}
                        setRenamingId={setRenamingFavId}
                        addToList={addFavouriteToList}
                        connectOnly={(fav) => connect([fav.target], advanced)}
                        update={updateFavourite}
                        remove={removeFavourite}
                        suggestions={suggestions}
                    />
                </div>
            </aside>
        </main>
        {confirmDialog}
    </div>;
}
