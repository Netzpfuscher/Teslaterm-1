import * as dgram from "dgram";
import os from "os";

function createSocket(onError: (err) => any): dgram.Socket {
    let socket = dgram.createSocket("udp4");
    socket.on('end', () => {
    });
    socket.on('error', onError);
    return socket;
}

function ipv4ToBytes(ipv4Address: string) {
    return ipv4Address.split('.').map((s) => Number.parseInt(s, 10));
}

function bytesToIPv4(parts: number[]) {
    return parts.map((i) => i.toString()).join('.');
}

export function computeBroadcastAddress(netInterface: {address: string, netmask: string}) {
    const netmaskParts = ipv4ToBytes(netInterface.netmask);
    const addressParts = ipv4ToBytes(netInterface.address);
    // Broadcast matches address where netmask is 1, and is 1 where netmask is 0
    const broadcastParts = netmaskParts.map((mask, i) => ((mask & addressParts[i]) | ~mask) & 0xff);
    return bytesToIPv4(broadcastParts);
}

/** localAddress: bound to this card's address (any port), otherwise to all cards */
export async function createBroadcastSocket(localAddress?: string): Promise<dgram.Socket> {
    return new Promise<dgram.Socket>((res, rej) => {
        const socket = dgram.createSocket("udp4");
        let bound = false;
        socket.on('error', (err) => {
            if (!bound) {
                rej(err);
            } else {
                console.debug('Broadcast socket:', err.message);
            }
        });
        socket.bind(0, localAddress, () => {
            bound = true;
            socket.setBroadcast(true);
            res(socket);
        });
    });
}

/** A network card of this computer with an IPv4 address (loopback left out) */
export interface LocalInterface {
    // e.g. "Ethernet 2" (Windows) or "en0"
    name: string;
    address: string;
    netmask: string;
}

export function localIPv4Interfaces(): LocalInterface[] {
    const result: LocalInterface[] = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
        for (const info of list || []) {
            if (info.family === 'IPv4' && !info.internal) {
                result.push({address: info.address, name, netmask: info.netmask});
            }
        }
    }
    return result;
}

function isIPv4(address: string) {
    const parts = address.split('.');
    return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function ipv4ToNumber(address: string) {
    return ipv4ToBytes(address).reduce((value, byte) => ((value << 8) | byte) >>> 0, 0);
}

/** Is the address in the network (subnet) of this card? */
export function isInSubnet(netInterface: LocalInterface, address: string) {
    if (!isIPv4(address)) {
        return false;
    }
    const mask = ipv4ToNumber(netInterface.netmask);
    return ((ipv4ToNumber(netInterface.address) & mask) >>> 0) === ((ipv4ToNumber(address) & mask) >>> 0);
}

/**
 * The network card whose network the address is in. With several cards (e.g. a workshop network and the show network)
 * the coil is then always talked to through the right one, even if both cards have a default gateway
 */
export function interfaceForAddress(address: string): LocalInterface | undefined {
    return localIPv4Interfaces().find((netInterface) => isInSubnet(netInterface, address));
}

/** For error messages: the network cards and their addresses */
export function describeLocalInterfaces() {
    const cards = localIPv4Interfaces().map((netInterface) => `${netInterface.name} ${netInterface.address}`);
    return cards.length > 0 ? cards.join(', ') : 'none with an IPv4 address';
}

/** localAddress: send from this card (its address); undefined lets the operating system choose by its routes */
export async function createUDPSocket(
    remotePort: number, remoteAddress: string, localAddress?: string,
): Promise<dgram.Socket> {
    return new Promise<dgram.Socket>((res, rej) => {
        const socket = createSocket(rej);
        const connect = () => socket.connect(remotePort, remoteAddress, () => res(socket));
        if (localAddress) {
            socket.bind(0, localAddress, connect);
        } else {
            connect();
        }
    });
}
