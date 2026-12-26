import {randomBytes} from "crypto";
import {CoilID, FEATURE_MINSID, FEATURE_NOTELEMETRY} from "../../../common/constants";
import {SignalMetadata, SignalStatePayload, SignalValue} from "../../../common/SignalTypes";
import {FlightEventType} from "../../../common/FlightRecorderTypes";
import {convertBufferToString, withTimeout} from "../../../common/helper";
import {SynthType} from "../../../common/MediaTypes";
import {config} from "../../init";
import {ipcs} from "../../ipc/IPCProvider";
import * as microtime from "../../microtime";
import {LatestValueLane} from "../../min/LatestValueLane";
import {get4ByteBigEndian, MINDataBuffer} from "../../min/MINConstants";
import {MINTransceiver} from "../../min/MINTransceiver";
import {ISidConnection} from "../../sid/ISidConnection";
import {FormatVersion, UD3FormattedConnection} from "../../sid/UD3FormattedConnection";
import {BootloadableConnection} from "../bootloader/bootloadable_connection";
import {getFlightRecorder} from "../flightrecorder/FlightRecorder";
import {connectStep} from "../ConnectSteps";
import {coilRenamed} from "../connection";
import {TerminalHandle} from "./UD3Connection";
import {
    CMD_HELLO_ACK,
    CMD_HELLO_REQUIRED,
    CMD_HELLO_SYN,
    CMD_HELLO_SYN_ACK,
    EVENT_GET_INFO,
    MIN_HANDSHAKE_VERSION,
    parseEventInfo,
    SIGNAL_CMD,
    SIGNAL_RSP,
    TELEMETRY_CMD,
    TELEMETRY_RSP,
    TELEMETRY_TYPE,
    SYNTH_CMD_FLUSH,
    UD3MinIDs,
} from "./UD3MINConstants";

function readInt32(data: number[], offset: number) {
    return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)) | 0;
}

function readTelemetryNumber(data: number[], offset: number, type: number): number | null {
    const buffer = Buffer.from(data);
    switch (type) {
        case TELEMETRY_TYPE.U8: return buffer.readUInt8(offset);
        case TELEMETRY_TYPE.U16: return buffer.readUInt16LE(offset);
        case TELEMETRY_TYPE.U32: return buffer.readUInt32LE(offset);
        case TELEMETRY_TYPE.I8: return buffer.readInt8(offset);
        case TELEMETRY_TYPE.I16: return buffer.readInt16LE(offset);
        case TELEMETRY_TYPE.I32: return buffer.readInt32LE(offset);
        case TELEMETRY_TYPE.FLOAT: return buffer.readFloatLE(offset);
        default: return null;
    }
}

const VMS_READBACK_COMMAND = 0x10;
const VMS_READBACK_TIMEOUT_MS = 30000;

export interface NewTelemetryMetadata {
    id: number;
    frameId: number;
    offset: number;
    type: number;
    size: number;
    divider: number;
    min: number;
    max: number;
    name: string;
    unit: string;
}

export interface NewTelemetryState {
    metadata: NewTelemetryMetadata[];
    values: Map<number, number>;
    revision: number;
}

// MIN handshake (new UD3 firmware): tries and time per try. Older firmware never answers, so this is also how long
// connecting to it takes longer.
const HANDSHAKE_ATTEMPTS = 2;
const HANDSHAKE_TIMEOUT_MS = 1000;
// SID commands (fader volumes) on the link at once, all channels together; the SID frames keep the rest of the window
const MAX_SID_COMMANDS_IN_FLIGHT = 2;
// SID frames still waiting for the link this close to their play time (or later) are dropped instead of sent: the UD3
// would play them late, in a rush, or drop them as old (after 1 s). It holds the last state meanwhile and goes on with
// the next frame (each frame has the full register state).
const SID_STALE_MARGIN_US = 0;
// Logged at most this often
const SID_STALE_LOG_INTERVAL_MS = 10_000;

export abstract class MinConnection extends BootloadableConnection {
    private min_wrapper: MINTransceiver | undefined;
    private readonly sidConnection: UD3FormattedConnection;
    private mediaFramesForBatching: Buffer[] = [];
    private mediaFramesForBatchingSID: Buffer[] = [];
    // Play time (microtime) of each SID frame waiting in mediaFramesForBatchingSID
    private readonly sidFramePlayTimes = new WeakMap<Buffer, number>();
    // SID frames dropped because they were due before the link had room for them; logged at most every 10 s
    private staleSIDFramesDropped = 0;
    private lastStaleSIDLog = 0;
    // SID commands (channel volumes, noise volume, Hypervoice): newest value per command and channel, see tick()
    private readonly sidCommands = new LatestValueLane<number>(MAX_SID_COMMANDS_IN_FLIGHT);
    private actualUDFeatures: Map<string, string>;
    private connectionsToSetTTerm: TerminalHandle[] = [];
    private udName: string = undefined;
    private uid: string | undefined = undefined;
    private sidMINChannel: number = UD3MinIDs.SID;
    // TODO not really right point for this...
    private qcwRamp: number[] = [];

    // The MIN transport sends nothing while this is set (see waitForDevice)
    protected transportHeld = false;
    private handshakeEstablished = false;
    private handshakeInProgress = false;
    private handshakePromise: Promise<void> | undefined;
    private handshakeNonce = 0;
    private handshakeResolve: (() => void) | undefined;
    private handshakeReject: ((error: Error) => void) | undefined;
    private handshakeTimer: NodeJS.Timeout | undefined;
    private vmsReadback?: {
        frames: Buffer[];
        resolve: (frames: Buffer[]) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
    };

    private signalMetadata = new Map<number, SignalMetadata>();
    private signalValues = new Map<number, number>();
    private signalListeners = new Set<(state: SignalStatePayload) => void>();
    private signalQueryPromise: Promise<SignalMetadata[]> | undefined;
    private signalQueryResolve: ((metadata: SignalMetadata[]) => void) | undefined;
    private signalQueryReject: ((error: Error) => void) | undefined;
    private signalQueryTimer: NodeJS.Timeout | undefined;

    private newTelemetryMetadata: NewTelemetryMetadata[] = [];
    private newTelemetryValues = new Map<number, number>();
    private newTelemetryListeners = new Set<(state: NewTelemetryState) => void>();
    private newTelemetryQueryPromise: Promise<NewTelemetryMetadata[]> | undefined;
    private newTelemetryQueryResolve: ((metadata: NewTelemetryMetadata[]) => void) | undefined;
    private newTelemetryQueryTimer: NodeJS.Timeout | undefined;
    private newTelemetryReceiving = false;
    private newTelemetryRevision = 0;

    protected constructor(coil: CoilID) {
        super(coil);
        this.sidConnection = new UD3FormattedConnection(
            () => this.flushSynth(),
            (data, direct, playTime) => this.sendSID(data, direct, playTime),
            coil,
        );
        this.actualUDFeatures = new Map(config.defaultUDFeatures.entries());
    }

    public async connect(): Promise<void> {
        this.registerListener(data => {
            getFlightRecorder(this.getCoil()).addEvent(FlightEventType.data_from_ud3, data);
            if (this.isBootloading()) {
                this.bootloaderCallback(data);
            } else {
                this.min_wrapper.onReceived(data);
            }
        });
        await this.init_min_wrapper();
        if (await this.waitForDevice()) {
            // Waited: the transport starts with fresh timers
            await this.init_min_wrapper();
        }
        connectStep(this.getCoil(), 'handshake');
        await this.tryHandshake();
        connectStep(this.getCoil(), 'terminal');
        for (const handle of this.terminalCallbacks.keys()) {
            await this.sendTerminal(handle);
        }
        connectStep(this.getCoil(), 'info');
        await this.repeatedlySendFrame(UD3MinIDs.EVENT, [EVENT_GET_INFO]);
    }

    /**
     * Called while connecting, before the first frame is sent to the UD3. A connection that knows the UD3 can't
     * answer yet waits here (with transportHeld set while it waits) and returns true once it can.
     */
    protected async waitForDevice(): Promise<boolean> {
        return false;
    }

    /**
     * A plain (non-transport) frame arrived. True: it was meant for this connection and not for the UD3's MIN
     * transport, which then doesn't see it at all.
     */
    protected handlePlainFrame(id: number, data: number[]): boolean {
        return false;
    }

    /**
     * The device was silent while connecting and answers now: what was sent into the silence is sent again (see
     * MINTransceiver.restartSession; the connect steps repeat their frames when they are rejected).
     */
    protected restartTransport() {
        this.min_wrapper?.restartSession();
    }

    /** Sends a plain (non-transport) frame at once; the MIN transport to the UD3 isn't touched. False if not open */
    protected sendPlainFrame(id: number, payload: number[] | Buffer): boolean {
        if (!this.min_wrapper || this.isBootloading()) {
            return false;
        }
        this.min_wrapper.sendPlainFrame(id, payload);
        return true;
    }

    public async requestInfo() {
        await this.repeatedlySendFrame(UD3MinIDs.EVENT, [EVENT_GET_INFO]);
    }

    public releaseResources() {
        if (this.vmsReadback) {
            clearTimeout(this.vmsReadback.timer);
            this.vmsReadback.reject(new Error('Connection released during VMS readback'));
            this.vmsReadback = undefined;
        }
        if (this.signalQueryTimer) {
            clearTimeout(this.signalQueryTimer);
            this.signalQueryTimer = undefined;
        }
        if (this.signalQueryReject) {
            this.signalQueryReject(new Error('Connection released during signal query'));
            this.signalQueryResolve = undefined;
            this.signalQueryReject = undefined;
            this.signalQueryPromise = undefined;
        }
        this.signalListeners.clear();
        if (this.newTelemetryQueryTimer) {
            clearTimeout(this.newTelemetryQueryTimer);
            this.newTelemetryQueryTimer = undefined;
        }
        this.newTelemetryQueryResolve = undefined;
        this.newTelemetryQueryPromise = undefined;
        this.newTelemetryListeners.clear();
        this.sidCommands.clear('Connection released');
        this.min_wrapper = undefined;
    }

    public async sendDisconnectData() {
        try {
            const toDisconnect = [];
            for (const id of this.terminalCallbacks.keys()) {
                toDisconnect.push(id);
            }
            for (const id of toDisconnect) {
                await this.closeTerminal(id).catch((e) => {
                    console.log("While disconnecting terminal id " + id + ":", e);
                });
            }
        } catch (e) {
            console.error("Failed to disconnect cleanly", e);
        }
        this.terminalCallbacks.clear();
    }

    public async sendVMSFrame(data: Buffer) {
        if (this.min_wrapper) {
            await this.min_wrapper.enqueueFrame(UD3MinIDs.VMS, data);
        }
    }

    /** Request the upload-compatible VMS block/map/flush stream from the coil. */
    public async readVMSFrames(): Promise<Buffer[]> {
        if (this.vmsReadback) {
            throw new Error('A VMS readback is already in progress');
        }
        if (!this.min_wrapper) {
            throw new Error('VMS readback requires an active MIN connection');
        }
        return new Promise<Buffer[]>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.vmsReadback = undefined;
                reject(new Error('Timed out waiting for VMS readback'));
            }, VMS_READBACK_TIMEOUT_MS);
            this.vmsReadback = {frames: [], reject, resolve, timer};
            this.min_wrapper.enqueueFrame(UD3MinIDs.VMS, Buffer.from([VMS_READBACK_COMMAND])).catch((error) => {
                clearTimeout(timer);
                this.vmsReadback = undefined;
                reject(error);
            });
        });
    }

    public onNewTelemetry(listener: (state: NewTelemetryState) => void) {
        this.newTelemetryListeners.add(listener);
        return () => this.newTelemetryListeners.delete(listener);
    }

    public getNewTelemetryState(): NewTelemetryState {
        return {
            metadata: this.newTelemetryMetadata.slice(),
            values: new Map(this.newTelemetryValues),
            revision: this.newTelemetryRevision,
        };
    }

    /** Query metadata and turn on the new telemetry stream. */
    public async startNewTelemetryStream(timeoutMs: number = 2500): Promise<void> {
        await this.queryNewTelemetry(timeoutMs);
        await this.setNewTelemetryStreaming(true);
    }

    public async setNewTelemetryStreaming(enabled: boolean): Promise<void> {
        if (!this.min_wrapper) return;
        await this.min_wrapper.enqueueFrame(UD3MinIDs.TELEMETRY, [TELEMETRY_CMD.STREAM, enabled ? 1 : 0]);
    }

    private queryNewTelemetry(timeoutMs: number): Promise<NewTelemetryMetadata[]> {
        if (this.newTelemetryQueryPromise) return this.newTelemetryQueryPromise;
        if (!this.min_wrapper) {
            return Promise.reject(new Error('Telemetry metadata requires an active MIN connection'));
        }
        this.newTelemetryMetadata = [];
        this.newTelemetryValues.clear();
        this.newTelemetryReceiving = false;
        this.newTelemetryQueryPromise = new Promise<NewTelemetryMetadata[]>((resolve, reject) => {
            this.newTelemetryQueryResolve = resolve;
            this.newTelemetryQueryTimer = setTimeout(() => {
                this.newTelemetryQueryResolve = undefined;
                this.newTelemetryQueryTimer = undefined;
                this.newTelemetryQueryPromise = undefined;
                reject(new Error('Timed out waiting for telemetry metadata'));
            }, timeoutMs);
            this.min_wrapper.enqueueFrame(UD3MinIDs.TELEMETRY, [TELEMETRY_CMD.METADATA]).catch((error) => {
                clearTimeout(this.newTelemetryQueryTimer);
                this.newTelemetryQueryTimer = undefined;
                this.newTelemetryQueryResolve = undefined;
                this.newTelemetryQueryPromise = undefined;
                reject(error);
            });
        });
        return this.newTelemetryQueryPromise;
    }

    private emitNewTelemetry() {
        const state = this.getNewTelemetryState();
        for (const listener of this.newTelemetryListeners) {
            listener(state);
        }
    }

    private handleNewTelemetry(payload: number[]) {
        if (!payload.length) return;
        const type = payload[0];
        if (type === TELEMETRY_RSP.METADATA) {
            if (payload.length < 18) return;
            if (!this.newTelemetryReceiving) {
                this.newTelemetryMetadata = [];
                this.newTelemetryValues.clear();
                this.newTelemetryReceiving = true;
            }
            const readString = (offset: number) => {
                let end = offset;
                while (end < payload.length && payload[end] !== 0) end++;
                return {
                    value: Buffer.from(payload.slice(offset, end)).toString('utf8'),
                    next: Math.min(end + 1, payload.length),
                };
            };
            const name = readString(18);
            const unit = readString(name.next);
            this.newTelemetryMetadata.push({
                divider: readInt32(payload, 6) || 1,
                frameId: payload[2],
                id: payload[1],
                max: readInt32(payload, 14),
                min: readInt32(payload, 10),
                name: name.value,
                offset: payload[3],
                size: payload[5],
                type: payload[4],
                unit: unit.value,
            });
            return;
        }
        if (type === TELEMETRY_RSP.METADATA_END) {
            this.newTelemetryReceiving = false;
            ++this.newTelemetryRevision;
            const metadata = this.newTelemetryMetadata.slice();
            const resolve = this.newTelemetryQueryResolve;
            this.newTelemetryQueryResolve = undefined;
            this.newTelemetryQueryPromise = undefined;
            if (this.newTelemetryQueryTimer) {
                clearTimeout(this.newTelemetryQueryTimer);
                this.newTelemetryQueryTimer = undefined;
            }
            this.emitNewTelemetry();
            if (resolve) resolve(metadata);
            return;
        }
        if (type === TELEMETRY_RSP.RANGE && payload.length >= 10) {
            const meta = this.newTelemetryMetadata.find((item) => item.id === payload[1]);
            if (meta) {
                meta.min = readInt32(payload, 2);
                meta.max = readInt32(payload, 6);
                ++this.newTelemetryRevision;
                this.emitNewTelemetry();
            }
            return;
        }
        if (type === TELEMETRY_RSP.VALUES && payload.length >= 2) {
            const frameId = payload[1];
            for (const meta of this.newTelemetryMetadata) {
                if (meta.frameId !== frameId || meta.type > TELEMETRY_TYPE.FLOAT ||
                    2 + meta.offset + meta.size > payload.length) continue;
                const value = readTelemetryNumber(payload, 2 + meta.offset, meta.type);
                if (value !== null) this.newTelemetryValues.set(meta.id, value);
            }
            this.emitNewTelemetry();
        }
    }

    /** Current metadata/value snapshot for an open signal-state view. */
    public getSignalSnapshot(): SignalStatePayload {
        return {
            coil: this.getCoil(),
            metadata: [...this.signalMetadata.values()].sort((a, b) => a.id - b.id),
            values: [...this.signalValues.entries()].map(([id, value]) => ({id, value})).sort((a, b) => a.id - b.id),
        };
    }

    public onSignalState(listener: (state: SignalStatePayload) => void) {
        this.signalListeners.add(listener);
        return () => this.signalListeners.delete(listener);
    }

    /** Ask the coil for the hardware signal metadata. */
    public async querySignals(timeoutMs: number = 5000): Promise<SignalMetadata[]> {
        if (this.signalQueryPromise) {
            return this.signalQueryPromise;
        }
        if (!this.min_wrapper) {
            throw new Error('Signal metadata requires an active MIN connection');
        }
        this.signalMetadata.clear();
        this.signalQueryPromise = new Promise<SignalMetadata[]>((resolve, reject) => {
            this.signalQueryResolve = resolve;
            this.signalQueryReject = reject;
            this.signalQueryTimer = setTimeout(() => {
                this.signalQueryResolve = undefined;
                this.signalQueryReject = undefined;
                this.signalQueryPromise = undefined;
                reject(new Error('Timed out waiting for signal metadata'));
            }, timeoutMs);
            this.min_wrapper.enqueueFrame(UD3MinIDs.SIGNALS, [SIGNAL_CMD.METADATA]).catch((error) => {
                clearTimeout(this.signalQueryTimer);
                this.signalQueryTimer = undefined;
                this.signalQueryResolve = undefined;
                this.signalQueryReject = undefined;
                this.signalQueryPromise = undefined;
                reject(error);
            });
        });
        return this.signalQueryPromise;
    }

    public async setSignalStreaming(enabled: boolean): Promise<void> {
        if (!this.min_wrapper) {
            return;
        }
        await this.min_wrapper.enqueueFrame(UD3MinIDs.SIGNALS, [SIGNAL_CMD.STREAM, enabled ? 1 : 0]);
    }

    private emitSignalState() {
        const state = this.getSignalSnapshot();
        for (const listener of this.signalListeners) {
            listener(state);
        }
    }

    private handleSignalResponse(data: number[]) {
        if (data.length === 0) {
            return;
        }
        const type = data[0];
        if (type === SIGNAL_RSP.METADATA) {
            if (data.length < 15) return;
            let offset = 15;
            let end = offset;
            while (end < data.length && data[end] !== 0) end++;
            const name = Buffer.from(data.slice(offset, end)).toString('utf8');
            offset = end + 1;
            end = offset;
            while (end < data.length && data[end] !== 0) end++;
            const unit = Buffer.from(data.slice(offset, end)).toString('utf8');
            const readI32 = (at: number) => (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) | 0;
            this.signalMetadata.set(data[1], {
                id: data[1], kind: data[2], min: readI32(3), max: readI32(7),
                divider: readI32(11) || 1, name, unit,
            });
            return;
        }
        if (type === SIGNAL_RSP.METADATA_END) {
            const metadata = [...this.signalMetadata.values()].sort((a, b) => a.id - b.id);
            const resolve = this.signalQueryResolve;
            this.signalQueryResolve = undefined;
            this.signalQueryReject = undefined;
            this.signalQueryPromise = undefined;
            if (this.signalQueryTimer) {
                clearTimeout(this.signalQueryTimer);
                this.signalQueryTimer = undefined;
            }
            if (resolve) resolve(metadata);
            this.emitSignalState();
            return;
        }
        if (type === SIGNAL_RSP.VALUES && data.length >= 2) {
            const count = data[1];
            let offset = 2;
            for (let i = 0; i < count && offset + 5 <= data.length; i++) {
                const id = data[offset++];
                const value = (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)) | 0;
                offset += 4;
                this.signalValues.set(id, value);
            }
            this.emitSignalState();
        }
    }

    private handleVMSFrame(data: number[]) {
        if (!this.vmsReadback) {
            return;
        }
        const frame = Buffer.from(data);
        this.vmsReadback.frames.push(frame);
        if (frame.length > 0 && frame[0] === 4) {
            const readback = this.vmsReadback;
            this.vmsReadback = undefined;
            clearTimeout(readback.timer);
            readback.resolve(readback.frames);
        }
    }

    public sendMidi(data: Buffer) {
        return this.sendMedia(data);
    }

    public getSidConnection(): ISidConnection {
        return this.sidConnection;
    }

    public async sendTelnet(data: Buffer, handle: TerminalHandle) {
        if (this.min_wrapper) {
            await this.min_wrapper.enqueueFrame(handle, data);
        }
    }

    public async closeTerminal(handle: TerminalHandle): Promise<void> {
        await withTimeout(this.send_min_socket(false, handle), 500, "Close MIN socket");
        await super.closeTerminal(handle);
    }

    public async startTerminal(handle: TerminalHandle, dataCallback: (data: Buffer) => void): Promise<void> {
        await super.startTerminal(handle, dataCallback);
        if (this.min_wrapper) {
            await this.sendTerminal(handle);
        }
    }

    public sendBootloaderData(data: MINDataBuffer): Promise<void> {
        return new Promise<void>((res, rej) => {
            getFlightRecorder(this.getCoil()).addEvent(FlightEventType.data_to_ud3, data);
            this.send(data, (err) => {
                if (err) {
                    rej(err);
                } else {
                    res();
                }
            });
        });
    }

    public enterBootloaderMode(dataCallback: (data: Buffer) => void): void {
        super.enterBootloaderMode(dataCallback);
        this.min_wrapper = undefined;
        this.terminalCallbacks.clear();
        ipcs.terminal(this.getCoil()).onConnectionClosed();
    }

    public resetWatchdog(): void {
        if (this.min_wrapper) {
            // A full window (slow link) just skips this watchdog reset; the next one follows shortly
            this.min_wrapper.enqueueFrame(UD3MinIDs.WATCHDOG, []).catch(() => {});
        }
    }

    public tick() {
        if (this.min_wrapper && !this.transportHeld) {
            const maxPerFrame = 200;

            this.sidConnection.tick();
            this.batchFrames(this.mediaFramesForBatching, maxPerFrame, false, UD3MinIDs.MEDIA);
            this.dropStaleSIDFrames();
            this.batchFrames(this.mediaFramesForBatchingSID, maxPerFrame, true, UD3MinIDs.SID);
            // After the SID frames: they keep playing while a fader moves, the volume follows when there is room
            const minWrapper = this.min_wrapper;
            this.sidCommands.drain(
                () => minWrapper.get_relative_fifo_size() < 1,
                (payload) => minWrapper.enqueueFrame(this.sidMINChannel, payload),
            );
            this.min_wrapper.tick();
        }
    }

    /** Sends the MIDI collected so far right away instead of with the next tick (Live mode: less latency) */
    public flushMedia() {
        if (this.min_wrapper) {
            this.batchFrames(this.mediaFramesForBatching, 200, false, UD3MinIDs.MEDIA);
            this.min_wrapper.tick();
        }
    }

    public async flushSynth(): Promise<void> {
        // SID frames still waiting for the link are from before the flush (pause, seek, stop): they must not follow it
        this.mediaFramesForBatchingSID = [];
        if (this.min_wrapper) {
            await this.min_wrapper.enqueueFrame(UD3MinIDs.SYNTH, [SYNTH_CMD_FLUSH]);
        }
    }

    public async setSynthImpl(type: SynthType): Promise<void> {
        if (this.min_wrapper) {
            await this.min_wrapper.enqueueFrame(UD3MinIDs.SYNTH, [type]);
        }
    }

    public getFeatureValue(feature: string): string {
        return this.actualUDFeatures.get(feature);
    }

    public getUDName(): string | undefined {
        return this.udName;
    }

    public getUID(): string | undefined {
        return this.uid;
    }

    protected abstract send(data: MINDataBuffer, onError: (err) => void): void;

    protected abstract registerListener(listener: (data: Buffer) => void): void;

    private async repeatedlySendFrame(id: number, payload: number[] | Buffer) {
        let tries = 0;
        while (this.min_wrapper && tries < 16) {
            try {
                await this.min_wrapper.enqueueFrame(id, payload);
                return;
            } catch (e) {
                console.error('During MIN connection setup', e);
            }
            ++tries;
        }
        throw new Error('Failed to send frame in 16 tries');
    }

    private async sendTerminal(handle: TerminalHandle) {
        await this.send_min_socket(true, handle);
        if (this.getFeatureValue(FEATURE_NOTELEMETRY) !== "1") {
            this.connectionsToSetTTerm.push(handle);
        }
        if (this.getFeatureValue(FEATURE_MINSID) === "1") {
            this.sidConnection.switch_format(FormatVersion.v2);
            this.sidMINChannel = UD3MinIDs.SID;
        } else {
            this.sidConnection.switch_format(FormatVersion.v1);
            this.sidMINChannel = UD3MinIDs.MEDIA;
        }
    }

    public getPendingSIDFrames(): number {
        // Waiting for a free spot in the MIN window; with a full window they wait anyway
        const windowFull = this.min_wrapper && this.min_wrapper.get_relative_fifo_size() >= 0.75;
        return this.mediaFramesForBatchingSID.length + (windowFull ? 1 : 0);
    }

    private async sendMedia(data: Buffer) {
        if (this.min_wrapper) {
            this.mediaFramesForBatching.push(data);
        }
    }

    private async sendSID(data: Buffer, direct: boolean, playTime?: number) {
        if (this.min_wrapper) {
            if (direct && data.length === 5 && data[0] === 0) {
                // A SID command (frame count 0, command, channel, value): the newest value per command and channel
                await this.sidCommands.put((data[1] << 8) | data[2], data);
            } else if (direct) {
                await this.min_wrapper.enqueueFrame(this.sidMINChannel, data);
            } else {
                this.mediaFramesForBatchingSID.push(data);
                if (playTime !== undefined) {
                    this.sidFramePlayTimes.set(data, playTime);
                }
            }
        }
    }

    /**
     * Drops the SID frames whose play time has come while they waited for room in the MIN window (a slow link, frames
     * being sent again). Sending them late would only push the next frames back further; the UD3 drops frames that
     * are more than 1 s late anyway (alarm "Old SID frame").
     */
    private dropStaleSIDFrames() {
        if (this.mediaFramesForBatchingSID.length === 0) {
            return;
        }
        const limit = microtime.now() + SID_STALE_MARGIN_US;
        const fresh = this.mediaFramesForBatchingSID.filter((frame) => {
            const playTime = this.sidFramePlayTimes.get(frame);
            return playTime === undefined || playTime >= limit;
        });
        const dropped = this.mediaFramesForBatchingSID.length - fresh.length;
        if (dropped === 0) {
            return;
        }
        this.mediaFramesForBatchingSID = fresh;
        this.staleSIDFramesDropped += dropped;
        if (Date.now() - this.lastStaleSIDLog > SID_STALE_LOG_INTERVAL_MS) {
            this.lastStaleSIDLog = Date.now();
            console.warn(`Coil ${this.getCoil()}: dropped SID frames that were due before the link had room for ` +
                `them (${this.staleSIDFramesDropped} so far)`);
        }
    }

    /** SID frames dropped so far because they were due before the link had room for them */
    public getStaleSIDFramesDropped(): number {
        return this.staleSIDFramesDropped;
    }

    private batchFrames(buf: Buffer[], maxPerFrame: number, insertFrameCnt: boolean, minID: number) {
        while (this.min_wrapper.get_relative_fifo_size() < 0.75 && buf.length > 0) {
            const frameParts: Buffer[] = [];
            let currentSize = 0;
            while (buf.length > 0 && buf[0].length + currentSize <= maxPerFrame) {
                currentSize += buf[0].length;
                frameParts.push(buf.shift());
            }
            if (insertFrameCnt) {
                frameParts.unshift(Buffer.from([frameParts.length]));
            }
            const frame = Buffer.concat(frameParts);
            this.min_wrapper.enqueueFrame(minID, frame).catch(err => {
                console.log("Failed to send media packet: " + err);
            });
        }
    }

    private async send_min_socket(connect: boolean, id: TerminalHandle) {
        if (this.min_wrapper) {
            const infoBuffer = Buffer.from(
                String.fromCharCode(id) +
                String.fromCharCode(connect ? 1 : 0) +
                "TT socket" +
                String.fromCharCode(0),
                'utf-8');
            await this.repeatedlySendFrame(UD3MinIDs.SOCKET, infoBuffer);
        }
    }

    /**
     * The handshake is optional: UD3s with older firmware don't know it and never answer, they work as before without
     * it. Newer firmware that wants one and didn't get it asks with CMD_HELLO_REQUIRED (handleMinCommand).
     */
    private async tryHandshake() {
        try {
            await this.performHandshake();
        } catch (error) {
            console.log(`Coil ${this.getCoil()}: no MIN handshake answer (older firmware), connecting without it`);
        }
    }

    private async performHandshake(): Promise<void> {
        if (this.handshakeEstablished) {
            return;
        }
        if (this.handshakePromise) {
            return this.handshakePromise;
        }
        this.handshakePromise = this.doHandshake().finally(() => {
            this.handshakePromise = undefined;
        });
        return this.handshakePromise;
    }

    private async doHandshake(): Promise<void> {
        this.handshakeInProgress = true;
        try {
            for (let attempt = 0; attempt < HANDSHAKE_ATTEMPTS; ++attempt) {
                const nonce = randomBytes(4).readUInt32BE(0) || 1;
                try {
                    await new Promise<void>((resolve, reject) => {
                        this.handshakeNonce = nonce;
                        this.handshakeResolve = resolve;
                        this.handshakeReject = reject;
                        this.handshakeTimer = setTimeout(
                            () => reject(new Error("MIN handshake timed out")),
                            HANDSHAKE_TIMEOUT_MS,
                        );
                        this.min_wrapper?.enqueueFrame(UD3MinIDs.COMMAND, [
                            CMD_HELLO_SYN,
                            MIN_HANDSHAKE_VERSION,
                            (nonce >>> 24) & 0xff,
                            (nonce >>> 16) & 0xff,
                            (nonce >>> 8) & 0xff,
                            nonce & 0xff,
                        ]).catch(reject);
                    });
                    this.handshakeEstablished = true;
                    return;
                } catch (error) {
                    this.clearHandshakeRequest();
                    if (attempt === HANDSHAKE_ATTEMPTS - 1) {
                        throw error;
                    }
                }
            }
        } finally {
            this.handshakeInProgress = false;
            this.clearHandshakeRequest();
        }
    }

    private clearHandshakeRequest() {
        if (this.handshakeTimer) {
            clearTimeout(this.handshakeTimer);
            this.handshakeTimer = undefined;
        }
        this.handshakeResolve = undefined;
        this.handshakeReject = undefined;
    }

    private async handleMinCommand(data: number[]) {
        if (data.length < 2) {
            return;
        }
        switch (data[0]) {
            case CMD_HELLO_SYN_ACK: {
                if (data.length < 10 || data[1] !== MIN_HANDSHAKE_VERSION || !this.handshakeResolve) {
                    return;
                }
                const peerNonce = get4ByteBigEndian(data, 2) >>> 0;
                const serverNonce = get4ByteBigEndian(data, 6) >>> 0;
                if (peerNonce !== this.handshakeNonce) {
                    return;
                }
                const resolve = this.handshakeResolve;
                const reject = this.handshakeReject;
                if (this.handshakeTimer) {
                    clearTimeout(this.handshakeTimer);
                    this.handshakeTimer = undefined;
                }
                this.handshakeResolve = undefined;
                this.handshakeReject = undefined;
                try {
                    await this.min_wrapper?.enqueueFrame(UD3MinIDs.COMMAND, [
                        CMD_HELLO_ACK,
                        MIN_HANDSHAKE_VERSION,
                        (peerNonce >>> 24) & 0xff,
                        (peerNonce >>> 16) & 0xff,
                        (peerNonce >>> 8) & 0xff,
                        peerNonce & 0xff,
                        (serverNonce >>> 24) & 0xff,
                        (serverNonce >>> 16) & 0xff,
                        (serverNonce >>> 8) & 0xff,
                        serverNonce & 0xff,
                    ]);
                    resolve();
                } catch (error) {
                    reject?.(error as Error);
                }
                return;
            }
            case CMD_HELLO_REQUIRED:
                // The device wants a (new) handshake: its last host socket closed, or it got frames before the
                // handshake was done (Teslaterm sends watchdog / time frames from the start, so one of these can
                // arrive just after a handshake). Only the handshake is repeated: the device keeps its MIN transport
                // state for this (a real reboot resets the transport by itself), and resetting only ours made the
                // sequence numbers disagree, so the device dropped every frame, its watchdog fired and the
                // connection broke down again and again.
                if (!this.handshakeInProgress) {
                    this.handshakeEstablished = false;
                    void this.performHandshake().catch((error) => {
                        console.warn("MIN handshake restart failed:", error);
                    });
                }
                return;
            default:
                return;
        }
    }

    private async init_min_wrapper(): Promise<void> {
        const sender = (data: number[]) => {
            if (this.isBootloading()) {
                return;
            }
            getFlightRecorder(this.getCoil()).addEvent(FlightEventType.data_to_ud3, data);
            this.send(data, (err) => {
                if (err) {
                    console.error("Error while sending data: ", err);
                }
            });
        };
        const handler = async (id: number, data: number[]) => {
            if (id === UD3MinIDs.COMMAND) {
                await this.handleMinCommand(data);
            } else if (id === UD3MinIDs.VMS) {
                this.handleVMSFrame(data);
            } else if (id === UD3MinIDs.SIGNALS) {
                this.handleSignalResponse(data);
            } else if (id === UD3MinIDs.TELEMETRY) {
                this.handleNewTelemetry(data);
            } else if (id === UD3MinIDs.MEDIA) {
                if (data[0] === 0x78) {
                    this.sidConnection.setBusy(true);
                } else if (data[0] === 0x6f) {
                    this.sidConnection.setBusy(false);
                } else {
                    console.error("Unexpected MEDIA MIN message");
                }
            } else if (id === UD3MinIDs.FEATURE) {
                const asString = convertBufferToString(data);
                const splitPoint = asString.indexOf("=");
                if (splitPoint >= 0) {
                    const value = asString.substring(splitPoint + 1);
                    const feature = asString.substring(0, splitPoint);
                    this.actualUDFeatures.set(feature, value);
                    if (feature === FEATURE_NOTELEMETRY && value === "1") {
                        for (const termID of this.connectionsToSetTTerm) {
                            if (this.terminalCallbacks.has(termID)) {
                                await this.sendTelnet(Buffer.from("\rtterm notelemetry\rcls\r"), termID);
                            }
                        }
                        this.connectionsToSetTTerm = [];
                    }
                }
            } else if (id === UD3MinIDs.EVENT && data[0] === EVENT_GET_INFO) {
                const info = parseEventInfo(data);
                const oldName = this.udName;
                this.udName = info.udName;
                if (oldName && oldName !== info.udName) {
                    // Renamed while connected (ud_name): Teslaterm's data for the coil goes with it
                    coilRenamed(this.getCoil(), oldName, info.udName);
                }
                // All zero or all ones: no real ID
                const words = info.uniqueId.map((w) => w >>> 0);
                const valid = words.some((w) => w !== 0) && words.some((w) => w !== 0xffffffff);
                this.uid = valid ? words.map((w) => w.toString(16).padStart(8, '0')).join('') : undefined;
                ipcs.coilMisc(this.getCoil()).sendUDName(this.getUDName());
            } else if (id === UD3MinIDs.QCW_RAMP) {
                await ipcs.qcw(this.getCoil()).receiveRampFromCoil(
                    ((data[0] & 0x7f) << 8) | data[1], (data[0] & 0x80) !== 0, data.slice(2),
                );
            } else if (this.terminalCallbacks.has(id)) {
                this.terminalCallbacks.get(id).callback(Buffer.from(data));
            } else {
                console.warn("Unexpected MIN message at " + id + ": " + data);
            }
        };
        this.min_wrapper = new MINTransceiver(
            () => this.toUD3Time(microtime.now()), sender, handler, (id, data) => this.handlePlainFrame(id, data),
        );
    }
}
