import {CoilID} from "../../common/constants";
import {getToRenderIPCPerCoil, UD3ConfigOption} from "../../common/IPCConstantsToRenderer";
import {processIPC} from "../ipc/IPCProvider";
import {StereoSettings, withStereoDefaults} from "../../common/Stereo";
import {getCoilSettings} from "../UIConfigHandler";
import {getCoilCommands, getOptionalUD3Connection} from "./connection";

/*
 * Teslaterm's stereo placement of a coil (Settings tab, saved per UD3 name) on the UD3 itself: firmware with the
 * settings stereo_pos / stereo_width / stereo_slope scales each note by its pan against them. Sent with "set" (not
 * saved to the EEPROM) after connecting and whenever the placement is saved. Firmware without the settings gets
 * nothing: there every pan plays at full volume.
 */

const UD3_STEREO_OPTIONS: Array<[keyof StereoSettings, string]> = [
    ['position', 'stereo_pos'],
    ['width', 'stereo_width'],
    ['slope', 'stereo_slope'],
];

/**
 * Sends the coil's stereo placement to its UD3, if the UD3 (its options in `config`) has the settings
 * @return resolves once the values are on their way
 */
export async function sendStereoToUD3(coil: CoilID, config: UD3ConfigOption[]) {
    const name = getOptionalUD3Connection(coil)?.getUDName();
    if (!name) {
        return;
    }
    if (!config.some((option) => option.name === 'stereo_pos')) {
        processIPC.send(getToRenderIPCPerCoil(coil).stereo, null);
        return;
    }
    const stereo = withStereoDefaults(getCoilSettings(name).stereo);
    // The track pan hints (main screen) show what each coil plays
    processIPC.send(getToRenderIPCPerCoil(coil).stereo, stereo);
    const commands = getCoilCommands(coil);
    for (const [key, option] of UD3_STEREO_OPTIONS) {
        const current = config.find((o) => o.name === option)?.current;
        const value = String(Math.round(stereo[key]));
        if (current !== undefined && Number.parseFloat(current) !== Number(value)) {
            await commands.setParam(option, value).catch((e) => console.error(`Setting ${option}`, e));
        }
    }
}
