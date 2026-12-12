import * as dgram from 'dgram';
import {CoilID} from "../../../common/constants";
import {MINDataBuffer} from "../../min/MINConstants";
import {setConnectHint} from "../ConnectSteps";
import {createUDPSocket, describeLocalInterfaces, interfaceForAddress, localIPv4Interfaces} from "../udp_helper";
import {MinConnection} from "./MinConnection";
import {UD3Connection} from "./UD3Connection";

class UDPMinConnection extends MinConnection {
    public readonly remotePort: number;
    public readonly remoteAddress: string;
    // The card the UD3 answered the search on (connecting by name), if known
    private readonly foundOnAddress: string | undefined;
    private socket: dgram.Socket;

    constructor(coil: CoilID, remotePort: number, remoteAddress: string, foundOnAddress?: string) {
        super(coil);
        if (!(remotePort >= 0 && remotePort < 65536)) {
            throw new Error("Invalid port " + remotePort);
        }
        this.remotePort = remotePort;
        this.remoteAddress = remoteAddress;
        this.foundOnAddress = foundOnAddress;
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
            await super.connect();
        } catch (e) {
            if (this.socket) {
                this.socket.close();
                this.socket = undefined;
            }
            if (!local) {
                const text = e instanceof Error ? e.message : String(e);
                throw new Error(`${text}. ${noCardHint}`);
            }
            throw e;
        }
    }

    public releaseResources() {
        super.releaseResources();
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
    coil: CoilID, port: number, address: string, foundOnAddress?: string,
): UD3Connection {
    return new UDPMinConnection(coil, port, address, foundOnAddress);
}
