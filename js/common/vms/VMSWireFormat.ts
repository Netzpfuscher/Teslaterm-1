// Wire format of VMS uploads (MIN_ID_VMS frames), shared by the upload to coils and the PC preview (ud3synth).
import {AmbiguousValue, getConstantScale, VARIABLE_VALUE_DATA} from "./LegacyVMSParser";
import {withoutRangeScale} from "./VMSRanges";
import {
    Block,
    BlockMap,
    ConstantOrValue,
    FullVMSData,
    Modulation,
    ModulationType,
    OUTPUTS,
    Program,
} from "./VMS";

class VMSBuffer {
    private readonly buffer: ArrayBuffer;
    private readonly view: DataView;
    private readonly littleEndian: boolean;
    private nextIndex: number = 0;

    public constructor(size: number, littleEndian: boolean) {
        this.buffer = new ArrayBuffer(size);
        this.view = new DataView(this.buffer);
        this.littleEndian = littleEndian;
    }

    public writeUint(value: number, bits: number) {
        switch (bits) {
            case 8:
                return this.writeUint8(value);
            case 16:
                return this.writeUint16(value);
            case 32:
                return this.writeUint32(value);
            default:
                throw new Error(`Invalid bit count ${bits}`);
        }
    }

    public writeUint32(value: number) {
        this.view.setUint32(this.nextIndex, value, this.littleEndian);
        this.nextIndex += 4;
    }

    public writeUint16(value: number) {
        this.view.setUint16(this.nextIndex, value, this.littleEndian);
        this.nextIndex += 2;
    }

    public writeUint8(value: number) {
        this.view.setUint8(this.nextIndex, value);
        ++this.nextIndex;
    }

    public writeConstOrValue(value: ConstantOrValue, position: AmbiguousValue, modulation: ModulationType) {
        if (value.type === 'constant') {
            this.writeUint32(value.value * getConstantScale(position, modulation));
        } else {
            // VMS.h RangeParameters: 6 bits value, 2 bits range scale, 12 bits signed range start, 12 bits signed range
            // end. Masked, so a negative range start doesn't fill the range end's bits with its sign
            const combinedValue = (value.value & 0x3f) | (((value.rangeScale ?? 0) & 0x3) << 6) |
                ((value.rangeStart & 0xfff) << 8) |
                ((value.rangeEnd & 0xfff) << 20);
            this.writeUint32(combinedValue >>> 0);
        }
    }

    public getBuffer() {
        return Buffer.from(this.buffer);
    }
}

// Packet format/conversion
function prepareBlockBuffer() {
    const buffer = new VMSBuffer(45, true);
    buffer.writeUint8(1);
    return buffer;
}

function prepareHeaderBuffer() {
    const buffer = new VMSBuffer(29, true);
    buffer.writeUint8(2);
    return buffer;
}

function getModulationParms(modulation: Modulation) {
    switch (modulation.type) {
        case ModulationType.step:
        case ModulationType.delay:
            return [];
        case ModulationType.exp:
        case ModulationType.exp_inverse:
            return [modulation.growthFactor];
        case ModulationType.linear:
            return [modulation.slope];
        case ModulationType.sine:
            return [modulation.scale, modulation.offset, modulation.timeIncrement];
    }
}

function gatherBlockFlage(targetFactor: ConstantOrValue, parms: ConstantOrValue[]) {
    let result = 0;
    const addSubflag = (type: AmbiguousValue, value: ConstantOrValue) => {
        result += value.type === 'value' ? VARIABLE_VALUE_DATA.get(type).flagMask : 0;
    };
    addSubflag(AmbiguousValue.targetFactor, targetFactor);
    addSubflag(AmbiguousValue.param1, parms[0]);
    addSubflag(AmbiguousValue.param2, parms[1]);
    addSubflag(AmbiguousValue.param3, parms[2]);
    return result;
}

function serializeBlock(block: Block) {
    const buf = prepareBlockBuffer();
    const writeBlockID = (id: number) => buf.writeUint(id ?? 0xFFFF, 16);
    buf.writeUint32(block.uid);
    for (let i = 0; i < OUTPUTS; ++i) {
        writeBlockID(block.outputBlocks[i]);
    }
    writeBlockID(block.offBlock);

    buf.writeUint(block.offBehavior, 8);
    buf.writeUint(block.modulation.type, 8);
    buf.writeUint(block.target, 16);
    // A Delay changes nothing: its target value is not used (sent as 0, so it takes no variable)
    const targetFactor: ConstantOrValue = block.modulation.type === ModulationType.delay ?
        {type: 'constant', value: 0} : block.targetFactor;
    buf.writeConstOrValue(targetFactor, AmbiguousValue.targetFactor, block.modulation.type);
    const parameters = getModulationParms(block.modulation);
    while (parameters.length < 3) {
        parameters.push({type: 'constant', value: 0});
    }
    buf.writeConstOrValue(parameters[0], AmbiguousValue.param1, block.modulation.type);
    buf.writeConstOrValue(parameters[1], AmbiguousValue.param2, block.modulation.type);
    buf.writeConstOrValue(parameters[2], AmbiguousValue.param3, block.modulation.type);
    buf.writeUint32(block.periodMS);
    const persistentFlag = block.persistent ? 0x80000000 : 0;
    buf.writeUint32((gatherBlockFlage(targetFactor, parameters) | persistentFlag) >>> 0);
    return buf.getBuffer();
}

function buildNullBlock(nullID: number) {
    const buffer = prepareBlockBuffer();
    buffer.writeUint32(nullID);
    return buffer.getBuffer();
}

const MAP_NAME_LENGTH = 18;

function serializeProgramHeader(programID: number, program: Program) {
    const buf = prepareHeaderBuffer();
    buf.writeUint32(programID);
    buf.writeUint8(program.maps.length);
    buf.writeUint8(programID);
    buf.writeUint8(programID);
    // The UD3 stores MAPPER_MAP_NAME_LENGTH (18) bytes of the name (NoteMapper.h). Keep a terminating 0 and don't cut a
    // UTF-8 character in half; longer names used to overflow this buffer.
    const name = new TextEncoder().encode(program.name);
    let length = Math.min(name.length, MAP_NAME_LENGTH - 1);
    while (length > 0 && length < name.length && (name[length] & 0xc0) === 0x80) {
        --length;
    }
    name.slice(0, length).forEach((c) => buf.writeUint8(c));
    return buf.getBuffer();
}

function buildNullHeader() {
    return prepareHeaderBuffer().getBuffer();
}

enum FLAGS {
    MAP_ENA_PITCHBEND = 0x80,
    MAP_ENA_STEREO = 0x40,
    MAP_ENA_VOLUME = 0x20,
    MAP_ENA_DAMPER = 0x10,
    MAP_ENA_PORTAMENTO = 0x08,
    MAP_FREQ_MODE = 0x01,
}

function serializeMapEntry(entry: BlockMap, littleEndian: boolean) {
    const options = entry.options;
    const buf = new VMSBuffer(11, littleEndian);
    buf.writeUint8(3);
    buf.writeUint8(options.startNote);
    buf.writeUint8(options.endNote);
    const frequency = options.noteFrequency;
    buf.writeUint16(frequency.type === 'fixed' ? frequency.frequencyHz : frequency.midiNotes);
    buf.writeUint8(options.volumeScale * 255);
    let flag = 0;
    if (options.enablePitchbend) {
        flag |= FLAGS.MAP_ENA_PITCHBEND;
    }
    if (options.enableStereo) {
        flag |= FLAGS.MAP_ENA_STEREO;
    }
    if (options.enableVolume) {
        flag |= FLAGS.MAP_ENA_VOLUME;
    }
    if (options.enableDamper) {
        flag |= FLAGS.MAP_ENA_DAMPER;
    }
    if (options.enablePortamento) {
        flag |= FLAGS.MAP_ENA_PORTAMENTO;
    }
    if (frequency.type === 'offset') {
        flag |= FLAGS.MAP_FREQ_MODE;
    }
    // TODO Blocks with no outputs should get VMS_FLAG_ISBLOCKPERSISTENT (?) May be done in UD3?
    buf.writeUint8(flag);
    buf.writeUint32(entry.startBlock);
    return buf.getBuffer();
}

function buildFlush() {
    const buf = new VMSBuffer(1, false);
    buf.writeUint8(4);
    return buf.getBuffer();
}

export interface VMSWireOptions {
    // The UD3 knows range scales (feature vms_range_scale). Without it the ranges are sent multiplied out and cut to
    // ±2047, as that firmware reads them
    rangeScale: boolean;
}

/** All MIN_ID_VMS frames that upload these programs, in order */
export function buildVMSMessages(programs: FullVMSData, options: VMSWireOptions = {rangeScale: true}): Buffer[] {
    if (!options.rangeScale) {
        programs = withoutRangeScale(programs).programs;
    }
    let maxID = 0;
    const messages: Buffer[] = [];
    for (const program of programs) {
        for (const map of program.maps) {
            for (const block of map.blocks) {
                const buffer = serializeBlock(block);
                if (buffer) {
                    messages.push(buffer);
                }
                maxID = Math.max(maxID, block.uid);
            }
        }
    }
    messages.push(buildNullBlock(maxID + 1));
    programs.forEach((program, id) => {
        messages.push(serializeProgramHeader(id, program));
        messages.push(...program.maps.map((map) => serializeMapEntry(map, true)));
    });
    messages.push(buildNullHeader());
    messages.push(buildFlush());
    return messages;
}
