import * as dgram from 'dgram';
import {CoilID} from "../../../common/constants";
import {MINDataBuffer} from "../../min/MINConstants";
import {connectStep, setConnectHint} from "../ConnectSteps";
import {
    fibernetTerminalOutput,
    firstFibernetInfo,
    getFibernetInfo,
    startFibernetLink,
    stopFibernetLink,
} from "../FibernetLink";
import {createUDPSocket, describeLocalInterfaces, interfaceForAddress, localIPv4Interfaces} from "../udp_helper";
import {MinConnection} from "./MinConnection";
import {UD3Connection} from "./UD3Connection";
import {UD3MinIDs} from "./UD3MINConstants";

// How often a connection that waits for a UD3 in its bootloader looks whether that changed
const BOOTLOADER_CHECK_MS = 250;

class UDPMinConnection extends MinConnection {
    public readonly remotePort: number;
    public readonly remoteAddress: string;
    // The card the UD3 answered the search on (connecting by name), if known
    private readonly foundOnAddress: string | undefined;
    // A real network UD3 (not the simulator): its Fibernet is asked what it can do (FibernetLink.ts)
    private readonly fibernet: boolean;
    private socket: dgram.Socket;
    // Inside connect(): the connect steps are still waiting for the UD3
    private connecting = false;

    constructor(
        coil: CoilID, remotePort: number, remoteAddress: string, foundOnAddress?: string, fibernet: boolean = false,
    ) {
        super(coil);
        if (!(remotePort >= 0 && remotePort < 65536)) {
            throw new Error("Invalid port " + remotePort);
        }
        this.remotePort = remotePort;
        this.remoteAddress = remoteAddress;
        this.foundOnAddress = foundOnAddress;
        this.fibernet = fibernet;
    }

    public async connect(): Promise<void> {
        // With several network cards (e.g. workshop and show network) the coil is talked to through the card that is
        // in its network, decided again on every (re)connect. Outside all of them the operating system's routes decide
        const local = interfaceForAddress(this.remoteAddress)?.address ??
            localIPv4Interfaces().find((card) => card.address === this.foundOnAddress)?.address;
        const noCardHint = `No network card of this computer is in the network of ${this.remoteAddress} (cards: ` +
            `${describeLocalInterfaces()}). Check the cable and the card's IP address.`;
        setConnectHint(this.getCoil(), local ? undefined : noCardHint);
        try {
            this.socket = await createUDPSocket(this.remotePort, this.remoteAddress, local);
            if (this.fibernet) {
                startFibernetLink(
                    this.getCoil(), this.remoteAddress, local,
                    (keys) => this.sendPlainFrame(UD3MinIDs.DEBUG, keys),
                    (state, before) => {
                        // The UD3 was silent when connecting started and answers its Fibernet now: connecting goes
                        // on. Without this the step that waits for it would wait forever
                        if (this.connecting && !this.transportHeld && state === 'ok' && before && before !== 'ok') {
                            console.log(`Coil ${this.getCoil()}: Fibernet says the UD3 answers now, connecting again`);
                            this.restartTransport();
                        }
                    },
                );
            }
            this.connecting = true;
            await super.connect();
            this.connecting = false;
        } catch (e) {
            this.connecting = false;
            if (this.socket) {
                this.socket.close();
                this.socket = undefined;
            }
            stopFibernetLink(this.getCoil());
            if (!local) {
                const text = e instanceof Error ? e.message : String(e);
                throw new Error(`${text}. ${noCardHint}`);
            }
            throw e;
        }
    }

    public releaseResources() {
        this.connecting = false;
        super.releaseResources();
        if (this.fibernet) {
            stopFibernetLink(this.getCoil());
        }
        if (this.socket) {
            try {
                this.socket.close();
            } catch (e) {
                console.warn('Failed to disconnect socket:', e);
            }
            this.socket = undefined;
        }
    }

    public getFTPAddress(): string | undefined {
        return this.remoteAddress;
    }

    /**
     * Fibernet says the UD3 runs only its bootloader: nothing is sent to the UD3 (the bootloader would get MIN frames
     * it can't read) until Fibernet says something else. Fibernet's terminal works meanwhile.
     * "noid" (the UD3 never answered Fibernet) does not wait: UD3 firmware that can't answer Fibernet's question
     * still connects, so connecting is tried as always.
     */
    protected async waitForDevice(): Promise<boolean> {
        if (!this.fibernet) {
            return false;
        }
        const coil = this.getCoil();
        const first = await firstFibernetInfo(coil);
        if (first?.ud3State === 'noid' || first?.ud3State === 'lost') {
            // Said if a connect step gets stuck
            setConnectHint(coil, `The Fibernet at ${this.remoteAddress} answers, but says the UD3 behind it ` +
                (first.ud3State === 'noid' ? 'has not answered it since it was switched on' : 'stopped answering') +
                ' (Fibernet\'s own terminal is in the coil\'s Fibernet tab).');
        }
        if (first?.ud3State !== 'bootloader') {
            return false;
        }
        this.transportHeld = true;
        connectStep(coil, 'ud3wait');
        const socket = this.socket;
        await new Promise<void>((resolve) => {
            const timer = setInterval(() => {
                if (this.socket !== socket) {
                    // Closed meanwhile (Abort): this connection attempt is over, it never goes on
                    clearInterval(timer);
                } else if (getFibernetInfo(coil)?.ud3State !== 'bootloader') {
                    clearInterval(timer);
                    resolve();
                }
            }, BOOTLOADER_CHECK_MS);
        });
        this.transportHeld = false;
        return true;
    }

    protected handlePlainFrame(id: number, data: number[]): boolean {
        if (id === UD3MinIDs.DEBUG && this.fibernet) {
            fibernetTerminalOutput(this.getCoil(), data);
            return true;
        }
        return false;
    }

    protected send(data: MINDataBuffer, onError: (err) => void): void {
        try {
            this.socket.send(Buffer.of(...data), e => {
                if (e) {
                    onError(e);
                }
            });
        } catch (e) {
            onError(e);
        }
    }

    protected registerListener(listener: (data: Buffer) => void): void {
        this.socket.addListener("message", listener);
    }
}

export function createMinUDPConnection(
    coil: CoilID, port: number, address: string, foundOnAddress?: string, fibernet: boolean = false,
): UD3Connection {
    return new UDPMinConnection(coil, port, address, foundOnAddress, fibernet);
}
