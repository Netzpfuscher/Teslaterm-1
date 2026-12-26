import {resetMasterOntime} from "../ipc/sliders";
import {getUD3State, setUD3State} from "./telemetry/UD3State";
import {checkCoilVMS, coilDisconnected, startupFileChanged} from "../vms/SessionVMS";
import {startTelemetryStream, stopTelemetryStream} from "../ipc/telemetry";
import {getOfflineSimulatedCoils} from "../preview/PreviewState";
import {CoilID} from "../../common/constants";
import {FlightEventType} from "../../common/FlightRecorderTypes";
import {ConnectionStatus, ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {PlayerActivity} from "../../common/MediaTypes";
import {ConnectRequest, toUD3Options} from "../../common/ConnectionConfig";
import {AdvancedOptions} from "../../common/Options";
import {MultiConnectionOptions, SingleConnectionOptions} from "../../common/SingleConnectionOptions";
import {sleep} from "../../common/helper";
import {ipcs} from "../ipc/IPCProvider";
import * as media from "../media/media_player";
import {media_state, resetMediaPlayer} from "../media/media_player";
import {MixerState} from "../media/mixer/MixerState";
import {clearMidiFile} from "../midi/midi_file";
import {previewRouter} from "../preview/PreviewRouter";
import {clearSidFile} from "../sid/sid";
import {renameCoilData, setUIConfig} from "../UIConfigHandler";
import {CommandInterface} from "./commands";
import {ExtraConnections} from "./ExtraConnections";
import {getFlightRecorder} from "./flightrecorder/FlightRecorder";
import {IConnectionState} from "./state/IConnectionState";
import {Idle} from "./state/Idle";
import {resetAllAlarms} from "./telemetry/Alarms";
import {connectStep} from "./ConnectSteps";
import {clearFibernetLinks} from "./FibernetLink";
import {stopAllSimulators} from "./simulator/Simulator";
import {sendStereoToUD3} from "./StereoSync";
import {requestConfig} from "./telemetry/TelemetryFrame";
import {UD3Connection} from "./types/UD3Connection";

const connectionState: Map<CoilID, IConnectionState> = new Map<CoilID, IConnectionState>();
let extraConnections: ExtraConnections;

export function getCoilCommands(coil: CoilID) {
    return new CommandInterface(coil);
}

export function getConnectionState(coil: CoilID) {
    // TODO what if uninit?
    return connectionState.get(coil);
}

export function getCoils() {
    return connectionState.keys();
}

export function numCoils() {
    return connectionState.size;
}

export function initializeExtraConnections(options: AdvancedOptions, multicoil: boolean) {
    extraConnections = new ExtraConnections(options, multicoil);
}

/** A connected coil got a new name (ud_name): its data moves along, the mixer shows the new name */
export function coilRenamed(coil: CoilID, oldName: string, newName: string) {
    console.log(`Coil ${coil} renamed from "${oldName}" to "${newName}"`);
    renameCoilData(oldName, newName);
    const mixer = getMixer();
    mixer?.sendFullState();
    mixer?.updatePhysicalMixer();
}

export function findCoilByName(name: string): CoilID | undefined {
    for (const coil of getCoils()) {
        if (name === getOptionalUD3Connection(coil)?.getUDName()) {
            return coil;
        }
    }
    return undefined;
}

export function clearCoils() {
    clearFibernetLinks();
    connectionState.clear();
    ipcs.clearCoils();
    if (extraConnections) {
        extraConnections.close();
        extraConnections = undefined;
    }
    nextCoilID = 0;
    connectLocked = false;
    resetAllAlarms();
    clearMidiFile();
    clearSidFile();
    resetMediaPlayer();
    previewRouter.clear();
    // Simulated coils: their simulators end with them
    stopAllSimulators();
}

export function getMixer(): MixerState | undefined {
    return extraConnections?.getMixer();
}

export function isMulticoil(): boolean | undefined {
    return extraConnections?.isMulticoil();
}

export function forEachCoilAsync<T>(apply: (coil: CoilID) => Promise<T>) {
    return Promise.all(forEachCoil(apply));
}

export function forEachCoil<T>(apply: (coil: CoilID) => T) {
    return [...getCoils()].map(apply);
}

export function setConnectionState(coil: CoilID, newState: IConnectionState) {
    const lastStatus = connectionState.has(coil) ?
        connectionState.get(coil).getConnectionStatus() :
        ConnectionStatus.IDLE;
    connectionState.set(coil, newState);
    const newStatus = newState.getConnectionStatus();
    if (newStatus !== lastStatus) {
        console.log('Update on ', coil, ':', newStatus);
        ipcs.coilMisc(coil).setConnectionState(newStatus);
        getFlightRecorder(coil).addEvent(FlightEventType.connection_state_change, [newStatus]);
        previewRouter.connectionChanged(coil);
        if (newStatus !== ConnectionStatus.CONNECTED) {
            stopTelemetryStream(coil);
            coilDisconnected(coil);
        }
    }
}

export async function startConf(coil: CoilID) {
    const commands = getCoilCommands(coil);
    const sliderIPC = ipcs.sliders(coil);
    connectStep(coil, 'settings');
    await commands.sendCommand('\r');
    await sliderIPC.resetOntimeOnConnect();
    await commands.setBPS(sliderIPC.bps);
    await ipcs.qcw(coil).syncAllParameters();
    await commands.setBurstOntime(sliderIPC.burstOntime);
    await commands.setBurstOfftime(sliderIPC.burstOfftime);
    await getUD3Connection(coil).setSynthByFiletype(media_state.type, false);
    // A coil may be armed when Teslaterm connects (left armed, or arming itself at power-up). Teslaterm starts
    // disarmed, and VMS presets can only be uploaded to a disarmed coil
    connectStep(coil, 'disarm');
    await commands.busOff();
    setUD3State(coil, {...getUD3State(coil), busActive: false});
    await commands.resetKill();
    connectStep(coil, 'telemetry');
    await commands.startTelemetry();
    startTelemetryStream(coil);
    getMixer()?.sendVolumesTo(coil);
    // Does the coil hold the session's VMS presets?
    checkCoilVMS(coil);
    // The coil's max duty, to show the Music mode duty faders in %
    requestConfig(coil, (config) => {
        const maxDuty = config.find((option) => option.name === 'max_tr_duty');
        if (maxDuty) {
            sliderIPC.setMaxDutyPercent(Number.parseFloat(maxDuty.current));
        }
        // For simulating the coil while it is offline
        previewRouter.cacheConfig(coil, config);
        // Teslaterm's stereo placement of the coil, if its firmware has the settings
        sendStereoToUD3(coil, config);
    });
}

export async function disconnectFrom(coil: CoilID) {
    console.log(`Triggering disconnect from ${coil}`);
    setConnectionState(coil, await getConnectionState(coil).disconnectFromCoil());
}

export function getConnectedCoils(): CoilID[] {
    return [...connectionState.entries()]
        .filter(([id, state]) => state.getConnectionStatus() === ConnectionStatus.CONNECTED)
        .map(([id]) => id);
}

function allCoilsPermanentlyDisconnected() {
    for (const connection of connectionState.values()) {
        if (connection.getConnectionStatus() !== ConnectionStatus.IDLE) {
            return false;
        }
    }
    return true;
}

export function updateFast() {
    for (const [coil, coilState] of connectionState.entries()) {
        setConnectionState(coil, coilState.tickFast());
    }
    // Simulated coils play on the PC while offline: playback goes on for them
    if (allCoilsPermanentlyDisconnected() && media.media_state.state === PlayerActivity.playing &&
        getOfflineSimulatedCoils().length === 0) {
        ipcs.misc.openGenericToast(
            'Stopping playback', 'All coil connected permanently lost, stopping playback', ToastSeverity.error,
        );
        media.media_state.stopPlaying();
    }
}

export function updateSlow(): void {
    for (const coilState of connectionState.values()) {
        coilState.tickSlow();
    }
}

export function getUD3Connection(coil: CoilID): UD3Connection {
    const ret = getConnectionState(coil).getActiveConnection();
    if (!ret) {
        throw new Error("No connection is currently active");
    }
    return ret;
}

export function getOptionalUD3Connection(coil: CoilID): UD3Connection | undefined {
    return getConnectionState(coil).getActiveConnection();
}

export function hasUD3Connection(coil: CoilID): boolean {
    const connectionState = getConnectionState(coil);
    return connectionState && connectionState.getActiveConnection() !== undefined;
}

/**
 * Entry point of the connect screen. A single coil is connected "normally", more than one starts show (multicoil) mode
 * with central controls and the mixer. The list is remembered so the connect screen shows it again next time.
 */
// Coils are being opened or are open: another connect request (the button clicked again, Enter) is ignored until the
// coils are closed again (clearCoils). Two connections to one UD3 keep resetting each other
let connectLocked = false;

export async function connectToCoils(request: ConnectRequest) {
    if (connectLocked) {
        console.warn('Connect request ignored: coils are already being opened or are open');
        return;
    }
    connectLocked = true;
    try {
        await openCoils(request);
    } catch (e) {
        console.error('Opening the coils', e);
        const message = String(e?.message || e);
        if (nextCoilID === 0) {
            // Nothing was set up: the connect screen stays, it can be tried again
            connectLocked = false;
        }
        ipcs.connectionUI.connectFailed(message);
    }
}

async function openCoils(request: ConnectRequest) {
    resetMasterOntime();
    startupFileChanged(request.advanced?.vmsFile);
    if (request.targets.length === 0) {
        connectLocked = false;
        return;
    }
    setUIConfig({advancedOptions: request.advanced, connectionList: request.targets});
    const ud3Options = request.targets.map(toUD3Options);
    if (ud3Options.length === 1) {
        // The X-Touch works with a single coil too (transport, playlist, coil and track faders)
        await singleConnect({...ud3Options[0], advanced: request.advanced});
    } else {
        await multiConnect({advanced: request.advanced, ud3Options});
    }
}

async function singleConnect(args: SingleConnectionOptions) {
    initializeExtraConnections(args.advanced, false);
    await new Idle(args).connect(makeNewCoilID());
}

async function multiConnect(args: MultiConnectionOptions) {
    initializeExtraConnections(args.advanced, true);
    await Promise.all(args.ud3Options.map(
        async (coilArg, i) => {
            await sleep(100 * i);
            await new Idle(coilArg).connect(makeNewCoilID());
        },
    ));
}

let nextCoilID = 0;

function makeNewCoilID(): CoilID {
    const id: CoilID = nextCoilID++;
    ipcs.initCoilIPC(id);
    return id;
}

/**
 * The firmware updater opens coils without the main screen. Meanwhile the connect screen can't connect. False if coils
 * are open (or being opened) already
 */
export function beginUtilitySession(): boolean {
    if (connectLocked) {
        return false;
    }
    connectLocked = true;
    return true;
}

/** A coil ID for the firmware updater: telemetry and commands work as usual, the main window doesn't show it */
export function makeUtilityCoilID(): CoilID {
    const id: CoilID = nextCoilID++;
    ipcs.initCoilIPC(id, false);
    return id;
}

/** The firmware updater is done: its coils are gone, the connect screen can connect again */
export function endUtilitySession() {
    clearCoils();
}
