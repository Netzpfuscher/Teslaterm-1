export const ACK_BYTE = 0xff;
export const EOF_BYTE = 0x55;
export const HEADER_BYTE = 0xaa;
export const RESET = 0xfe;
export const STUFF_BYTE = 0x55;

export const TRANSPORT_MAX_WINDOW_SIZE = 16;
export const TRANSPORT_FRAME_RETRANSMIT_TIMEOUT_MS = 50;
// A frame sent again more often than this and still not acknowledged this long after it was first sent: the link is
// broken or the sequence numbers disagree, the transport is reset. Only the count (10 resends in a row) reset it
// before; with lost frames now sent again every 50 ms (or sooner), the count alone is reached in half a second of
// heavy interference, and a reset throws away every frame waiting.
export const TRANSPORT_MAX_RESENDS_PER_FRAME = 10;
export const TRANSPORT_MAX_UNACKED_MS = 2000;
// Fast retransmit: an ACK that still asks for the oldest unacknowledged frame although that frame and a later one went
// out this long ago means the frame was lost. The round trip over Fibernet is about 5 ms (99 % below 17 ms, black box
// of 2026-12-12), the UD3 sends an ACK at least every 25 ms.
export const TRANSPORT_FAST_RETRANSMIT_AFTER_MS = 20;
// Bytes sent at once at most (one UDP packet): Fibernet reads 300 bytes per packet and drops the rest, and each packet
// has to start with a frame. A single larger frame still goes out on its own.
export const TRANSPORT_MAX_BYTES_PER_SEND = 300;
export const MAX_PAYLOAD = 255;
export const MIN_DEBUG = false;
export const MIN_INJECT_ERRORS = false;

export interface MINDataBuffer {
    length: number;
    [n: number]: number;
    [Symbol.iterator](): Iterator<number>;
}

export function get4ByteBigEndian(data: number[], firstByteIndex: number) {
    return (data[firstByteIndex] << 24)
        | (data[firstByteIndex + 1] << 16)
        | (data[firstByteIndex + 2] << 8)
        | (data[firstByteIndex + 3]);
}

export function toBigEndianBytes(value: number) {
    return [
        (value >>> 24) & 0xff,
        (value >>> 16) & 0xff,
        (value >>> 8) & 0xff,
        value & 0xff,
    ];
}

export function injectErrors(data: MINDataBuffer) {
    for (let i = 0; i < data.length; ++i) {
        const bitToModify = Math.floor(1000 * 8 * Math.random());
        if (bitToModify < 8) {
            data[i] ^= 1 << bitToModify;
            console.log("Injected error");
        }
    }
}
