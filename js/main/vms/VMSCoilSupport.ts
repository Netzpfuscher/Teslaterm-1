import {CoilID, FEATURE_VMS_DELAY_BLOCK, FEATURE_VMS_PORTAMENTO, FEATURE_VMS_RANGE_SCALE} from "../../common/constants";
import {FullVMSData} from "../../common/vms/VMS";
import {withoutDelayBlocks} from "../../common/vms/VMSDelays";
import {buildVMSMessages} from "../../common/vms/VMSWireFormat";
import {getOptionalUD3Connection} from "../connection/connection";

/** What the VMS of a coil's UD3 firmware can do (UD3 features); older firmware reports none of them */
export interface CoilVMSSupport {
    rangeScale: boolean;
    portamento: boolean;
    // Jumps happen at once, Delay blocks exist
    delayBlock: boolean;
}

// Current firmware: for the editor's own preview and coils that were never connected in this session
const CURRENT: CoilVMSSupport = {delayBlock: true, portamento: true, rangeScale: true};

// Last seen per UD3 name, for the PC twin of a coil that went offline
const lastSeen = new Map<string, CoilVMSSupport>();

export function vmsSupportOf(coil: CoilID, coilName?: string): CoilVMSSupport {
    const connection = getOptionalUD3Connection(coil);
    if (connection) {
        const support: CoilVMSSupport = {
            delayBlock: connection.getFeatureValue(FEATURE_VMS_DELAY_BLOCK) === '1',
            portamento: connection.getFeatureValue(FEATURE_VMS_PORTAMENTO) === '1',
            rangeScale: connection.getFeatureValue(FEATURE_VMS_RANGE_SCALE) === '1',
        };
        const name = connection.getUDName();
        if (name) {
            lastSeen.set(name, support);
        }
        return support;
    }
    return (coilName && lastSeen.get(coilName)) || CURRENT;
}

/** The upload frames as this coil's firmware reads them */
export function vmsFramesFor(programs: FullVMSData, support: CoilVMSSupport): Buffer[] {
    return buildVMSMessages(support.delayBlock ? programs : withoutDelayBlocks(programs),
        {rangeScale: support.rangeScale});
}

/**
 * The frames for the PC twin of a coil. The PC synth is the current firmware, so it gets the coil's ranges (what the
 * coil reads of them) but keeps the Delay blocks: there they wait as the coil's converted Jumps do (sent as Jumps, the
 * PC synth would jump at once).
 */
export function twinFramesFor(programs: FullVMSData, support: CoilVMSSupport): Buffer[] {
    return buildVMSMessages(programs, {rangeScale: support.rangeScale});
}
