import * as dgram from "dgram";
import {SerialPort} from "serialport";
import {AvailableSerialPort, IUDPConnectionSuggestion} from "../../../common/IPCConstantsToRenderer";
import {FibernetInfo, fibernetInfoFromFields} from "../../../common/FibernetTypes";
import {convertArrayBufferToString, sleep} from "../../../common/helper";
import {ipcs} from "../../ipc/IPCProvider";
import {
    computeBroadcastAddress,
    createBroadcastSocket,
    isInSubnet,
    LocalInterface,
    localIPv4Interfaces,
} from "../udp_helper";

export function sendConnectionSuggestions() {
    Promise.all([sendSerialConnectionSuggestions(), sendUDPConnectionSuggestions()])
        .catch((err) => console.error("While sending connection suggestions: ", err));
}

async function sendUDPConnectionSuggestions() {
    ipcs.connectionUI.suggestUDP(await collectUDPConnectionSuggestions());
}

/**
 * What a Fibernet answers to "FINDReq": the name if it is a UD3, undefined otherwise. Fields this Teslaterm doesn't
 * know are skipped, so newer firmware may add some. "FiberTerm" and "UD3State" are optional (newer Fibernet
 * firmware, common/FibernetTypes.ts); without them fibernet says "no terminal, state unknown".
 */
export function parseFindReply(msg: Buffer): {
    isUD3: boolean, name?: string, fibernet: FibernetInfo, fields: Map<string, string>,
} | undefined {
    const asString = convertArrayBufferToString(msg);
    if (!asString.startsWith("FIND=1;")) {
        return undefined;
    }
    const fields = new Map<string, string>();
    let lastKey: string | undefined;
    for (const field of asString.split(";")) {
        const eq = field.indexOf("=");
        if (eq >= 0) {
            lastKey = field.substring(0, eq);
            fields.set(lastKey, field.substring(eq + 1));
        } else if (field.trim() !== "" && lastKey !== undefined) {
            // A value with a ";" in it ("BuildTime=Dec 27 2026;00:40:12", as the UD3 writes its build time): the
            // part after it belongs to the same value
            fields.set(lastKey, fields.get(lastKey) + ";" + field);
        }
    }
    return {
        fibernet: fibernetInfoFromFields(fields),
        fields,
        isUD3: fields.get("deviceType") === "UD3",
        name: fields.get("DeviceName"),
    };
}

const DISCOVERY_PORT = 50022;
export const DISCOVERY_REQUEST = "FINDReq=1;\0";

/**
 * Where a single Fibernet is asked (main/connection/FibernetLink.ts). Development only: TT_FIBERNET_FIND_PORT is the
 * port of a fake Fibernet on this computer; the UD3 search itself always uses the real port.
 */
export function isDiscoveryPortOverridden(): boolean {
    return discoveryPort() !== DISCOVERY_PORT;
}

export function discoveryPort(): number {
    const override = Number(process.env.TT_FIBERNET_FIND_PORT);
    return Number.isInteger(override) && override > 1024 && override < 65536 ? override : DISCOVERY_PORT;
}

/**
 * Asks every network card's network for UD3s (Fibernet). One socket per card, bound to its address, so the request
 * leaves through each card even if several have a default gateway (e.g. workshop network and show network), and
 * every answer is known to have come in on that card. Besides the network's own broadcast address the request also
 * goes to 255.255.255.255, so a UD3 with an address outside the card's network still answers (shown as such).
 */
export async function collectUDPConnectionSuggestions() {
    const suggestions: IUDPConnectionSuggestion[] = [];
    const sockets: dgram.Socket[] = [];
    const listen = (socket: dgram.Socket, netInterface: LocalInterface) => socket.on('message', (msg, rinfo) => {
        const reply = parseFindReply(msg);
        if (!reply?.isUD3) {
            return;
        }
        const found: IUDPConnectionSuggestion = {
            desc: reply.name,
            fiberTerm: reply.fibernet.fiberTerm || undefined,
            localAddress: netInterface.address,
            networkName: netInterface.name,
            otherSubnet: !isInSubnet(netInterface, rinfo.address),
            remoteIP: rinfo.address,
            ud3State: reply.fibernet.ud3State,
        };
        const index = suggestions.findIndex((old) => old.remoteIP === rinfo.address && old.desc === reply.name);
        if (index < 0) {
            suggestions.push(found);
        } else if (suggestions[index].otherSubnet && !found.otherSubnet) {
            // Seen on two cards (the 255.255.255.255 request): the card in its network is the right one
            suggestions[index] = found;
        }
    });
    for (const netInterface of localIPv4Interfaces()) {
        try {
            const socket = await createBroadcastSocket(netInterface.address);
            sockets.push(socket);
            listen(socket, netInterface);
            for (const target of [computeBroadcastAddress(netInterface), '255.255.255.255']) {
                socket.send(DISCOVERY_REQUEST, DISCOVERY_PORT, target, (err) => {
                    if (err) {
                        console.debug(`UD3 search via ${netInterface.name} to ${target}:`, err.message);
                    }
                });
            }
        } catch (err) {
            // The card went away or has no usable address right now
            console.debug(`UD3 search: can't use ${netInterface.name} (${netInterface.address}):`, err);
        }
    }

    await sleep(1000);
    for (const socket of sockets) {
        try {
            socket.close();
        } catch {
            // Already closed after an error
        }
    }
    return suggestions;
}

async function sendSerialConnectionSuggestions() {
    ipcs.connectionUI.suggestSerial(await collectSerialConnectionSuggestions());
}

export async function collectSerialConnectionSuggestions() {
    return (await SerialPort.list())
        .filter((port) => port.productId)
        .map<AvailableSerialPort>((port) => ({
            manufacturer: port.manufacturer,
            path: port.path,
            productID: port.productId,
            vendorID: port.vendorId,
        }));
}
