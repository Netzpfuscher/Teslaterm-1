import {CoilID, FEATURE_PROTOCOL_VERSION, FEATURE_TIMEBASE, FEATURE_TIMECOUNT} from "../../../common/constants";
import {MediaFileType, SynthType, synthTypeFor} from "../../../common/MediaTypes";
import {Endianness, to_ud3_time, withTimeout} from "../../../common/helper";
import {config} from "../../init";
import {ISidConnection} from "../../sid/ISidConnection";
import {getCoilCommands} from "../connection";

export function toCommandID(type: SynthType): number {
    switch (type) {
        case SynthType.NONE:
            return 0;
        case SynthType.MIDI:
            return 1;
        case SynthType.SID:
            return 2;
    }
    throw new Error("Unknown synth type: " + type);
}

export enum TerminalHandle {
    automatic,
    manual,
}

export interface TerminalData {
    readonly callback: (data: Buffer) => void;
}

export abstract class UD3Connection {
    // TODO simplify a bit?
    protected terminalCallbacks: Map<TerminalHandle, TerminalData> = new Map<TerminalHandle, TerminalData>();
    protected lastSynthType: SynthType = SynthType.NONE;
    private readonly coil: CoilID;

    constructor(coil: CoilID) {
        this.coil = coil;
    }

    public abstract sendTelnet(data: Buffer, handle: TerminalHandle): Promise<void>;

    public abstract sendMidi(data: Buffer): Promise<void>;

    public abstract sendVMSFrame(frames: Buffer): Promise<void>;

    /** Read the VMS preset flash from a MIN-capable connection. */
    public abstract readVMSFrames(): Promise<Buffer[]>;

    public abstract getSidConnection(): ISidConnection;

    public abstract connect(): Promise<void>;

    public async disconnect() {
        try {
            await withTimeout(this.sendDisconnectData(), 500, "Disconnect data");
        } catch (e) {
            console.log("While disconnecting: ", e);
        }
        try {
            this.releaseResources();
        } catch (e) {
            console.log("While releasing connection resources: ", e);
        }
    }

    public abstract sendDisconnectData(): Promise<void>;

    public abstract releaseResources(): void;

    public abstract resetWatchdog(): void;

    public abstract tick(): void;

    public abstract getUDName(): string | undefined;

    /** Asks the UD3 for its name and ID again (after ud_name was changed); connections without that do nothing */
    public async requestInfo(): Promise<void> {
        // Only MIN connections have the info event
    }

    public getCoil() {
        return this.coil;
    }

    public commands() {
        return getCoilCommands(this.getCoil());
    }

    public async startTerminal(id: TerminalHandle, dataCallback: (data: Buffer) => void) {
        this.terminalCallbacks.set(id, {callback: dataCallback});
    }

    public async closeTerminal(handle: TerminalHandle): Promise<void> {
        this.terminalCallbacks.delete(handle);
    }

    public getFeatureValue(feature: string): string {
        return config.defaultUDFeatures.get(feature);
    }

    /**
     * The UD3's unique ID (the PSoC's die ID, sent in its info event), as 16 hex digits. Undefined if the connection
     * doesn't report one (no MIN, or firmware that leaves it empty).
     */
    public getUID(): string | undefined {
        return undefined;
    }

    public getProtocolVersion() {
        return Number.parseFloat(this.getFeatureValue(FEATURE_PROTOCOL_VERSION));
    }

    /** SID frames handed over for sending that still wait for the link (backpressure for the SID player) */
    public getPendingSIDFrames(): number {
        return 0;
    }

    public toUD3Time(now: number) {
        const timebase = Number(this.getFeatureValue(FEATURE_TIMEBASE));
        const direction = this.getFeatureValue(FEATURE_TIMECOUNT);
        if (direction === "up" || direction === "down") {
            return to_ud3_time(now, timebase, direction, Endianness.BIG_ENDIAN);
        } else {
            return to_ud3_time(now, timebase, "down", Endianness.BIG_ENDIAN);
        }
    }

    public async setSynthByFiletype(type: MediaFileType, onlyIfMismatched: boolean) {
        await this.setSynth(synthTypeFor(type), onlyIfMismatched);
    }

    public async setSynth(type: SynthType, onlyIfMismatched: boolean): Promise<boolean> {
        if (!onlyIfMismatched || type !== this.lastSynthType) {
            await this.setSynthImpl(type);
            this.lastSynthType = type;
            return true;
        } else {
            return false;
        }
    }

    public clearLastSynth() {
        this.lastSynthType = undefined;
    }

    protected abstract setSynthImpl(type: SynthType): Promise<void>;
}
