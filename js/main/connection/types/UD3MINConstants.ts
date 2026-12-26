import {convertBufferToString, Endianness, from_32_bit_bytes} from "../../../common/helper";

export enum UD3MinIDs {
    WATCHDOG = 10,
    COMMAND = 12,
    MEDIA = 20,
    SID = 21,
    SOCKET = 13,
    SYNTH = 14,
    FEATURE = 15,
    QCW_RAMP = 22,
    // TODO handle in flight recording
    EVENT = 40,
    // Fibernet's own terminal, as plain (non-transport) frames: keys to it, its output back. Never reaches the UD3
    DEBUG = 42,
    VMS = 43,
    SIGNALS = 45,
    TELEMETRY = 46,
}

export const SYNTH_CMD_FLUSH = 0x01;
export const EVENT_GET_INFO = 1;

export const CMD_HELLO_SYN = 0x10;
export const CMD_HELLO_SYN_ACK = 0x11;
export const CMD_HELLO_ACK = 0x12;
export const CMD_HELLO_REQUIRED = 0x13;
export const MIN_HANDSHAKE_VERSION = 1;

export function parseEventInfo(fullMinPacket: number[]) {
    // https://github.com/Netzpfuscher/UD3/blob/892b8c25da2784e880c0c2617d417b14c3421ecd/common/ud3core/tasks/tsk_min.c#L216-L221
    // 1: ID, 1: struct_version, 2: Padding (FFS...), 2*4: unique_id
    const structVersionOffset = 1;
    const uniqueIdOffset = structVersionOffset + 1 + 2;
    const udNameOffset = uniqueIdOffset + 2 * 4;
    return {
        info: fullMinPacket[0],
        structVersion: fullMinPacket[structVersionOffset],
        udName: convertBufferToString(fullMinPacket.slice(1 + 1 + 2 + 2 * 4)),
        uniqueId: [
            from_32_bit_bytes(fullMinPacket.slice(uniqueIdOffset), Endianness.LITTLE_ENDIAN),
            from_32_bit_bytes(fullMinPacket.slice(uniqueIdOffset + 4), Endianness.LITTLE_ENDIAN),
        ],
    };
}


export const SIGNAL_CMD = Object.freeze({METADATA: 1, STREAM: 2});
export const SIGNAL_RSP = Object.freeze({METADATA: 0x80, METADATA_END: 0x81, VALUES: 0x82});


export const TELEMETRY_CMD = Object.freeze({METADATA: 1, STREAM: 2});
export const TELEMETRY_RSP = Object.freeze({METADATA: 0x80, METADATA_END: 0x81, VALUES: 0x82, RANGE: 0x83});
export const TELEMETRY_TYPE = Object.freeze({
    U8: 0, U16: 1, U32: 2, I8: 3, I16: 4, I32: 5, FLOAT: 6, STRING: 7, BUFFER: 8,
});
