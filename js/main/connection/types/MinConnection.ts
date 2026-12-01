import {randomBytes} from "crypto";
import {CoilID, FEATURE_MINSID, FEATURE_NOTELEMETRY} from "../../../common/constants";
import {FlightEventType} from "../../../common/FlightRecorderTypes";
import {convertBufferToString, withTimeout} from "../../../common/helper";
import {SynthType} from "../../../common/MediaTypes";
import {config} from "../../init";
import {ipcs} from "../../ipc/IPCProvider";
import * as microtime from "../../microtime";
import {get4ByteBigEndian, MINDataBuffer} from "../../min/MINConstants";
import {MINTransceiver} from "../../min/MINTransceiver";
import {ISidConnection} from "../../sid/ISidConnection";
import {FormatVersion, UD3FormattedConnection} from "../../sid/UD3FormattedConnection";
import {BootloadableConnection} from "../bootloader/bootloadable_connection";
import {getFlightRecorder} from "../flightrecorder/FlightRecorder";
import {TerminalHandle} from "./UD3Connection";
import {
    CMD_HELLO_ACK,
    CMD_HELLO_REQUIRED,
    CMD_HELLO_SYN,
    CMD_HELLO_SYN_ACK,
    EVENT_GET_INFO,
    MIN_HANDSHAKE_VERSION,
    parseEventInfo,
    SYNTH_CMD_FLUSH,
    UD3MinIDs,
} from "./UD3MINConstants";

export abstract class MinConnection extends BootloadableConnection {
    private min_wrapper: MINTransceiver | undefined;
    private readonly sidConnection: UD3FormattedConnection;
    private mediaFramesForBatching: Buffer[] = [];
    private mediaFramesForBatchingSID: Buffer[] = [];
    private actualUDFeatures: Map<string, string>;
    private connectionsToSetTTerm: TerminalHandle[] = [];
    private udName: string = undefined;
    private sidMINChannel: number = UD3MinIDs.SID;
    // TODO not really right point for this...
    private qcwRamp: number[] = [];

    private handshakeEstablished = false;
    private handshakeInProgress = false;
    private handshakePromise: Promise<void> | undefined;
    private handshakeNonce = 0;
    private handshakeResolve: (() => void) | undefined;
    private handshakeReject: ((error: Error) => void) | undefined;
    private handshakeTimer: NodeJS.Timeout | undefined;

    protected constructor(coil: CoilID) {
        super(coil);
        this.sidConnection = new UD3FormattedConnection(
            () => this.flushSynth(),
            (data, direct) => this.sendSID(data, direct),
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
        await this.performHandshake();
        for (const handle of this.terminalCallbacks.keys()) {
            await this.sendTerminal(handle);
        }
        await this.repeatedlySendFrame(UD3MinIDs.EVENT, [EVENT_GET_INFO]);
    }

    public releaseResources() {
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
            const now = Math.floor(microtime.now() / 1000) >>> 0;
            this.min_wrapper.enqueueFrame(UD3MinIDs.WATCHDOG, [
                (now >>> 24) & 0xff,
                (now >>> 16) & 0xff,
                (now >>> 8) & 0xff,
                now & 0xff,
            ]);
        }
    }

    public tick() {
        if (this.min_wrapper) {
            const maxPerFrame = 200;

            this.sidConnection.tick();
            this.batchFrames(this.mediaFramesForBatching, maxPerFrame, false, UD3MinIDs.MEDIA);
            this.batchFrames(this.mediaFramesForBatchingSID, maxPerFrame, true, UD3MinIDs.SID);
            this.min_wrapper.tick();
        }
    }

    public async flushSynth(): Promise<void> {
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

    private async sendMedia(data: Buffer) {
        if (this.min_wrapper) {
            this.mediaFramesForBatching.push(data);
        }
    }

    private async sendSID(data: Buffer, direct: boolean) {
        if (this.min_wrapper) {
            if (direct) {
                await this.min_wrapper.enqueueFrame(this.sidMINChannel, data);
            } else {
                this.mediaFramesForBatchingSID.push(data);
            }
        }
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
            for (let attempt = 0; attempt < 3; ++attempt) {
                const nonce = randomBytes(4).readUInt32BE(0) || 1;
                try {
                    await new Promise<void>((resolve, reject) => {
                        this.handshakeNonce = nonce;
                        this.handshakeResolve = resolve;
                        this.handshakeReject = reject;
                        this.handshakeTimer = setTimeout(
                            () => reject(new Error("MIN handshake timed out")),
                            1500,
                        );
                        const clientTime = Math.floor(microtime.now() / 1000) >>> 0;
                        this.min_wrapper?.enqueueFrame(UD3MinIDs.COMMAND, [
                            CMD_HELLO_SYN,
                            MIN_HANDSHAKE_VERSION,
                            (nonce >>> 24) & 0xff,
                            (nonce >>> 16) & 0xff,
                            (nonce >>> 8) & 0xff,
                            nonce & 0xff,
                            (clientTime >>> 24) & 0xff,
                            (clientTime >>> 16) & 0xff,
                            (clientTime >>> 8) & 0xff,
                            clientTime & 0xff,
                        ]).catch(reject);
                    });
                    this.handshakeEstablished = true;
                    return;
                } catch (error) {
                    this.clearHandshakeRequest();
                    if (attempt === 2) {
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
                // The device rebooted or reset its session; start a new handshake.
                if (!this.handshakeInProgress) {
                    this.handshakeEstablished = false;
                    this.min_wrapper?.resetSession();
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
                this.udName = parseEventInfo(data).udName;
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
        this.min_wrapper = new MINTransceiver(() => this.toUD3Time(microtime.now()), sender, handler);
    }
}
