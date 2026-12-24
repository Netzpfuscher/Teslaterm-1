import {parseLegacyVMSFile, VMS_LEGACY_SUFFIX} from "./LegacyVMSParser";
import {applyLayout} from "./VMSLayout";
import {
    Block,
    BlockMap,
    ConstantOrValue,
    FullVMSData,
    KnownValue,
    Modulation,
    ModulationType,
    NoteOffBehavior,
} from "./VMS";

type JsonEquivalent<T> = {
    [k in keyof T]: any;
};

const TYPE_KEY = 'file_type';
const TYPE_VMS = 'UD3-VMS';
export const VMS_JSON_SUFFIX = '.vms.json';

/*
 * File formats:
 * - .tcf (tesla config file): Teslaterm's own format, plain JSON. Holds the VMS programs incl. the block positions of
 *   the editor; room for more settings later. Saved by Teslaterm.
 * - .vms.json: the earlier JSON format (only the programs). Loaded, not saved anymore.
 * - .mcf: legacy MidiStick/UD3 configuration file. Loaded, not saved. Its block positions are ignored (they are often
 *   outdated); the blocks are arranged automatically.
 */
export const TCF_SUFFIX = '.tcf';
const TCF_TYPE = 'tesla-config-file';
/*
 * 2 (December 2026): a Jump sets its value at once, waiting is done by Delay blocks (UD3 firmware with
 * vms_delay_block). Version 1 .tcf files, .vms.json and .mcf files come from the time when a Jump first waited its
 * period: loading them turns those waits into Delay blocks (VMSDelays.convertOldJumps).
 */
const TCF_VERSION = 2;
const TCF_VERSION_INSTANT_JUMPS = 2;

/** Extensions Teslaterm can open as VMS presets */
export const VMS_OPEN_SUFFIXES = [TCF_SUFFIX, VMS_JSON_SUFFIX, VMS_LEGACY_SUFFIX];

export function isVMSFileName(name: string) {
    return VMS_OPEN_SUFFIXES.some((suffix) => name.toLowerCase().endsWith(suffix));
}

/** Name without the extension */
export function vmsBaseName(fileName: string) {
    const lower = fileName.toLowerCase();
    const suffix = VMS_OPEN_SUFFIXES.find((s) => lower.endsWith(s));
    const base = fileName.replace(/^.*[\/]/, '');
    return suffix ? base.substring(0, base.length - suffix.length) : base;
}

/**
 * The presets of a file: [name without extension, programs, whether its Jumps first wait their period (saved before
 * the Delay block existed; the caller converts them with VMSDelays.convertOldJumps)]
 */
export function loadVMSFromFile(fileName: string, fileContent: string): [string, FullVMSData, boolean] {
    const lower = fileName.toLowerCase();
    let programs: FullVMSData | undefined;
    let oldJumps = true;
    if (lower.endsWith(TCF_SUFFIX)) {
        programs = tcfToVMS(fileContent);
        oldJumps = !(JSON.parse(fileContent)?.version >= TCF_VERSION_INSTANT_JUMPS);
    } else if (lower.endsWith(VMS_JSON_SUFFIX)) {
        programs = jsonToVMS(fileContent);
    } else if (lower.endsWith(VMS_LEGACY_SUFFIX)) {
        programs = parseLegacyVMSFile(fileContent);
        programs?.forEach((p) => p.maps.forEach(applyLayout));
    }
    return programs ? [vmsBaseName(fileName), programs, oldJumps] : undefined;
}

export function tcfToVMS(fileContent: string): FullVMSData | undefined {
    const json = JSON.parse(fileContent);
    if (json?.file_type !== TCF_TYPE || !json.vms) {
        return undefined;
    }
    if (json.version > TCF_VERSION) {
        throw new Error(`The file was saved by a newer Teslaterm (format version ${json.version})`);
    }
    return programsFromJson(json.vms.programs);
}

/** The content of a .tcf file */
export function vmsToTCF(vms: FullVMSData): string {
    return JSON.stringify({
        file_type: TCF_TYPE,
        version: TCF_VERSION,
        vms: {programs: (vmsToJSON(vms) as any).programs},
    }, undefined, 2);
}

export function jsonToVMS(fileContent: string): FullVMSData {
    const mainJson: object = JSON.parse(fileContent);
    if (mainJson[TYPE_KEY] !== TYPE_VMS) {
        return undefined;
    }
    const constOrValFromJson = (json: JsonEquivalent<ConstantOrValue>): ConstantOrValue => {
        if (json.type === 'value') {
            const result: any = {...json, value: KnownValue[json.value as string]};
            // Range scale 1 (×1000) or 2 (×10000); anything else (older files have none) is ×1
            if (result.rangeScale !== 1 && result.rangeScale !== 2) {
                delete result.rangeScale;
            }
            return result;
        } else {
            return json;
        }
    };
    const modulationFromJson = (modulation: JsonEquivalent<Modulation>): Modulation => {
        const type = ModulationType[modulation.type as string];
        switch (type) {
            case ModulationType.step:
            case ModulationType.delay:
                return {type};
            case ModulationType.exp:
            case ModulationType.exp_inverse:
                return {type, growthFactor: constOrValFromJson(modulation['growthFactor'])};
            case ModulationType.linear:
                return {type, slope: constOrValFromJson(modulation['slope'])};
            case ModulationType.sine:
                return {
                    offset: constOrValFromJson(modulation['offset']),
                    scale: constOrValFromJson(modulation['scale']),
                    timeIncrement: constOrValFromJson(modulation['timeIncrement']),
                    type,
                };
        }
    };
    const blockFromJSON = (blockJson: JsonEquivalent<Block>): Block => ({
        ...blockJson,
        modulation: modulationFromJson(blockJson.modulation),
        offBehavior: NoteOffBehavior[blockJson.offBehavior as string],
        target: KnownValue[blockJson.target as string],
        targetFactor: constOrValFromJson(blockJson.targetFactor),
    });
    const mapFromJSON = (mapJson: JsonEquivalent<BlockMap>): BlockMap => ({
        ...mapJson,
        blocks: mapJson.blocks.map(blockFromJSON),
    });
    return mainJson['programs'].map((p) => ({maps: p.maps.map(mapFromJSON), name: p.name}));
}

function programsFromJson(programs: any[]): FullVMSData {
    return jsonToVMS(JSON.stringify({[TYPE_KEY]: TYPE_VMS, programs}));
}

export function vmsToJSON(vms: FullVMSData): object {
    const constOrValToJson = (constOrVal: ConstantOrValue) => {
        const result: JsonEquivalent<ConstantOrValue> = {...constOrVal};
        if (constOrVal.type === 'value') {
            result.value = KnownValue[constOrVal.value];
            // ×1 is the default: files without range scales stay as they were
            if (!constOrVal.rangeScale) {
                delete result['rangeScale'];
            }
        }
        return result;
    };
    const modulationToJson = (modulation: Modulation): JsonEquivalent<Modulation> => {
        const type = ModulationType[modulation.type];
        switch (modulation.type) {
            case ModulationType.step:
            case ModulationType.delay:
                return {type};
            case ModulationType.exp:
            case ModulationType.exp_inverse:
                return {type, growthFactor: constOrValToJson(modulation.growthFactor)};
            case ModulationType.linear:
                return {type, slope: constOrValToJson(modulation.slope)};
            case ModulationType.sine:
                return {
                    offset: constOrValToJson(modulation.offset),
                    scale: constOrValToJson(modulation.scale),
                    timeIncrement: constOrValToJson(modulation.timeIncrement),
                    type,
                };
        }
    };
    const blockToJSON = (block: Block): JsonEquivalent<Block> => ({
        ...block,
        modulation: modulationToJson(block.modulation),
        offBehavior: NoteOffBehavior[block.offBehavior],
        target: KnownValue[block.target],
        targetFactor: constOrValToJson(block.targetFactor),
    });
    const mapToJSON = (map: BlockMap) => ({...map, blocks: map.blocks.map(blockToJSON)});
    const result = {
        formatVersion: 1,
        programs:  vms.map((p) => ({maps: p.maps.map(mapToJSON), name: p.name})),
        type: 'VMS-Programs',
    };
    result[TYPE_KEY] = TYPE_VMS;
    return result;
}
