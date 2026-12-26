import net from "net";
import {sleep} from "../../../common/helper";
import {interfaceForAddress} from "../udp_helper";
import {parseCyacd} from "./bootloader";

/*
 * FTP client for the Fibernet interface (UD3-Fibernet-Firmware, FTP.c). Written for its quirks, not general FTP:
 * - Active mode only (PASV is refused): Fibernet connects from its port 20 to the address given with PORT.
 * - "226" (transfer complete) doesn't mean the whole file arrived. Its data socket gives up after 1 s without progress
 *   and still answers 226. Downloads (RETR) of more than a few KB are cut off that way most of the time. Uploads
 *   (STOR) arrive complete on a normal network, but that has to be checked: LIST gives the stored size.
 * - Opening the data connection sometimes fails ("550 couldn't open data socket"): try again.
 * - FLASH <file> writes a .cyacd image to the UD3 and answers "211 Finished" when done, also when it failed. The
 *   result is only in /UD3_flash.log. It can print plain text lines (no reply code) before that.
 * - QUIT is unknown (504): just close.
 * - The data socket of the last transfer has to be closed by us before Fibernet answers the next command.
 */

export const UD3_IMAGE_NAME = 'image.cyacd';
export const UD3_FLASH_LOG = 'UD3_flash.log';
export const FIBERNET_IMAGE_NAME = 'boot.hex';
export const FIBERNET_DONE_NAME = 'bootDone.hex';

const FTP_PORT = 21;
const CONNECT_TIMEOUT_MS = 8_000;
const COMMAND_TIMEOUT_MS = 15_000;
// After the final reply of a transfer: how long the data connection may still deliver
const DATA_LINGER_MS = 3_000;
const TRANSFER_ATTEMPTS = 4;
// Fibernet ends a slow download itself (after 1 s without progress), this is only the limit if it doesn't
const DOWNLOAD_EXTRA_MS = 45_000;
// The Fibernet flash code reads lines into a 600 byte buffer (CMD_boot, TTerm_cmd.c)
const CYACD_MAX_LINE = 597;
// The Fibernet SD bootloader reads hex lines into a 64 byte buffer (PIC32_SD_BL.X, f_gets without a real limit)
const HEX_MAX_LINE = 61;

export type FTPLog = (level: 'info' | 'ok' | 'warn', text: string) => void;

export interface FTPReply {
    code: number;
    text: string;
}

export class FTPReplyError extends Error {
    constructor(public readonly command: string, public readonly reply: FTPReply) {
        super(`Fibernet answered "${reply.code} ${reply.text}" to ${command.split(' ')[0]}`);
    }

    /** Fibernet couldn't connect to us for the data transfer (sometimes just bad luck, or a firewall) */
    public isDataSocketError() {
        return this.reply.code === 550 && /data socket/i.test(this.reply.text);
    }
}

/** One FTP session with a Fibernet. Commands run one at a time. */
export class FibernetFTP {
    // Lines without a reply code (e.g. from FLASH) since the last command
    public textLines: string[] = [];
    private buffer = '';
    private replies: FTPReply[] = [];
    private waiter: (() => void) | undefined;
    private closedError: Error | undefined;

    private constructor(private readonly socket: net.Socket, public readonly host: string) {
        socket.setEncoding('latin1');
        socket.on('data', (data: string) => this.onData(data));
        socket.on('error', (e) => this.onClosed(e));
        socket.on('close', () => this.onClosed(new Error('Fibernet closed the FTP connection')));
    }

    /** Connects (from the network card that is in the Fibernet's network) and logs in */
    public static async open(host: string, timeoutMs: number = CONNECT_TIMEOUT_MS) {
        const localAddress = interfaceForAddress(host)?.address;
        const socket = await new Promise<net.Socket>((res, rej) => {
            const s = net.connect({host, localAddress, port: FTP_PORT});
            const timer = setTimeout(() => {
                s.destroy();
                rej(new Error(`No answer from the FTP server at ${host}`));
            }, timeoutMs);
            s.once('connect', () => {
                clearTimeout(timer);
                res(s);
            });
            s.once('error', (e) => {
                clearTimeout(timer);
                rej(e);
            });
        });
        const ftp = new FibernetFTP(socket, host);
        try {
            const greeting = await ftp.nextReply(timeoutMs, 'connecting');
            if (greeting.code !== 220) {
                throw new FTPReplyError('connect', greeting);
            }
            // Fibernet's maintenance login; it doesn't check rights so far
            const user = await ftp.command('USER bootMaster');
            if (user.code !== 331 && user.code !== 230) {
                throw new FTPReplyError('USER', user);
            }
            if (user.code === 331) {
                const pass = await ftp.command('PASS ud3789');
                if (pass.code !== 230) {
                    throw new FTPReplyError('PASS', pass);
                }
            }
            await ftp.command('TYPE I');
        } catch (e) {
            ftp.close();
            throw e;
        }
        return ftp;
    }

    public close() {
        this.socket.destroy();
    }

    /** Sends a command and returns the final reply (preliminary 1xx replies are skipped) */
    public async command(line: string, timeoutMs: number = COMMAND_TIMEOUT_MS): Promise<FTPReply> {
        this.textLines = [];
        this.replies = [];
        this.throwIfClosed();
        this.socket.write(line + '\r\n');
        for (;;) {
            const reply = await this.nextReply(timeoutMs, line.split(' ')[0]);
            if (reply.code >= 200) {
                return reply;
            }
        }
    }

    /** File sizes in the current directory */
    public async list(): Promise<Map<string, number>> {
        const data = await this.transfer('LIST');
        const sizes = new Map<string, number>();
        for (const line of data.toString('latin1').split(/\r?\n/)) {
            // "-rw-rw-rw-    1 1337     6077       307334 image.cyacd"
            const match = /^-\S+\s+\d+\s+\d+\s+\d+\s+(\d+) (.+)$/.exec(line);
            if (match) {
                sizes.set(match[2], Number(match[1]));
            }
        }
        return sizes;
    }

    /** The size of one file, undefined if it doesn't exist. LIST is repeated if it looks cut off. */
    public async sizeOf(name: string): Promise<number | undefined> {
        let lastCount = -1;
        for (let attempt = 0; attempt < 3; ++attempt) {
            const sizes = await this.list();
            if (sizes.has(name)) {
                return sizes.get(name);
            }
            // The same listing twice without it: it really isn't there
            if (sizes.size === lastCount) {
                return undefined;
            }
            lastCount = sizes.size;
        }
        return undefined;
    }

    // Called with the estimated fraction of an upload that Fibernet has received (0..1), for a progress bar;
    // undefined while there is nothing to go by yet (show "busy" then)
    public onUploadProgress: ((fraction: number | undefined) => void) | undefined;
    private stopUploadProgress: (() => void) | undefined;

    /**
     * Sends the upload in pieces and ends the data connection after the last one. Reports how much of it Fibernet has
     * received, which is not what was written: the operating system takes a large part of the file into its send
     * buffer at once (hundreds of KB), long before it is on the wire. So:
     * - What the system takes before it makes us wait for the first time is in its buffer ("ahead"), not received.
     * - From then on it only takes as much as has left the buffer: received so far = written - ahead, and the
     *   speed is what was written since then over the time since then.
     * - After the last piece is written, what is still in the buffer leaves it at that speed (by the clock).
     * If the system never makes us wait, the speed is unknown: nothing is reported (undefined) instead of a full bar.
     */
    private writeWithProgress(socket: { write: (chunk: Uint8Array, cb: () => void) => boolean, end: () => void },
                              data: Uint8Array) {
        const CHUNK = 4096;
        // A piece that is taken slower than this had to wait for room in the buffer
        const WAITED_MS = 8;
        // The speed counts once this much was sent after the first wait
        const MIN_PACED_BYTES = 4 * CHUNK;
        let offset = 0;
        // Set at the first wait: what was written before it, and when it began
        let ahead: number | undefined;
        let pacedSince = 0;
        // Set when everything is written: the time, and the speed until then (bytes per ms)
        let writtenAt: number | undefined;
        let finalSpeed = 0;
        const report = () => {
            if (data.length === 0) {
                return;
            }
            if (ahead === undefined || offset - ahead < MIN_PACED_BYTES) {
                this.onUploadProgress?.(undefined);
                return;
            }
            let received = offset - ahead;
            if (writtenAt !== undefined) {
                received += (Date.now() - writtenAt) * finalSpeed;
            }
            // Never full before Fibernet says so
            this.onUploadProgress?.(Math.max(0, Math.min(0.99, received / data.length)));
        };
        const timer = setInterval(report, 200);
        this.stopUploadProgress?.();
        this.stopUploadProgress = () => clearInterval(timer);
        const next = () => {
            if (offset >= data.length) {
                writtenAt = Date.now();
                if (ahead !== undefined && writtenAt > pacedSince) {
                    finalSpeed = (offset - ahead) / (writtenAt - pacedSince);
                }
                socket.end();
                report();
                return;
            }
            const chunk = data.subarray(offset, offset + CHUNK);
            const start = Date.now();
            socket.write(chunk, () => {
                if (ahead === undefined && Date.now() - start >= WAITED_MS) {
                    ahead = offset;
                    pacedSince = start;
                }
                offset += chunk.length;
                next();
            });
        };
        this.onUploadProgress?.(undefined);
        next();
    }

    public async upload(name: string, data: Uint8Array) {
        await this.transfer('STOR ' + name, data);
    }

    /** RETR. Fibernet may cut the file off and still report success: compare with sizeOf() */
    public async download(name: string): Promise<Buffer> {
        return this.transfer('RETR ' + name);
    }

    /** DELE. Returns false if the file didn't exist (or couldn't be deleted) */
    public async remove(name: string): Promise<boolean> {
        const reply = await this.command('DELE ' + name);
        return reply.code === 250;
    }

    /** One data transfer in active mode, repeated if Fibernet can't open the data connection */
    public async transfer(command: string, upload?: Uint8Array): Promise<Buffer> {
        for (let attempt = 1; ; ++attempt) {
            try {
                return await this.transferOnce(command, upload);
            } catch (e) {
                if (!(e instanceof FTPReplyError && e.isDataSocketError()) || attempt >= TRANSFER_ATTEMPTS) {
                    if (e instanceof FTPReplyError && e.isDataSocketError()) {
                        throw new Error(
                            `Fibernet could not open the data connection to this PC (${this.socket.localAddress}) ` +
                            `${attempt} times. A firewall may block incoming connections for Teslaterm.`,
                        );
                    }
                    throw e;
                }
                await sleep(500);
            }
        }
    }

    private async transferOnce(command: string, upload?: Uint8Array): Promise<Buffer> {
        this.throwIfClosed();
        const localAddress = this.socket.localAddress;
        const server = net.createServer();
        server.maxConnections = 1;
        await new Promise<void>((res, rej) => {
            server.once('error', rej);
            server.listen(0, localAddress, () => res());
        });
        const port = (server.address() as net.AddressInfo).port;
        let dataSocket: net.Socket | undefined;
        const chunks: Buffer[] = [];
        let dataError: Error | undefined;
        const dataClosed = new Promise<void>((res) => {
            server.once('connection', (socket) => {
                dataSocket = socket;
                server.close();
                socket.on('data', (chunk) => chunks.push(chunk));
                socket.on('error', (e) => {
                    dataError = e;
                });
                socket.on('close', () => res());
                if (upload) {
                    this.writeWithProgress(socket, upload);
                }
            });
        });
        try {
            const portReply = await this.command(
                `PORT ${localAddress.replace(/\./g, ',')},${port >> 8},${port & 255}`,
            );
            if (portReply.code !== 200) {
                throw new FTPReplyError('PORT', portReply);
            }
            // Transfers can take a while (downloads crawl along at about 10 KB/s): 10 s per 100 KB on top
            const timeout = COMMAND_TIMEOUT_MS + (upload ? upload.length / 10 : DOWNLOAD_EXTRA_MS);
            const reply = await this.command(command, timeout);
            if (reply.code !== 226 && reply.code !== 250) {
                throw new FTPReplyError(command, reply);
            }
            await Promise.race([dataClosed, sleep(DATA_LINGER_MS)]);
            if (dataError && upload) {
                throw new Error(`Data connection failed during ${command.split(' ')[0]}: ${dataError.message}`);
            }
            if (upload) {
                // Fibernet has all of it
                this.stopUploadProgress?.();
                this.onUploadProgress?.(1);
            }
            return Buffer.concat(chunks);
        } finally {
            this.stopUploadProgress?.();
            this.stopUploadProgress = undefined;
            dataSocket?.destroy();
            server.close();
        }
    }

    private onData(data: string) {
        this.buffer += data;
        let end: number;
        while ((end = this.buffer.indexOf('\n')) >= 0) {
            const line = this.buffer.substring(0, end).replace(/\r$/, '');
            this.buffer = this.buffer.substring(end + 1);
            const match = /^(\d{3})([ -])(.*)$/.exec(line);
            if (match && match[2] === ' ') {
                this.replies.push({code: Number(match[1]), text: match[3]});
            } else if (line.trim() !== '' && !match) {
                this.textLines.push(line.trim());
            }
        }
        this.wake();
    }

    private onClosed(e: Error) {
        if (!this.closedError) {
            this.closedError = e;
        }
        this.wake();
    }

    private wake() {
        const waiter = this.waiter;
        this.waiter = undefined;
        waiter?.();
    }

    private throwIfClosed() {
        if (this.closedError) {
            throw this.closedError;
        }
    }

    private async nextReply(timeoutMs: number, what: string): Promise<FTPReply> {
        const deadline = Date.now() + timeoutMs;
        while (this.replies.length === 0) {
            this.throwIfClosed();
            const left = deadline - Date.now();
            if (left <= 0) {
                throw new Error(`Fibernet did not answer (${what}, ${Math.round(timeoutMs / 1000)} s)`);
            }
            await new Promise<void>((res) => {
                const timer = setTimeout(res, left);
                this.waiter = () => {
                    clearTimeout(timer);
                    res();
                };
            });
        }
        return this.replies.shift()!;
    }
}

// ---- Files as Fibernet needs them ----

function textLines(bytes: number[] | Uint8Array) {
    return new TextDecoder('latin1').decode(new Uint8Array(bytes)).split(/\r?\n/).map((line) => line.trim())
        .filter((line) => line !== '');
}

/**
 * A .cyacd image as Fibernet's FLASH reads it: header and rows only, every line ending in CRLF (an empty line would
 * stop the flash halfway, a line ending in a bare LF is read as part of the row). Throws if a line is too long for it.
 */
export function prepareCyacdForFibernet(bytes: number[]): {data: Uint8Array, rows: number} {
    const parsed = parseCyacd(bytes);
    const lines = textLines(bytes);
    for (const line of lines.slice(1)) {
        if (!/^:[0-9A-Fa-f]{12,}$/.test(line)) {
            throw new Error('The firmware file has a line that is not a row');
        }
        const size = parseInt(line.substring(7, 11), 16);
        if (line.length !== 13 + 2 * size) {
            throw new Error(`Row ${line.substring(3, 7)} of the firmware file has the wrong length`);
        }
        if (line.length > CYACD_MAX_LINE) {
            throw new Error(`Row ${line.substring(3, 7)} is too long for Fibernet to read (${line.length} characters)`);
        }
    }
    return {data: new TextEncoder().encode(lines.join('\r\n') + '\r\n'), rows: parsed.rows.length};
}

/**
 * A Fibernet firmware (.hex) as Fibernet's SD bootloader reads it. Checked here because a file it can't use either
 * does nothing (lines not ending in CRLF fail its checksum, unknown record types) or breaks it (lines longer than its
 * buffer). Data has to start at 0x1D000000, where the bootloader starts the firmware.
 */
export function prepareHexForFibernet(bytes: number[]): {data: Uint8Array, records: number} {
    const lines = textLines(bytes);
    if (lines.length === 0 || !lines.every((line) => /^:([0-9A-Fa-f]{2})+$/.test(line) && line.length >= 11)) {
        throw new Error('Not an Intel HEX file');
    }
    let offset = 0;
    let startFound = false;
    let appData = 0;
    for (let index = 0; index < lines.length; ++index) {
        const line = lines[index];
        const record = [];
        for (let i = 1; i < line.length; i += 2) {
            record.push(parseInt(line.substring(i, i + 2), 16));
        }
        const [count, addrHigh, addrLow, type] = record;
        if (record.length !== count + 5) {
            throw new Error(`Line ${index + 1} of the hex file has the wrong length`);
        }
        if ((record.reduce((sum, b) => sum + b, 0) & 0xff) !== 0) {
            throw new Error(`Line ${index + 1} of the hex file has a wrong checksum`);
        }
        if (line.length > HEX_MAX_LINE) {
            throw new Error(`Line ${index + 1} of the hex file is too long for the Fibernet bootloader ` +
                `(${count} bytes, at most 25)`);
        }
        const address = offset + (addrHigh << 8) + addrLow;
        if (type === 0) {
            const physical = address >>> 0;
            const inProgram = physical >= 0x1D000000 && physical < 0x1D040000;
            const inBoot = physical >= 0x1FC00000 && physical < 0x1FC00C00;
            if (!inProgram && !inBoot) {
                throw new Error(`The hex file has data at 0x${physical.toString(16).toUpperCase()}, outside the ` +
                    `Fibernet's flash: not a Fibernet firmware`);
            }
            if (physical >= 0x1D000000 && physical < 0x1D03C000) {
                if (physical % 4 !== 0 || count % 4 !== 0) {
                    throw new Error(`Line ${index + 1} of the hex file is not aligned to 4 bytes`);
                }
                appData += count;
            }
            if (physical === 0x1D000000) {
                startFound = true;
            }
        } else if (type === 4) {
            offset = ((record[4] << 8) + record[5]) * 0x10000;
        } else if (type === 1) {
            if (index !== lines.length - 1) {
                throw new Error('The hex file has data after its end record');
            }
        } else {
            throw new Error(`The hex file has record type ${type}, which the Fibernet bootloader can't read`);
        }
    }
    if (!/^:00000001FF$/i.test(lines[lines.length - 1])) {
        throw new Error('The hex file is incomplete (no end record)');
    }
    if (!startFound || appData < 1024) {
        throw new Error('The hex file has no firmware at 0x1D000000: not a Fibernet firmware');
    }
    return {data: new TextEncoder().encode(lines.join('\r\n') + '\r\n'), records: lines.length};
}

// ---- Steps of an update ----

/**
 * Uploads a file and checks that Fibernet stored all of it (size by LIST, and as much of it as Fibernet sends back
 * compared). Tries up to three times. If it still isn't right, the file is deleted again.
 */
export async function storeVerified(ftp: FibernetFTP, name: string, data: Uint8Array, log: FTPLog) {
    let lastProblem = '';
    for (let attempt = 1; attempt <= 3; ++attempt) {
        try {
            const start = Date.now();
            await ftp.upload(name, data);
            const size = await ftp.sizeOf(name);
            if (size !== data.length) {
                lastProblem = size === undefined ?
                    `${name} is not on the SD card after the upload` :
                    `Fibernet stored ${size} of ${data.length} bytes`;
                log('warn', lastProblem + (attempt < 3 ? ', uploading again' : ''));
                continue;
            }
            const seconds = ((Date.now() - start) / 1000).toFixed(1);
            let checked: string;
            try {
                const back = await ftp.download(name);
                if (!Buffer.from(data.subarray(0, back.length)).equals(back)) {
                    lastProblem = 'The file on the SD card differs from the one sent';
                    log('warn', lastProblem + (attempt < 3 ? ', uploading again' : ''));
                    continue;
                }
                checked = back.length === data.length ? 'all of it read back and compared' :
                    `size checked, first ${Math.round(back.length / 1024)} KB read back and compared`;
            } catch (e) {
                // Reading back is only an extra check, the size is right
                checked = `size checked, reading back failed: ${e instanceof Error ? e.message : e}`;
            }
            log('ok', `${name} stored on the Fibernet SD card (${data.length} bytes in ${seconds} s, ${checked})`);
            return;
        } catch (e) {
            lastProblem = e instanceof Error ? e.message : String(e);
            if (attempt < 3) {
                log('warn', `Upload of ${name} failed (${lastProblem}), trying again`);
            }
        }
    }
    // Don't leave a broken file behind
    try {
        await ftp.remove(name);
    } catch {
        // The connection may be gone
    }
    throw new Error(`Could not upload ${name}: ${lastProblem}`);
}

export interface FlashLogResult {
    /** "Finished with no errors" */
    ok: boolean;
    /** The UD3 bootloader answered (it may be in its bootloader now) */
    bootloaderAnswered: boolean;
    rowsWritten: number;
    /** The last line: the result in Fibernet's words */
    result: string;
    /** The log was read completely (it ends with the result) */
    complete: boolean;
}

// The last line of a complete log (CMD_boot)
const LOG_RESULT = new RegExp('^(Finished with no errors|The detected device does not match the desired device|' +
    'The detected bootloader version is not compatible|The bootloader experienced an error|' +
    'The flash row is not valid|Unknown error: \\d+)$');

/** Fibernet's /UD3_flash.log (CMD_boot in TTerm_cmd.c) */
export function parseFlashLog(text: string): FlashLogResult {
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
    const last = lines[lines.length - 1] || '';
    // A download that was cut off can end in the middle of a line: the result line has to be there with its CRLF
    const complete = /\n$/.test(text) && LOG_RESULT.test(last);
    const opened = /Opened connection res: (\d+)/.exec(text);
    const rowsWritten = lines.filter((line) => /^Programm res: 0 /.test(line)).length;
    return {
        bootloaderAnswered: !!opened && opened[1] === '0',
        complete,
        ok: complete && last.startsWith('Finished with no errors'),
        result: complete ? last : (last ? `log cut off after "${last}"` : 'empty log'),
        rowsWritten,
    };
}

/** Reads UD3_flash.log; downloads are cut off at times, so up to twelve tries for a complete one */
export async function readFlashLog(ftp: FibernetFTP): Promise<FlashLogResult | undefined> {
    const size = await ftp.sizeOf(UD3_FLASH_LOG);
    if (size === undefined) {
        return undefined;
    }
    let best: FlashLogResult | undefined;
    for (let attempt = 0; attempt < 12; ++attempt) {
        const data = await ftp.download(UD3_FLASH_LOG);
        const result = parseFlashLog(data.toString('latin1'));
        if (data.length === size || result.complete) {
            return result;
        }
        if (!best || result.rowsWritten > best.rowsWritten) {
            best = result;
        }
    }
    return best;
}

export interface FlashResult {
    /** Fibernet's log, if it wrote one */
    log?: FlashLogResult;
    /** Text Fibernet printed instead of flashing (e.g. "Error file open") */
    messages: string[];
    /** Fibernet didn't report back (no answer and no log in time): how it went is unknown */
    unfinished?: boolean;
}

/**
 * Lets Fibernet write the image (stored before) to the UD3, and reads its log. Waits for "211 Finished". If the FTP
 * connection breaks meanwhile, a new one is opened to read the log once Fibernet wrote it.
 */
export async function flashUD3(
    host: string, ftp: FibernetFTP, timeoutMs: number, log: FTPLog, isCancelled: () => boolean,
): Promise<FlashResult> {
    // An old log would look like the result of this flash
    await ftp.remove(UD3_FLASH_LOG);
    if (await ftp.sizeOf(UD3_FLASH_LOG) !== undefined) {
        throw new Error(`Could not delete the old ${UD3_FLASH_LOG} on the Fibernet SD card`);
    }
    let messages: string[] = [];
    let session = ftp;
    // One limit for the whole flash, also when the connection breaks halfway
    const deadline = Date.now() + timeoutMs;
    try {
        const reply = await ftp.command('FLASH ' + UD3_IMAGE_NAME, timeoutMs);
        messages = ftp.textLines;
        if (reply.code !== 211) {
            throw new FTPReplyError('FLASH', reply);
        }
    } catch (e) {
        if (e instanceof FTPReplyError) {
            throw e;
        }
        // Connection lost or no answer: Fibernet may still be writing. Its log appears when it is done.
        log('warn', `Lost the FTP connection while Fibernet was writing (${e instanceof Error ? e.message : e}). ` +
            'Waiting for its log…');
        ftp.close();
        for (;;) {
            if (isCancelled() || Date.now() > deadline) {
                return {messages, unfinished: true};
            }
            await sleep(5000);
            try {
                session = await FibernetFTP.open(host);
                if (await session.sizeOf(UD3_FLASH_LOG)) {
                    break;
                }
                session.close();
            } catch {
                // Fibernet busy or unreachable: try again
            }
        }
    }
    try {
        return {log: await readFlashLog(session), messages};
    } finally {
        if (session !== ftp) {
            session.close();
        }
    }
}
