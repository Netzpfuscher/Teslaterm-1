import * as dgram from "dgram";

/*
 * A small AppleMIDI (RTP-MIDI, RFC 6295 + Apple's session protocol) initiator for one remote device, written for the
 * Behringer X-Touch. The rtpmidi package used before packed everything queued into one large packet, and the X-Touch
 * dropped data from big packets; here outgoing MIDI is split into small packets that are sent a little apart.
 *
 * Session: invitation ("IN") on the control port, then on the data port (control + 1); both answered with "OK".
 * Clock sync ("CK", three steps) runs on the data port; "BY" ends the session. MIDI travels as RTP packets on the
 * data port, without recovery journal.
 */

const APPLE_MIDI_SIGNATURE = 0xffff;
const PROTOCOL_VERSION = 2;
const RTP_VERSION_BYTE = 0x80;
const RTP_MIDI_PAYLOAD_TYPE = 0x61;

const CMD_INVITATION = 0x494e; // IN
const CMD_ACCEPTED = 0x4f4b; // OK
const CMD_REJECTED = 0x4e4f; // NO
const CMD_END = 0x4259; // BY
const CMD_SYNC = 0x434b; // CK
const CMD_FEEDBACK = 0x5253; // RS

// MIDI bytes per RTP packet (sysex messages longer than this get a packet of their own)
const MAX_PACKET_MIDI_BYTES = 48;
// Pause between packets
const PACKET_SPACING_MS = 1;
// Sysex (LCD text, colours) gets a packet of its own and a longer pause after it: the X-Touch drops LCD writes that
// come in too fast
const SYSEX_SPACING_MS = 4;
const INVITE_RETRY_MS = 1000;
const SYNC_INTERVAL_MS = 5000;
// No packet from the device for this long: the session is considered lost and started again
const TIMEOUT_MS = 12000;

export type MidiMessage = number[];

export interface AppleMidiOptions {
    address: string;
    // The device's control port; its data port is the next one
    port: number;
    // Our control port (data port = +1); 0 picks free ports
    localPort?: number;
    name: string;
    onMessage: (message: MidiMessage) => any;
    onConnected: () => any;
    onDisconnected: () => any;
    log?: (text: string) => any;
}

type SessionState = 'idle' | 'inviteControl' | 'inviteData' | 'connected' | 'closed';

function randomU32() {
    return (Math.random() * 0x100000000) >>> 0;
}

export class AppleMidiSession {
    private readonly options: AppleMidiOptions;
    private control: dgram.Socket;
    private data: dgram.Socket;
    private state: SessionState = 'idle';
    private readonly ssrc = randomU32();
    private token = randomU32();
    private remoteSSRC = 0;
    private sequence = randomU32() & 0xffff;
    private readonly startTime = process.hrtime.bigint();
    private lastReceived = 0;
    private lastReceivedSeq: number | undefined;
    private timer: NodeJS.Timeout;
    private lastInvite = 0;
    private lastSync = 0;
    private lastFeedback = 0;
    private readonly queue: MidiMessage[] = [];
    private sending = false;
    // Incoming sysex split across packets
    private sysexPart: number[] | undefined;

    constructor(options: AppleMidiOptions) {
        this.options = options;
    }

    public async start() {
        await this.openSockets();
        this.timer = setInterval(() => this.tick(), 200);
        this.tick();
    }

    public isConnected() {
        return this.state === 'connected';
    }

    /** Queue MIDI messages (complete messages, sysex with F0 ... F7); sent in small packets */
    public send(...messages: MidiMessage[]) {
        if (this.state !== 'connected') {
            return;
        }
        this.queue.push(...messages);
        if (!this.sending) {
            this.sending = true;
            setImmediate(() => this.sendQueued());
        }
    }

    public close() {
        if (this.state === 'closed') {
            return;
        }
        if (this.state === 'connected') {
            this.sendControl(this.control, CMD_END);
        }
        this.state = 'closed';
        clearInterval(this.timer);
        this.queue.length = 0;
        // Give the goodbye packet time to leave
        setTimeout(() => {
            this.control.close();
            this.data.close();
        }, 50);
    }

    private async openSockets() {
        const bind = (socket: dgram.Socket, port: number) => new Promise<void>((res, rej) => {
            socket.once('error', rej);
            socket.bind(port, () => {
                socket.off('error', rej);
                res();
            });
        });
        const wanted = this.options.localPort ?? 0;
        for (let attempt = 0; attempt < 20; ++attempt) {
            const control = dgram.createSocket('udp4');
            const data = dgram.createSocket('udp4');
            try {
                const base = wanted ? wanted + 2 * attempt : 0;
                await bind(control, base);
                await bind(data, control.address().port + 1);
                this.control = control;
                this.data = data;
                break;
            } catch (e) {
                control.close();
                data.close();
            }
        }
        if (!this.control) {
            throw new Error('No free UDP port pair for RTP-MIDI');
        }
        this.control.on('message', (msg) => this.onPacket(msg, false));
        this.data.on('message', (msg) => this.onPacket(msg, true));
        const logError = (e: Error) => this.log('Socket error: ' + e.message);
        this.control.on('error', logError);
        this.data.on('error', logError);
    }

    private tick() {
        const now = Date.now();
        switch (this.state) {
            case 'idle':
                this.token = randomU32();
                this.state = 'inviteControl';
                this.lastInvite = 0;
                this.tick();
                return;
            case 'inviteControl':
            case 'inviteData':
                if (now - this.lastInvite >= INVITE_RETRY_MS) {
                    this.lastInvite = now;
                    if (this.state === 'inviteControl') {
                        this.sendControl(this.control, CMD_INVITATION);
                    } else {
                        this.sendControl(this.data, CMD_INVITATION);
                    }
                }
                return;
            case 'connected':
                if (now - this.lastReceived > TIMEOUT_MS) {
                    this.log('No answer from the device, reconnecting');
                    this.lostConnection();
                    return;
                }
                if (now - this.lastSync >= SYNC_INTERVAL_MS) {
                    this.lastSync = now;
                    this.sendSync(0, this.timestamp(), 0n, 0n);
                }
                if (this.lastReceivedSeq !== undefined && now - this.lastFeedback >= 1000) {
                    this.lastFeedback = now;
                    this.sendFeedback(this.lastReceivedSeq);
                }
                return;
        }
    }

    private lostConnection() {
        const wasConnected = this.state === 'connected';
        this.state = 'idle';
        this.queue.length = 0;
        this.lastReceivedSeq = undefined;
        this.sysexPart = undefined;
        if (wasConnected) {
            this.options.onDisconnected();
        }
    }

    private log(text: string) {
        this.options.log?.(text);
    }

    // Time in the AppleMIDI unit of 100 µs
    private timestamp() {
        return (process.hrtime.bigint() - this.startTime) / 100_000n;
    }

    private sendControl(socket: dgram.Socket, command: number) {
        const name = Buffer.from(this.options.name + '\0', 'utf8');
        const header = Buffer.alloc(16);
        header.writeUInt16BE(APPLE_MIDI_SIGNATURE, 0);
        header.writeUInt16BE(command, 2);
        header.writeUInt32BE(PROTOCOL_VERSION, 4);
        header.writeUInt32BE(this.token, 8);
        header.writeUInt32BE(this.ssrc, 12);
        const packet = command === CMD_END ? header : Buffer.concat([header, name]);
        const port = socket === this.control ? this.options.port : this.options.port + 1;
        socket.send(packet, port, this.options.address);
    }

    private sendSync(count: number, t1: bigint, t2: bigint, t3: bigint) {
        const packet = Buffer.alloc(36);
        packet.writeUInt16BE(APPLE_MIDI_SIGNATURE, 0);
        packet.writeUInt16BE(CMD_SYNC, 2);
        packet.writeUInt32BE(this.ssrc, 4);
        packet.writeUInt8(count, 8);
        packet.writeBigUInt64BE(t1, 12);
        packet.writeBigUInt64BE(t2, 20);
        packet.writeBigUInt64BE(t3, 28);
        this.data.send(packet, this.options.port + 1, this.options.address);
    }

    private sendFeedback(sequence: number) {
        const packet = Buffer.alloc(12);
        packet.writeUInt16BE(APPLE_MIDI_SIGNATURE, 0);
        packet.writeUInt16BE(CMD_FEEDBACK, 2);
        packet.writeUInt32BE(this.ssrc, 4);
        packet.writeUInt16BE(sequence & 0xffff, 8);
        this.control.send(packet, this.options.port, this.options.address);
    }

    private onPacket(msg: Buffer, onData: boolean) {
        if (this.state === 'closed' || msg.length < 4) {
            return;
        }
        if (msg.readUInt16BE(0) === APPLE_MIDI_SIGNATURE) {
            this.onControlPacket(msg, onData);
        } else if (onData && (msg[0] & 0xc0) === RTP_VERSION_BYTE && (msg[1] & 0x7f) === RTP_MIDI_PAYLOAD_TYPE) {
            if (this.state === 'connected') {
                this.lastReceived = Date.now();
                this.onRTPPacket(msg);
            }
        }
    }

    private onControlPacket(msg: Buffer, onData: boolean) {
        const command = msg.readUInt16BE(2);
        switch (command) {
            case CMD_ACCEPTED: {
                if (msg.length < 16 || msg.readUInt32BE(8) !== this.token) {
                    return;
                }
                if (this.state === 'inviteControl' && !onData) {
                    this.remoteSSRC = msg.readUInt32BE(12);
                    this.state = 'inviteData';
                    this.lastInvite = 0;
                    this.tick();
                } else if (this.state === 'inviteData' && onData) {
                    this.state = 'connected';
                    this.lastReceived = Date.now();
                    this.lastSync = Date.now();
                    this.sendSync(0, this.timestamp(), 0n, 0n);
                    const name = msg.length > 16 ? msg.toString('utf8', 16).replace(/\0.*$/s, '') : '?';
                    this.log(`Connected to ${name}`);
                    this.options.onConnected();
                }
                return;
            }
            case CMD_REJECTED:
                if (this.state === 'inviteControl' || this.state === 'inviteData') {
                    this.log('The device rejected the invitation');
                    this.state = 'idle';
                    this.lastInvite = Date.now();
                }
                return;
            case CMD_END:
                if (this.state === 'connected') {
                    this.log('The device ended the session');
                }
                this.lostConnection();
                return;
            case CMD_SYNC: {
                if (msg.length < 36 || this.state !== 'connected') {
                    return;
                }
                this.lastReceived = Date.now();
                const count = msg.readUInt8(8);
                const t1 = msg.readBigUInt64BE(12);
                const t2 = msg.readBigUInt64BE(20);
                if (count === 0) {
                    this.sendSync(1, t1, this.timestamp(), 0n);
                } else if (count === 1) {
                    this.sendSync(2, t1, t2, this.timestamp());
                }
                return;
            }
            case CMD_INVITATION:
                // The device invites us (it restarted its side): accept on the socket it came in on
                if (msg.length >= 16) {
                    const token = this.token;
                    this.token = msg.readUInt32BE(8);
                    this.sendAcceptance(onData ? this.data : this.control);
                    this.token = token;
                }
                return;
        }
    }

    private sendAcceptance(socket: dgram.Socket) {
        const name = Buffer.from(this.options.name + '\0', 'utf8');
        const header = Buffer.alloc(16);
        header.writeUInt16BE(APPLE_MIDI_SIGNATURE, 0);
        header.writeUInt16BE(CMD_ACCEPTED, 2);
        header.writeUInt32BE(PROTOCOL_VERSION, 4);
        header.writeUInt32BE(this.token, 8);
        header.writeUInt32BE(this.ssrc, 12);
        const port = socket === this.control ? this.options.port : this.options.port + 1;
        socket.send(Buffer.concat([header, name]), port, this.options.address);
    }

    private onRTPPacket(msg: Buffer) {
        if (msg.length < 13) {
            return;
        }
        this.lastReceivedSeq = msg.readUInt16BE(2);
        const csrcCount = msg[0] & 0x0f;
        let pos = 12 + 4 * csrcCount;
        const flags = msg[pos];
        let length = flags & 0x0f;
        if (flags & 0x80) {
            length = (length << 8) | msg[pos + 1];
            pos += 2;
        } else {
            pos += 1;
        }
        const end = Math.min(msg.length, pos + length);
        let first = true;
        let runningStatus = 0;
        const hasFirstDelta = (flags & 0x20) !== 0;
        while (pos < end) {
            if (!first || hasFirstDelta) {
                // Delta time: up to four bytes, the last one without the top bit
                for (let i = 0; i < 4 && pos < end; ++i) {
                    if ((msg[pos++] & 0x80) === 0) {
                        break;
                    }
                }
                if (pos >= end) {
                    break;
                }
            }
            first = false;
            let status = msg[pos];
            if (status & 0x80) {
                ++pos;
            } else {
                status = runningStatus;
                if (!status) {
                    // Data without status: give up on this packet
                    return;
                }
            }
            if (status === 0xf0 || status === 0xf7) {
                // Sysex, possibly in segments: F0 ... F7 complete, F0 ... F0 first, F7 ... F0 middle, F7 ... F7 last
                const bytes: number[] = [];
                while (pos < end && msg[pos] !== 0xf7 && msg[pos] !== 0xf0 && msg[pos] !== 0xf4) {
                    bytes.push(msg[pos++]);
                }
                const terminator = pos < end ? msg[pos++] : 0xf7;
                if (status === 0xf0) {
                    this.sysexPart = [0xf0, ...bytes];
                } else if (this.sysexPart) {
                    this.sysexPart.push(...bytes);
                }
                if (terminator === 0xf7 && this.sysexPart) {
                    this.sysexPart.push(0xf7);
                    this.options.onMessage(this.sysexPart);
                    this.sysexPart = undefined;
                } else if (terminator === 0xf4) {
                    this.sysexPart = undefined;
                }
                runningStatus = 0;
                continue;
            }
            if (status >= 0xf8) {
                // Realtime: one byte
                this.options.onMessage([status]);
                continue;
            }
            const dataLength = dataBytesFor(status);
            if (status < 0xf0) {
                runningStatus = status;
            } else {
                runningStatus = 0;
            }
            if (pos + dataLength > end) {
                return;
            }
            const message = [status];
            for (let i = 0; i < dataLength; ++i) {
                message.push(msg[pos++]);
            }
            this.options.onMessage(message);
        }
    }

    private sendQueued() {
        if (this.state !== 'connected' || this.queue.length === 0) {
            this.sending = false;
            return;
        }
        const commands: number[] = [];
        let count = 0;
        let sysex = false;
        while (this.queue.length > 0) {
            const next = this.queue[0];
            const isSysex = next[0] === 0xf0;
            if (count > 0 && isSysex) {
                // Sysex goes alone, in the next packet
                break;
            }
            const extra = (count > 0 ? 1 : 0) + next.length;
            if (count > 0 && commands.length + extra > MAX_PACKET_MIDI_BYTES) {
                break;
            }
            if (count > 0) {
                // Delta time 0 before every command but the first
                commands.push(0);
            }
            commands.push(...next);
            this.queue.shift();
            ++count;
            if (isSysex) {
                sysex = true;
                break;
            }
        }
        this.sendRTP(commands);
        if (this.queue.length > 0) {
            setTimeout(() => this.sendQueued(), sysex ? SYSEX_SPACING_MS : PACKET_SPACING_MS);
        } else {
            this.sending = false;
        }
    }

    private sendRTP(commands: number[]) {
        const longHeader = commands.length > 15;
        const header = Buffer.alloc(12 + (longHeader ? 2 : 1));
        this.sequence = (this.sequence + 1) & 0xffff;
        header.writeUInt8(RTP_VERSION_BYTE, 0);
        header.writeUInt8(RTP_MIDI_PAYLOAD_TYPE, 1);
        header.writeUInt16BE(this.sequence, 2);
        header.writeUInt32BE(Number(this.timestamp() & 0xffffffffn), 4);
        header.writeUInt32BE(this.ssrc, 8);
        if (longHeader) {
            header.writeUInt8(0x80 | ((commands.length >> 8) & 0x0f), 12);
            header.writeUInt8(commands.length & 0xff, 13);
        } else {
            header.writeUInt8(commands.length, 12);
        }
        this.data.send(Buffer.concat([header, Buffer.from(commands)]), this.options.port + 1, this.options.address);
    }
}

function dataBytesFor(status: number) {
    switch (status & 0xf0) {
        case 0xc0:
        case 0xd0:
            return 1;
        case 0xf0:
            switch (status) {
                case 0xf1:
                case 0xf3:
                    return 1;
                case 0xf2:
                    return 2;
                default:
                    return 0;
            }
        default:
            return 2;
    }
}
