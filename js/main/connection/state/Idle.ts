import {CoilID, CONNECTION_TYPE_DESCS, UD3ConnectionType} from "../../../common/constants";
import {ensureSimulator} from "../simulator/Simulator";
import {ConnectionStatus} from "../../../common/IPCConstantsToRenderer";
import {
    SerialConnectionOptions,
    UD3ConnectionOptions,
    UDPConnectionOptions,
} from "../../../common/SingleConnectionOptions";
import {ipcs} from "../../ipc/IPCProvider";
import {setConnectionState} from "../connection";
import {clearFibernetLink} from "../FibernetLink";
import {resetAlarms} from "../telemetry/Alarms";
import {createPlainSerialConnection} from "../types/PlainSerialConnection";
import {createMinSerialConnection} from "../types/SerialMinConnection";
import {collectSerialConnectionSuggestions, collectUDPConnectionSuggestions} from "../types/Suggestions";
import {TerminalHandle, UD3Connection} from "../types/UD3Connection";
import {createMinUDPConnection} from "../types/UDPMinConnection";
import {Connecting} from "./Connecting";
import {IConnectionState} from "./IConnectionState";

export class Idle implements IConnectionState {
    private readonly options: UD3ConnectionOptions;

    constructor(args: UD3ConnectionOptions) {
        this.options = args;
    }

    public async connect(id: CoilID) {
        setConnectionState(id, this);
        const connection = await this.createConnection(id);
        if (connection) {
            setConnectionState(id, new Connecting(connection, this, this));
        }
    }

    public getActiveConnection(): UD3Connection | undefined {
        return undefined;
    }

    public getConnectionStatus(): ConnectionStatus {
        return ConnectionStatus.IDLE;
    }

    public async disconnectFromCoil(): Promise<Idle> {
        return this;
    }

    public tickFast(): IConnectionState {
        return this;
    }

    public tickSlow() {
    }

    private async createConnection(coil: CoilID): Promise<UD3Connection | undefined> {
        resetAlarms(coil);
        try {
            return await createUD3Connection(coil, this.options);
        } catch (e) {
            ipcs.connectionUI.sendConnectionError(coil, e instanceof Error ? e.message : String(e));
            return undefined;
        }
    }
}

/** The connection object for these options (not connected yet). Throws if the device can't be found */
export async function createUD3Connection(coil: CoilID, options: UD3ConnectionOptions): Promise<UD3Connection> {
    const type = options.connectionType;
    // Whatever an earlier connection of this coil number learned about its Fibernet is over
    clearFibernetLink(coil);
    switch (type) {
        case UD3ConnectionType.serial_plain:
            return connectSerial(coil, options.options, createPlainSerialConnection);
        case UD3ConnectionType.serial_min:
            return connectSerial(coil, options.options, createMinSerialConnection);
        case UD3ConnectionType.udp_min:
            return connectUDP(coil, options.options);
        case UD3ConnectionType.sim_min:
        case UD3ConnectionType.sim_fibernet: {
            const {address, port} = await ensureSimulator(coil, type, options.options);
            return createMinUDPConnection(coil, port, address);
        }
        default:
            throw new Error(
                `Connection type "${CONNECTION_TYPE_DESCS.get(type)}" (${type}) is currently not supported`,
            );
    }
}

function addressFromString(input: string): string {
    const suffixStart = input.lastIndexOf(" (");
    if (suffixStart >= 0 && input[input.length - 1] === ")") {
        return input.substring(suffixStart + 2, input.length - 1);
    } else {
        return input;
    }
}

async function connectSerial(
    coil: CoilID,
    options: SerialConnectionOptions,
    create: (coil: CoilID, port: string, baudrate: number) => UD3Connection,
): Promise<UD3Connection> {
    if (options.autoconnect && options.autoVendorID && options.autoProductID) {
        for (const port of await collectSerialConnectionSuggestions()) {
            if (port.vendorID === options.autoVendorID && port.productID === options.autoProductID) {
                return create(coil, port.path, options.baudrate);
            }
        }
        throw new Error("Did not find device with specified product/vendor ID");
    } else {
        return create(coil, options.serialPort, options.baudrate);
    }
}

/** The address of a network UD3 (by name: found by the UD3 search, with the card it answered on). Throws if not found */
export async function resolveUDPAddress(options: UDPConnectionOptions): Promise<{address: string, foundOn?: string}> {
    if (options.useDesc) {
        for (const port of await collectUDPConnectionSuggestions()) {
            if (port.desc === options.remoteDesc) {
                return {address: port.remoteIP, foundOn: port.localAddress};
            }
        }
        throw new Error("Did not find UD3 with specified name");
    } else {
        return {address: addressFromString(options.remoteIP)};
    }
}

async function connectUDP(coil: CoilID, options: UDPConnectionOptions) {
    const {address, foundOn} = await resolveUDPAddress(options);
    return createMinUDPConnection(coil, options.udpMinPort, address, foundOn, true);
}
