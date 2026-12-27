import {app, BrowserWindow, dialog, shell} from "electron";
import * as fs from "fs";
import * as path from "path";
import {CoilID, UD3ConnectionType} from "../../../common/constants";
import {describeTarget, getConnectionTypeInfo, toUD3Options} from "../../../common/ConnectionConfig";
import {
    FirmwareCoilState,
    FirmwareFileInfo,
    FirmwareFileRelease,
    FirmwareKind,
    FirmwareLogLine,
    FirmwareSessionPhase,
    FirmwareTargetRequest,
    FirmwareUpdateRequest,
    FirmwareUpdateState,
} from "../../../common/FirmwareUpdateTypes";
import {sleep, withTimeout} from "../../../common/helper";
import {DroppedFile, IPC_CONSTANTS_TO_MAIN} from "../../../common/IPCConstantsToMain";
import {
    ConnectionStatus,
    DEFAULT_UD3_STATE,
    IPC_CONSTANTS_TO_RENDERER,
    UD3ConfigOption,
    UD3State,
} from "../../../common/IPCConstantsToRenderer";
import {UD3ConnectionOptions} from "../../../common/SingleConnectionOptions";
import {describeFirmware, describeHardware, firmwareTargetOf, versionFromFeatures} from "../../../common/UpdateTypes";
import {ipcs, MainIPC, processIPC} from "../../ipc/IPCProvider";
import {mainWindow} from "../../main_electron";
import {BootloadableConnection} from "../bootloader/bootloadable_connection";
import {Bootloader, parseCyacd} from "../bootloader/bootloader";
import {
    FIBERNET_DONE_NAME,
    FIBERNET_IMAGE_NAME,
    FibernetFTP,
    flashUD3,
    FlashResult,
    prepareCyacdForFibernet,
    prepareHexForFibernet,
    storeVerified,
    UD3_IMAGE_NAME,
} from "../bootloader/FibernetFTP";
import {
    beginUtilitySession,
    endUtilitySession,
    getCoilCommands,
    makeUtilityCoilID,
    setConnectionState,
} from "../connection";
import {getResponseTime, resetResponseTimeout} from "../state/Connected";
import {IConnectionState} from "../state/IConnectionState";
import {createUD3Connection, Idle, resolveUDPAddress} from "../state/Idle";
import * as telemetry from "../telemetry";
import {requestConfig} from "../telemetry/TelemetryFrame";
import {getUD3State, setUD3State} from "../telemetry/UD3State";
import {TerminalHandle, UD3Connection} from "../types/UD3Connection";

/*
 * Firmware update window (render/connect/FirmwareUpdate.tsx). All coils of an update are opened first, get the kill
 * bit and "bus off", and their bus has to be discharged (or the user confirms it is, if the voltage can't be read).
 * Only then are they flashed, one after the other. If one coil can't be secured, nothing is flashed.
 *
 * Serial (MIN or plain text): the UD3 is sent "bootloader" and the image is written with the Cypress bootloader
 * protocol. Network (Fibernet): the image is uploaded by FTP and Fibernet writes it to the UD3; a Fibernet firmware
 * (.hex) is uploaded by FTP as well and installed by resetting Fibernet. After each update the coil is opened again to
 * see that it runs.
 *
 * Before anything is flashed, each running UD3's settings are saved as a settings file (the format of the settings
 * export, so it can be imported again) in <user data>/settings-backups: a new firmware can reset them. A coil whose
 * settings can't be read is not flashed.
 *
 * The coils are registered like normal coils (telemetry and commands work as usual), but the main window doesn't show
 * them, and the connect screen can't connect while an update runs.
 */

// The bus counts as discharged below this
// Share of the progress bar for the FTP upload (the rest: Fibernet writing the image, without progress reports)
const FTP_UPLOAD_SHARE = 0.9;
const DISCHARGED_VOLTS = 10;
// No bus voltage reading after this long: the user has to confirm the bus is discharged
const TELEMETRY_WAIT_MS = 5_000;
// The UD3 reports kill bit and bus state every 400 ms. Without a report after this long it is very old firmware that
// doesn't send it: the voltage alone has to tell
const STATE_WAIT_MS = 2_500;
// The bus voltage doesn't drop below DISCHARGED_VOLTS within this: the user is asked
const DISCHARGE_TIMEOUT_MS = 90_000;
const CONNECT_TIMEOUT_MS = 15_000;
// No data from a coil for this long: its connection is lost
const LOST_AFTER_MS = 5_000;
// Kill bit and "bus off" are sent again this often while the coil doesn't report them
const RESEND_SECURE_MS = 3_000;
// Starting the new firmware: serial bootloader / Fibernet writing the UD3 / Fibernet restarting itself
const VERIFY_SERIAL_MS = 30_000;
const VERIFY_FTP_MS = 90_000;
// Fibernet writing the UD3 (answers when done; a full image took well under a minute so far)
const FLASH_TIMEOUT_MS = 600_000;
const VERIFY_FIBERNET_MS = 120_000;
const MAX_LOG_LINES = 600;
// Reading the settings for the backup (config_get)
const BACKUP_TIMEOUT_MS = 10_000;

/** Where the settings are saved before an update (created if missing) */
export function settingsBackupFolder() {
    const folder = path.join(app.getPath('userData'), 'settings-backups');
    fs.mkdirSync(folder, {recursive: true});
    return folder;
}

const FILE_FILTERS: {[kind in FirmwareKind]: Electron.FileFilter} = {
    fibernet: {extensions: ['hex'], name: 'Fibernet firmware (.hex)'},
    ud3: {extensions: ['cyacd'], name: 'UD3 firmware (.cyacd)'},
};

class Cancelled extends Error {
    constructor() {
        super('Cancelled');
    }
}

/** Connection state of a coil opened by the updater: keeps the link alive, nothing else */
class UpdaterState implements IConnectionState {
    public constructor(private readonly connection: UD3Connection, private readonly options: UD3ConnectionOptions) {
    }

    public getConnectionStatus(): ConnectionStatus {
        // Not CONNECTED: nothing else (media, mixer, preview) treats it as a coil to play on
        return ConnectionStatus.BOOTLOADING;
    }

    public async disconnectFromCoil(): Promise<Idle> {
        this.connection.releaseResources();
        return new Idle(this.options);
    }

    public getActiveConnection(): UD3Connection | undefined {
        return this.inBootloader() ? undefined : this.connection;
    }

    public tickFast(): IConnectionState {
        if (!this.inBootloader()) {
            this.connection.tick();
        }
        return this;
    }

    public tickSlow() {
        if (!this.inBootloader()) {
            this.connection.resetWatchdog();
        }
    }

    private inBootloader() {
        return this.connection instanceof BootloadableConnection && this.connection.isBootloading();
    }
}

interface CoilJob {
    index: number;
    // Network coils: the Fibernet address for FTP
    ftpHost?: string;
    request: FirmwareTargetRequest;
    options: UD3ConnectionOptions;
    coil: CoilID;
    installUD3: boolean;
    installFibernet: boolean;
    connection?: UD3Connection;
    // Set before connecting: the UD3 state is known once telemetry replaced it
    unknownState?: UD3State;
    confirmed: boolean;
    // A warning about this coil (waiting, but not safe) is in the log already
    guardWarned?: boolean;
    state: FirmwareCoilState;
}

interface LoadedFile {
    info: FirmwareFileInfo;
    bytes: number[];
    // The file as it is uploaded to Fibernet (checked, line ends normalised)
    ftpData: Uint8Array;
}

function errorText(e: unknown) {
    const text = e instanceof Error ? e.message : String(e);
    return text.replace(/^(Error:\s*)+/, '');
}

/** FTP errors in words: the usual one is a network UD3 without Fibernet (e.g. the simulator) */
function ftpError(e: unknown, address: string) {
    const text = errorText(e);
    if (/ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT/.test(text)) {
        return new Error(`No FTP server at ${address}: the firmware can only be uploaded through a Fibernet ` +
            `interface (${text})`);
    }
    return new Error('FTP upload failed: ' + text);
}

class FirmwareUpdater {
    private phase: FirmwareSessionPhase = 'setup';
    private jobs: CoilJob[] = [];
    private log: FirmwareLogLine[] = [];
    private files: {ud3?: LoadedFile, fibernet?: LoadedFile} = {};
    private fileErrors: {ud3?: string, fibernet?: string} = {};
    private cancelled = false;
    private sendTimer: NodeJS.Timeout | undefined;

    public sendState() {
        if (this.sendTimer) {
            clearTimeout(this.sendTimer);
            this.sendTimer = undefined;
        }
        const state: FirmwareUpdateState = {
            coils: this.jobs.map((job) => ({...job.state})),
            dischargedVolts: DISCHARGED_VOLTS,
            fileErrors: {...this.fileErrors},
            files: {fibernet: this.files.fibernet?.info, ud3: this.files.ud3?.info},
            log: this.log,
            phase: this.phase,
        };
        processIPC.send(IPC_CONSTANTS_TO_RENDERER.firmwareState, state);
    }

    public async chooseFile(kind: FirmwareKind) {
        if (this.isBusy()) {
            return;
        }
        const parent = BrowserWindow.getFocusedWindow() || mainWindow;
        const result = await dialog.showOpenDialog(parent, {
            filters: [FILE_FILTERS[kind], {extensions: ['*'], name: 'All files'}],
            properties: ['openFile'],
            title: kind === 'ud3' ? 'Choose the UD3 firmware' : 'Choose the Fibernet firmware',
        });
        const path = result.filePaths?.[0];
        if (!result.canceled && path) {
            const bytes = [...await fs.promises.readFile(path)];
            this.loadFile(kind, {bytes, name: path.replace(/^.*[\\/]/, ''), path});
        }
    }

    public loadFile(kind: FirmwareKind, file: DroppedFile, release?: FirmwareFileRelease) {
        if (this.isBusy()) {
            return;
        }
        try {
            let detail: string;
            let ftpData: Uint8Array;
            if (kind === 'ud3') {
                const parsed = parseCyacd(file.bytes);
                ftpData = prepareCyacdForFibernet(file.bytes).data;
                detail = `Chip-ID ${parsed.chipID} · ${parsed.rows.length} flash rows`;
            } else {
                const prepared = prepareHexForFibernet(file.bytes);
                ftpData = prepared.data;
                detail = `${prepared.records} records`;
            }
            const info: FirmwareFileInfo = {
                detail, kind, name: file.name, path: file.path || file.name, sizeBytes: file.bytes.length,
            };
            if (release && kind === 'ud3') {
                info.release = release;
            }
            this.files[kind] = {bytes: file.bytes, ftpData, info};
            delete this.fileErrors[kind];
        } catch (e) {
            delete this.files[kind];
            this.fileErrors[kind] = `${file.name}: ${errorText(e)}`;
        }
        this.sendState();
    }

    public clearFile(kind: FirmwareKind) {
        if (!this.isBusy()) {
            delete this.files[kind];
            delete this.fileErrors[kind];
            this.sendState();
        }
    }

    public confirmDischarged(index: number) {
        const job = this.jobs[index];
        if (job && job.state.phase === 'confirm') {
            job.confirmed = true;
            this.addLog('warn', 'You confirmed that the bus is discharged', job);
        }
    }

    public cancel() {
        if (this.phase === 'securing') {
            this.cancelled = true;
        }
    }

    public reset() {
        if (!this.isBusy()) {
            this.phase = 'setup';
            this.jobs = [];
            this.log = [];
            this.sendState();
        }
    }

    public async start(request: FirmwareUpdateRequest) {
        if (this.isBusy()) {
            return;
        }
        this.log = [];
        this.jobs = [];
        this.cancelled = false;
        const ud3 = request.ud3 ? this.files.ud3 : undefined;
        const fibernet = request.fibernet ? this.files.fibernet : undefined;
        if (!ud3 && !fibernet) {
            this.addLog('error', 'Choose a firmware file first');
            this.sendState();
            return;
        }
        if (!beginUtilitySession()) {
            this.addLog('error', 'Coils are connected in the main window. Disconnect them first.');
            this.sendState();
            return;
        }
        this.jobs = request.targets.map((target, index) => this.makeJob(target, index, !!ud3, !!fibernet));
        const toUpdate = this.jobs.filter((job) => job.state.phase !== 'skipped');
        this.phase = 'securing';
        const what = [ud3 && `UD3 firmware ${ud3.info.name}`, fibernet && `Fibernet firmware ${fibernet.info.name}`]
            .filter((s) => s).join(' and ');
        this.addLog('info', `Updating ${toUpdate.length === 1 ? '1 coil' : `${toUpdate.length} coils`} with ${what}`);
        this.addLog('info', 'Making every coil safe first: kill bit, bus off, bus discharged');
        this.sendState();
        let guard: NodeJS.Timeout | undefined;
        try {
            const secured = toUpdate.map((job) => this.secure(job).catch((e) => {
                // One coil can't be made safe: the others stop waiting, nothing is flashed
                this.cancelled = true;
                throw e;
            }));
            const results = await Promise.allSettled(secured);
            const failed = results.some((result) => result.status === 'rejected');
            if (failed) {
                for (const job of toUpdate) {
                    if (job.state.phase !== 'failed') {
                        this.setPhase(job, 'skipped', 'Not updated');
                    }
                }
                const cancelledByUser = results.every((r) => r.status === 'fulfilled' || r.reason instanceof Cancelled);
                this.addLog('error', cancelledByUser ?
                    'Cancelled. Nothing was flashed.' :
                    'Not every coil could be made ready (see above), so nothing was flashed.');
                this.addLog('info', 'The kill bit stays set until the coils are connected in the main window again.');
                this.phase = 'aborted';
                return;
            }
            this.phase = 'updating';
            this.addLog('ok', 'All coils are safe. Starting the update.');
            this.sendState();
            guard = setInterval(() => this.guardWaiting(toUpdate), 1000);
            for (const job of toUpdate) {
                try {
                    await this.update(job, ud3, fibernet);
                    this.setPhase(job, 'done', job.state.udName ? `Updated, running as "${job.state.udName}"` : 'Updated');
                    this.addLog('ok', 'Update done', job);
                } catch (e) {
                    job.state.error = errorText(e);
                    this.setPhase(job, 'failed', 'Update failed');
                    this.addLog('error', 'Update failed: ' + errorText(e), job);
                }
                await this.release(job);
            }
            const failedJobs = toUpdate.filter((job) => job.state.phase === 'failed').length;
            this.addLog(failedJobs ? 'error' : 'ok', failedJobs ?
                `Finished: ${failedJobs} of ${toUpdate.length} updates failed` :
                `Finished: ${toUpdate.length === 1 ? 'the coil is' : 'all coils are'} up to date`);
            this.phase = 'finished';
        } catch (e) {
            console.error('Firmware update', e);
            this.addLog('error', 'Unexpected error: ' + errorText(e));
            this.phase = 'aborted';
        } finally {
            clearInterval(guard);
            await Promise.all(this.jobs.map((job) => this.release(job)));
            endUtilitySession();
            this.sendState();
        }
    }

    public isActive() {
        return this.isBusy();
    }

    private isBusy() {
        return this.phase === 'securing' || this.phase === 'updating';
    }

    private makeJob(request: FirmwareTargetRequest, index: number, ud3: boolean, fibernet: boolean): CoilJob {
        const network = request.target.type === UD3ConnectionType.udp_min;
        const job: CoilJob = {
            coil: -1,
            confirmed: false,
            index,
            // Fibernet is restarted through the UD3's terminal: not while the UD3 is in its bootloader
            installFibernet: fibernet && network && !request.alreadyInBootloader,
            installUD3: ud3,
            options: toUD3Options(request.target),
            request,
            state: {
                connectionType: request.target.type,
                description: `${describeTarget(request.target)} · ${getConnectionTypeInfo(request.target.type).label}`,
                method: network ? 'fibernet' : 'serial',
                name: request.name,
                phase: 'waiting',
                step: 'Waiting',
            },
        };
        if (!job.installUD3 && !job.installFibernet) {
            job.state.phase = 'skipped';
            job.state.step = request.alreadyInBootloader ?
                'Nothing to install (a Fibernet firmware needs the UD3 running)' :
                'Nothing to install (a Fibernet firmware needs a network connection)';
        }
        return job;
    }

    // ---- Making the coils safe ----

    private async secure(job: CoilJob) {
        try {
            job.coil = makeUtilityCoilID();
            const network = job.state.method === 'fibernet';
            if (job.request.alreadyInBootloader && network) {
                await this.openFibernetRecovery(job);
            } else if (job.request.alreadyInBootloader) {
                await this.openBootloader(job);
            } else {
                await this.open(job, CONNECT_TIMEOUT_MS);
                this.addLog('info', 'Kill bit set, bus off', job);
                this.checkReportedVersion(job);
                await this.backupSettings(job);
                if (network) {
                    job.ftpHost = this.ftpAddress(job);
                    await this.checkFTP(job);
                }
            }
            if (job.request.alreadyInBootloader) {
                this.addLog('warn', 'No settings backup: the UD3 is in its bootloader, so it can\'t send them', job);
            }
            await this.waitDischarged(job);
        } catch (e) {
            if (e instanceof Cancelled) {
                this.setPhase(job, 'waiting', 'Cancelled');
            } else {
                job.state.error = errorText(e);
                this.setPhase(job, 'failed', 'Could not be made safe');
                this.addLog('error', errorText(e), job);
            }
            throw e;
        }
    }

    /**
     * What the running firmware reports about itself (newer firmware only): a file downloaded from a release for
     * another board is refused here, before anything is written, and replacing a custom build is noted in the log.
     * Firmware that reports nothing is only protected by the bootloader's chip-ID check.
     */
    private checkReportedVersion(job: CoilJob) {
        const file = job.installUD3 ? this.files.ud3?.info : undefined;
        const version = versionFromFeatures((feature) => job.connection?.getFeatureValue(feature));
        if (!file || (!version.fwVersion && !version.hwTarget)) {
            return;
        }
        this.addLog('info', `Runs: ${describeFirmware(version)}. ${describeHardware(version)}`, job);
        const board = firmwareTargetOf(version);
        if (file.release && board && board !== file.release.target) {
            throw new Error(`This UD3 reports a ${board} board, but the downloaded file is for ${file.release.target} ` +
                'boards. Nothing was written. Get the release file for the right board.');
        }
        if (version.fwVersion && version.fwBuild !== 'release') {
            this.addLog('warn', 'This UD3 runs a custom firmware build. The update replaces it; changes made in ' +
                'that build are gone afterwards unless you still have its file.', job);
        }
    }

    /** Opens the coil, sets the kill bit and switches the bus off, starts the telemetry */
    private async open(job: CoilJob, timeoutMs: number) {
        this.setPhase(job, 'connecting', 'Connecting…');
        const connection = await createUD3Connection(job.coil, job.options);
        job.connection = connection;
        setConnectionState(job.coil, new UpdaterState(connection, job.options));
        job.unknownState = {...DEFAULT_UD3_STATE};
        setUD3State(job.coil, job.unknownState);
        await connection.startTerminal(
            TerminalHandle.automatic,
            // Always "initializing": no alarm toasts for these coils
            (data) => telemetry.receive_main(job.coil, data, true, true),
        );
        await withTimeout(connection.connect(), timeoutMs, 'Connecting');
        // From here on, data from the UD3 counts as its answer
        resetResponseTimeout(job.coil);
        const since = Date.now();
        job.state.udName = connection.getUDName() || job.state.udName;
        this.setPhase(job, 'connecting', 'Setting the kill bit…');
        await this.sendSecure(job);
        await getCoilCommands(job.coil).startTelemetry();
        // Plain serial connects without the UD3 answering: wait for its first data
        while (getResponseTime(job.coil) <= since) {
            this.throwIfCancelled();
            if (Date.now() - since > timeoutMs) {
                throw new Error('The UD3 does not answer');
            }
            await sleep(100);
        }
        job.state.udName = connection.getUDName() || job.state.udName;
    }

    /** Saves the UD3's settings (as the settings export does) before anything is changed */
    private async backupSettings(job: CoilJob) {
        this.setPhase(job, 'connecting', 'Saving the settings…');
        let options: UD3ConfigOption[] = [];
        try {
            options = await withTimeout(
                new Promise<UD3ConfigOption[]>((resolve) => requestConfig(job.coil, resolve)), BACKUP_TIMEOUT_MS,
                'Reading the settings',
            );
        } catch (e) {
            throw new Error(`Could not read the UD3's settings for the backup (${errorText(e)}), so nothing was ` +
                'flashed. Try again; if it keeps failing, export the settings yourself first.');
        }
        if (options.length === 0) {
            throw new Error('The UD3 sent no settings for the backup, so nothing was flashed');
        }
        const settings: {[name: string]: string} = {};
        for (const option of options) {
            settings[option.name] = option.current;
        }
        const now = new Date();
        const two = (n: number) => n.toString().padStart(2, '0');
        const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_` +
            `${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}`;
        const name = (job.state.udName || job.request.name || 'UD3').replace(/[^\w.-]+/g, '_');
        const file = path.join(settingsBackupFolder(), `${name}_${stamp}.json`);
        await fs.promises.writeFile(file, JSON.stringify(settings, null, 2));
        this.addLog('ok', `Settings saved (${options.length} values): ${path.basename(file)}`, job);
    }

    private async sendSecure(job: CoilJob) {
        const commands = getCoilCommands(job.coil);
        await commands.sendCommand('\r');
        await commands.setKill();
        await commands.busOff();
    }

    /** Recovery: the UD3 is in its bootloader already (a failed update), only the raw serial port is opened */
    private async openBootloader(job: CoilJob) {
        this.setPhase(job, 'connecting', 'Opening the serial port…');
        const connection = await createUD3Connection(
            job.coil, {...job.options, connectionType: UD3ConnectionType.serial_plain} as UD3ConnectionOptions,
        );
        job.connection = connection;
        setConnectionState(job.coil, new UpdaterState(connection, job.options));
        await withTimeout(connection.connect(), CONNECT_TIMEOUT_MS, 'Opening the serial port');
        this.addLog('info', 'Serial port open. The UD3 is in its bootloader, so it can\'t report its bus.', job);
    }

    /** Recovery over the network: the UD3 doesn't answer, only Fibernet (FTP) is used */
    private async openFibernetRecovery(job: CoilJob) {
        this.setPhase(job, 'connecting', 'Looking for Fibernet…');
        if (job.options.connectionType !== UD3ConnectionType.udp_min) {
            throw new Error('Not a network connection');
        }
        job.ftpHost = (await resolveUDPAddress(job.options.options)).address;
        await this.checkFTP(job);
        this.addLog('info', 'The UD3 is in its bootloader, so it can\'t report its bus.', job);
    }

    /**
     * Before anything is changed: Fibernet's FTP server answers and can open a data connection to this PC (a firewall
     * would block it). Also reports leftovers of earlier updates.
     */
    private async checkFTP(job: CoilJob) {
        const host = job.ftpHost!;
        this.setPhase(job, 'connecting', `Checking the FTP connection to Fibernet (${host})…`);
        const ftp = await FibernetFTP.open(host).catch((e) => {
            throw ftpError(e, host);
        });
        try {
            const files = await ftp.list();
            this.addLog('info', `Fibernet FTP at ${host} works (${files.size} files on its SD card)`, job);
            if (files.has(FIBERNET_IMAGE_NAME)) {
                this.addLog('warn', `${FIBERNET_IMAGE_NAME} is on the SD card already: Fibernet would install it ` +
                    'at its next start', job);
            }
        } finally {
            ftp.close();
        }
    }

    private async waitDischarged(job: CoilJob) {
        const start = Date.now();
        let lastSecure = start;
        this.setPhase(job, 'discharging', 'Waiting for the bus to discharge…');
        for (;;) {
            this.throwIfCancelled();
            const now = Date.now();
            const inBootloader = job.request.alreadyInBootloader;
            if (!inBootloader && now - getResponseTime(job.coil) > LOST_AFTER_MS) {
                throw new Error('The connection was lost');
            }
            const ud3 = getUD3State(job.coil);
            const stateKnown = !inBootloader && ud3 !== job.unknownState;
            // A gauge without a value yet would read 0 V: it doesn't count
            const gauge = inBootloader ? undefined : ipcs.meters(job.coil)?.findValue('Voltage', 'Bus voltage');
            const meter = gauge?.received ? gauge : undefined;
            job.state.busVolts = meter?.value;
            if (stateKnown) {
                job.state.killSet = ud3.killBitSet;
                job.state.busActive = ud3.busActive;
            }
            // Old firmware without the state report: the commands were sent, the voltage has to tell
            const secured = stateKnown ? ud3.killBitSet && !ud3.busActive : inBootloader || now - start > STATE_WAIT_MS;
            if (stateKnown && !secured && now - lastSecure > RESEND_SECURE_MS) {
                lastSecure = now;
                await this.sendSecure(job);
            }
            if (secured && meter !== undefined && meter.value < DISCHARGED_VOLTS) {
                job.state.confirmReason = undefined;
                this.setPhase(job, 'ready', `Safe, bus at ${meter.value.toFixed(0)} V`);
                this.addLog('ok', `Bus discharged (${meter.value.toFixed(0)} V)`, job);
                return;
            }
            if (secured && job.confirmed) {
                job.state.confirmReason = undefined;
                this.setPhase(job, 'ready', 'Safe (confirmed by you)');
                return;
            }
            if (job.state.phase !== 'confirm') {
                if (meter === undefined && (inBootloader || now - start > TELEMETRY_WAIT_MS)) {
                    job.state.confirmReason = 'noTelemetry';
                    this.setPhase(job, 'confirm', 'Can\'t read the bus voltage: check that the bus is discharged');
                    this.addLog('warn', 'No bus voltage reading. Waiting for you to confirm the bus is discharged.', job);
                } else if (meter !== undefined && now - start > DISCHARGE_TIMEOUT_MS) {
                    job.state.confirmReason = 'stillCharged';
                    this.setPhase(job, 'confirm', `The bus is still at ${meter.value.toFixed(0)} V`);
                    this.addLog(
                        'warn', `The bus is still at ${meter.value.toFixed(0)} V after ` +
                        `${DISCHARGE_TIMEOUT_MS / 1000} s. Waiting for it, or for you to confirm.`, job,
                    );
                } else if (meter !== undefined) {
                    job.state.step = secured ?
                        `Waiting for the bus to discharge: ${meter.value.toFixed(0)} V` :
                        'Waiting for the coil to report kill bit and bus off…';
                }
            }
            this.scheduleSend();
            await sleep(200);
        }
    }

    private throwIfCancelled() {
        if (this.cancelled) {
            throw new Cancelled();
        }
    }

    // ---- Updating ----

    private async update(job: CoilJob, ud3?: LoadedFile, fibernet?: LoadedFile) {
        // One after the other, each announced by name: with both chosen it has to be clear which one is running
        const parts: Array<{ what: 'UD3 firmware' | 'Fibernet firmware', run: () => Promise<void> }> = [];
        if (job.state.method === 'serial') {
            if (ud3) {
                parts.push({run: () => this.flashSerial(job, ud3.bytes), what: 'UD3 firmware'});
            }
        } else {
            if (job.installUD3 && ud3) {
                parts.push({run: () => this.flashUD3OverFTP(job, ud3.ftpData), what: 'UD3 firmware'});
            }
            if (job.installFibernet && fibernet) {
                parts.push({run: () => this.flashFibernet(job, fibernet.ftpData), what: 'Fibernet firmware'});
            }
        }
        const done: string[] = [];
        for (let index = 0; index < parts.length; ++index) {
            const part = parts[index];
            const place = parts.length > 1 ? ` (update ${index + 1} of ${parts.length} for this coil)` : '';
            job.state.part = {index: index + 1, total: parts.length, what: part.what};
            this.addLog('info', `Updating the ${part.what}${place}`, job);
            // On a failure the part stays set: the window shows which update failed
            await part.run();
            done.push(part.what);
            job.state.updated = done.join(' and ');
            this.addLog('ok', `${part.what} updated${place}`, job);
        }
        job.state.part = undefined;
        this.scheduleSend();
    }

    /** Right before flashing: the coil still reports kill bit and bus off (it gets them again for up to 5 s) */
    private async checkStillSafe(job: CoilJob) {
        if (job.request.alreadyInBootloader) {
            return;
        }
        const start = Date.now();
        for (;;) {
            if (Date.now() - getResponseTime(job.coil) > LOST_AFTER_MS) {
                throw new Error('The connection was lost before the update');
            }
            const ud3 = getUD3State(job.coil);
            if (ud3 === job.unknownState || (ud3.killBitSet && !ud3.busActive)) {
                return;
            }
            if (Date.now() - start > 5000) {
                throw new Error('The coil no longer reports kill bit and bus off, so it was not flashed');
            }
            await this.sendSecure(job);
            await sleep(1000);
        }
    }

    /** While an update runs: coils waiting for their turn get kill bit and bus off again if they report otherwise */
    private guardWaiting(jobs: CoilJob[]) {
        for (const job of jobs) {
            if (job.state.phase !== 'ready' || !job.connection || job.request.alreadyInBootloader) {
                continue;
            }
            const gauge = ipcs.meters(job.coil)?.findValue('Voltage', 'Bus voltage');
            if (gauge?.received) {
                job.state.busVolts = gauge.value;
            }
            const ud3 = getUD3State(job.coil);
            if (ud3 === job.unknownState) {
                continue;
            }
            job.state.killSet = ud3.killBitSet;
            job.state.busActive = ud3.busActive;
            if (!ud3.killBitSet || ud3.busActive) {
                if (!job.guardWarned) {
                    job.guardWarned = true;
                    this.addLog('warn', 'Reports the kill bit reset or the bus on while waiting: sending kill bit and ' +
                        'bus off again', job);
                }
                this.sendSecure(job).catch(() => {});
            } else {
                job.guardWarned = false;
            }
        }
        this.scheduleSend();
    }

    private async flashSerial(job: CoilJob, image: number[]) {
        await this.checkStillSafe(job);
        const connection = job.connection;
        if (!(connection instanceof BootloadableConnection)) {
            throw new Error('This connection can\'t be used for the bootloader');
        }
        this.setPhase(job, 'flashing', 'Starting the bootloader…');
        job.state.progress = 0;
        if (!job.request.alreadyInBootloader) {
            // Not acknowledged: the UD3 restarts into its bootloader right away
            connection.sendTelnet(Buffer.from('\rbootloader\r'), TerminalHandle.automatic).catch(() => {});
            await sleep(3000);
        }
        const loader = new Bootloader();
        await loader.loadCyacd(image);
        connection.enterBootloaderMode((data) => loader.onDataReceived([...data]));
        loader.set_info_cb((text) => {
            const line = text.replace(/^\s*(INFO:\s*)?/, '').trim();
            if (line) {
                this.addLog('info', line, job);
            }
        });
        loader.set_progress_cb((percent) => {
            job.state.progress = percent / 100;
            this.setPhase(job, 'flashing', `Writing the firmware: ${percent} %`);
        });
        loader.set_write_cb((data) => connection.sendBootloaderData(data));
        this.setPhase(job, 'flashing', 'Connecting to the bootloader…');
        await loader.connectAndProgram(5);
        job.state.progress = 1;
        this.addLog('ok', 'Firmware written', job);
        await this.release(job);
        await this.verify(job, 2000, VERIFY_SERIAL_MS, 'Waiting for the UD3 to start the new firmware…');
    }

    private ftpAddress(job: CoilJob) {
        if (job.ftpHost) {
            return job.ftpHost;
        }
        const connection = job.connection;
        const address = connection instanceof BootloadableConnection ? connection.getFTPAddress() : undefined;
        if (!address) {
            throw new Error('No Fibernet address for this connection');
        }
        return address;
    }

    private async openFTP(job: CoilJob) {
        const host = this.ftpAddress(job);
        const ftp = await FibernetFTP.open(host).catch((e) => {
            throw ftpError(e, host);
        });
        // The upload fills the bar up to 90 %; Fibernet's own writing reports no progress, the bar stays there
        ftp.onUploadProgress = (fraction) => {
            job.state.progress = fraction === undefined ? undefined : fraction * FTP_UPLOAD_SHARE;
            this.scheduleSend();
        };
        return ftp;
    }

    private ftpLog(job: CoilJob) {
        return (level: 'info' | 'ok' | 'warn', text: string) => this.addLog(level, text, job);
    }

    /**
     * The image goes to Fibernet's SD card (checked), then Fibernet writes it to the UD3 (FLASH) and reports how that
     * went in its log. The UD3's own connection is closed before: it restarts into its bootloader.
     */
    private async flashUD3OverFTP(job: CoilJob, image: Uint8Array) {
        await this.checkStillSafe(job);
        const host = this.ftpAddress(job);
        job.state.progress = undefined;
        this.setPhase(job, 'flashing', `Uploading the firmware to Fibernet (${host})…`);
        const ftp = await this.openFTP(job);
        try {
            await storeVerified(ftp, UD3_IMAGE_NAME, image, this.ftpLog(job));
            await this.checkStillSafe(job);
            await this.release(job);
            for (let attempt = 1; ; ++attempt) {
                const result = await this.runFlash(job, host, ftp);
                if (result.log?.ok) {
                    this.addLog('ok', `Fibernet wrote the firmware: ${result.log.rowsWritten} rows, ` +
                        `"${result.log.result}"`, job);
                    break;
                }
                if (result.log && !result.log.complete) {
                    // Not known how it went: whether the UD3 starts tells. No second flash on a guess.
                    this.addLog('warn', `Could not read Fibernet's whole log (${result.log.result}, ` +
                        `${result.log.rowsWritten} rows written in the part read). Checking whether the UD3 runs.`, job);
                    break;
                }
                const problem = this.flashProblem(result);
                // The UD3 bootloader took part: the UD3 may be stuck in it now, so try once more right away
                const retry = attempt === 1 && !!result.log?.bootloaderAnswered;
                if (!retry && result.log && !result.log.bootloaderAnswered) {
                    // Nothing was written: is the UD3 still running its old firmware, or waiting in its bootloader?
                    const runs = await this.verify(job, 3000, 30_000, 'Checking whether the UD3 still runs…')
                        .then(() => true, () => false);
                    throw new Error(runs ?
                        `The UD3 bootloader did not answer Fibernet ("${result.log.result}"). Nothing was written, ` +
                        'the UD3 runs its old firmware.' : problem);
                }
                if (!retry) {
                    throw new Error(problem);
                }
                this.addLog('warn', `Fibernet reported "${result.log!.result}" after writing ` +
                    `${result.log!.rowsWritten} rows. The UD3 waits in its bootloader: trying once more.`, job);
            }
        } finally {
            ftp.close();
        }
        await this.verify(job, 3000, VERIFY_FTP_MS, 'Waiting for the UD3 to start the new firmware…');
    }

    private async runFlash(job: CoilJob, host: string, ftp: FibernetFTP) {
        const start = Date.now();
        const text = () => `Fibernet is writing the firmware to the UD3 (${Math.round((Date.now() - start) / 1000)} s)…`;
        this.setPhase(job, 'flashing', text());
        const ticker = setInterval(() => this.setPhase(job, 'flashing', text()), 1000);
        try {
            this.addLog('info', 'Fibernet is writing the firmware to the UD3', job);
            return await flashUD3(host, ftp, FLASH_TIMEOUT_MS, this.ftpLog(job), () => false);
        } finally {
            clearInterval(ticker);
        }
    }

    /** What went wrong (in words, with what to do), for a flash that didn't report success */
    private flashProblem(result: FlashResult): string {
        const log = result.log;
        const said = result.messages.length > 0 ? ` (Fibernet: "${result.messages.join(' / ')}")` : '';
        if (result.unfinished) {
            return `Fibernet did not report back within ${FLASH_TIMEOUT_MS / 60_000} minutes${said}. If the UD3 ` +
                'doesn\'t connect, restart the coil and update it again with "Already in the bootloader" switched on.';
        }
        if (!log) {
            return `Fibernet did not write the firmware${said}. The UD3 was not changed.`;
        }
        if (!log.bootloaderAnswered) {
            return `The UD3 bootloader did not answer Fibernet: "${log.result}". Nothing was written. If the UD3 ` +
                'doesn\'t connect any more, it waits in its bootloader: update it again with "Already in the bootloader" ' +
                'switched on.';
        }
        return `Fibernet reported "${log.result}" after writing ${log.rowsWritten} rows. The UD3 waits in its ` +
            'bootloader: update it again with "Already in the bootloader" switched on (Fibernet can still reach it).';
    }

    /**
     * The Fibernet firmware goes to its SD card as boot.hex (checked). Fibernet is then restarted: its bootloader
     * installs boot.hex, and the new firmware renames it to bootDone.hex.
     */
    private async flashFibernet(job: CoilJob, image: Uint8Array) {
        await this.checkStillSafe(job);
        if (!job.connection) {
            throw new Error('Fibernet is restarted through the UD3, which is not connected');
        }
        job.state.progress = undefined;
        this.setPhase(job, 'flashing', 'Uploading the Fibernet firmware…');
        const ftp = await this.openFTP(job);
        try {
            // An old bootDone.hex keeps the new firmware from renaming boot.hex: it would install it at every start
            if (await ftp.sizeOf(FIBERNET_DONE_NAME) !== undefined) {
                await ftp.remove(FIBERNET_DONE_NAME);
                if (await ftp.sizeOf(FIBERNET_DONE_NAME) !== undefined) {
                    throw new Error(`Could not delete ${FIBERNET_DONE_NAME} on the Fibernet SD card, so the firmware ` +
                        'was not uploaded');
                }
            }
            await storeVerified(ftp, FIBERNET_IMAGE_NAME, image, this.ftpLog(job));
        } finally {
            ftp.close();
        }
        await this.checkStillSafe(job);
        this.addLog('info', 'Restarting Fibernet: its bootloader installs the new firmware', job);
        const commands = getCoilCommands(job.coil);
        await commands.sendCommand('debug fn\r');
        // Restart Fibernet and leave its terminal (Ctrl+C) in one frame
        await commands.sendCommand('reset\r\u0003').catch((e) => console.warn('During Fibernet reset', e));
        await this.release(job);
        await this.verify(job, 8000, VERIFY_FIBERNET_MS, 'Fibernet is installing its new firmware…');
        await this.checkFibernetInstalled(job, image.length);
    }

    /** After the restart: boot.hex was installed and renamed to bootDone.hex */
    private async checkFibernetInstalled(job: CoilJob, size: number) {
        this.setPhase(job, 'verifying', 'Checking that Fibernet installed its new firmware…');
        const ftp = await this.openFTP(job);
        try {
            // The new firmware renames boot.hex once it has started its SD card: give it a moment
            const start = Date.now();
            while (await ftp.sizeOf(FIBERNET_IMAGE_NAME) !== undefined && Date.now() - start < 30_000) {
                await sleep(2000);
            }
            if (await ftp.sizeOf(FIBERNET_IMAGE_NAME) !== undefined) {
                // Rejected by the bootloader, or not renamed: don't leave it for a surprise install at a later start
                const removed = await ftp.remove(FIBERNET_IMAGE_NAME);
                throw new Error(`Fibernet still has ${FIBERNET_IMAGE_NAME} after restarting: its bootloader did not ` +
                    `install it (or Fibernet did not restart). ${removed ? 'The file was deleted.' :
                        `Could not delete it: Fibernet will try to install it at its next start.`}`);
            }
            if (await ftp.sizeOf(FIBERNET_DONE_NAME) !== size) {
                this.addLog('warn', `Fibernet restarted, but ${FIBERNET_DONE_NAME} is not the uploaded file`, job);
            } else {
                this.addLog('ok', 'Fibernet installed its new firmware', job);
            }
        } finally {
            ftp.close();
        }
    }

    /** Opens the coil again until it answers (the new firmware runs), and makes it safe again */
    private async verify(job: CoilJob, initialWaitMs: number, timeoutMs: number, waitText: string) {
        this.setPhase(job, 'verifying', waitText);
        job.state.progress = undefined;
        job.request = {...job.request, alreadyInBootloader: false};
        await sleep(initialWaitMs);
        const start = Date.now();
        let lastError = '';
        for (;;) {
            try {
                await this.open(job, 8000);
                this.setPhase(job, 'verifying', 'Running again');
                const name = job.state.udName;
                this.addLog('ok', name ? `The UD3 runs again, as "${name}"` : 'The UD3 runs again', job);
                return;
            } catch (e) {
                lastError = errorText(e);
                await this.release(job);
            }
            if (Date.now() - start > timeoutMs) {
                throw new Error(`The UD3 did not come back within ${timeoutMs / 1000} s (${lastError})`);
            }
            this.setPhase(job, 'verifying', waitText);
            await sleep(2000);
        }
    }

    private async release(job: CoilJob) {
        const connection = job.connection;
        job.connection = undefined;
        if (!connection) {
            return;
        }
        // No more ticks on the closed connection
        setConnectionState(job.coil, new Idle(job.options));
        try {
            if (!(connection instanceof BootloadableConnection && connection.isBootloading())) {
                await withTimeout(connection.disconnect(), 1500, 'Disconnect');
            } else {
                connection.releaseResources();
            }
        } catch (e) {
            console.warn('Firmware update: while closing a connection', e);
            try {
                connection.releaseResources();
            } catch {
                // Already closed
            }
        }
    }

    // ---- State and log ----

    private setPhase(job: CoilJob, phase: FirmwareCoilState['phase'], step: string) {
        job.state.phase = phase;
        job.state.step = step;
        this.scheduleSend();
    }

    private addLog(level: FirmwareLogLine['level'], text: string, job?: CoilJob) {
        this.log = [...this.log, {coil: job?.index, level, text, time: Date.now()}].slice(-MAX_LOG_LINES);
        this.scheduleSend();
    }

    /** At most ten updates a second (progress and voltages change often) */
    private scheduleSend() {
        if (!this.sendTimer) {
            this.sendTimer = setTimeout(() => this.sendState(), 100);
        }
    }
}

const updater = new FirmwareUpdater();

/** A UD3 firmware file downloaded from a release (main/updates/UpdateCheck.ts) becomes the chosen file */
export function useDownloadedFirmware(file: DroppedFile, release: FirmwareFileRelease) {
    updater.loadFile('ud3', file, release);
}

/** The same for a Fibernet firmware image (.hex) of a Fibernet release: it goes into the Fibernet firmware slot */
export function useDownloadedFibernetFirmware(file: DroppedFile) {
    updater.loadFile('fibernet', file);
}

/** True while the updater has coils open (securing, flashing): they aren't a session of the main window */
export function isFirmwareUpdateBusy() {
    return updater.isActive();
}

export function registerFirmwareIPC(ipc: MainIPC) {
    const channels = IPC_CONSTANTS_TO_MAIN.firmware;
    ipc.on(channels.requestState, () => updater.sendState());
    ipc.onAsync(channels.chooseFile, (kind) => updater.chooseFile(kind));
    ipc.on(channels.loadFile, ([kind, file]) => updater.loadFile(kind, file));
    ipc.on(channels.clearFile, (kind) => updater.clearFile(kind));
    ipc.onAsync(channels.start, (request) => updater.start(request));
    ipc.on(channels.cancel, () => updater.cancel());
    ipc.on(channels.confirmDischarged, (index) => updater.confirmDischarged(index));
    ipc.on(channels.reset, () => updater.reset());
    ipc.on(channels.openBackupFolder, () => {
        shell.openPath(settingsBackupFolder()).catch((e) => console.error('Opening the settings backups', e));
    });
}
