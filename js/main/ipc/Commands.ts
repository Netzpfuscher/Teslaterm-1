import {GLIDE_MAX_OPTION} from "../../common/Glide";
import {glideMaxSet} from "../connection/GlideMax";
import {CoilID} from "../../common/constants";
import {
    getToMainIPCPerCoil,
    IPC_CONSTANTS_TO_MAIN,
} from "../../common/IPCConstantsToMain";
import {forEachCoilAsync, getCoilCommands} from "../connection/connection";
import {media_state} from "../media/media_player";
import {PlayerActivity} from "../../common/MediaTypes";
import {TemporaryIPC} from "./TemporaryIPC";
import {isCoilSimulated} from "../preview/PreviewState";
import {getUD3State} from "../connection/telemetry/UD3State";
import {ToastSeverity} from "../../common/IPCConstantsToRenderer";
import {ipcs, MainIPC} from "./IPCProvider";

export class CommandIPC {
    constructor(processIPC: TemporaryIPC, coil: CoilID) {
        const commands = getCoilCommands(coil);
        const channels = getToMainIPCPerCoil(coil);
        processIPC.onAsync(channels.commands.saveEEPROM, () => commands.eepromSave());
        processIPC.onAsync(
            channels.commands.setBusState,
            async (enable) => {
                if (enable && isCoilSimulated(coil)) {
                    // docs 01: simulated coils can't be armed (switch to the real coil first)
                    return;
                }
                if (enable && getUD3State(coil).killBitSet) {
                    // Also catches a hold-to-arm that completes after the kill bit was set
                    ipcs.misc.openGenericToast(
                        'Not armed', 'The kill bit is set on this coil. Reset it first.', ToastSeverity.warning,
                    );
                    return;
                }
                await (enable ? commands.busOn() : commands.busOff());
            },
        );
        processIPC.onAsync(
            channels.commands.setKillState,
            async (enable) => {
                if (enable) {
                    await commands.setKill();
                } else {
                    await commands.resetKill();
                    // "kill set" sets the UD3's ontime (pw) to 0 (interrupter_kill); without this the coil stayed
                    // silent after a reset while the ontime fader still showed the old value
                    await ipcs.sliders(coil).resendOntime();
                }
            },
        );
        processIPC.onAsync(
            channels.commands.setTRState,
            async (enable) => {
                if (enable) {
                    // The ontime the TR buttons just set has to be on the coil before TR starts
                    await ipcs.sliders(coil).flushNow();
                }
                await commands.setTransientEnabled(enable);
            },
        );
        processIPC.onAsync(channels.commands.setParms, async (parms) => {
            for (const [key, value] of parms) {
                await commands.setParam(key, value);
                if (key === 'max_tr_duty') {
                    ipcs.sliders(coil).setMaxDutyPercent(Number.parseFloat(value));
                } else if (key === GLIDE_MAX_OPTION) {
                    glideMaxSet(coil, value);
                }
            }
        });
    }
}

/** Kill bit on every coil, disarm, stop TR and playback. Never asks, never waits for anything else. */
export async function emergencyStop() {
    if (media_state.state === PlayerActivity.playing) {
        media_state.stopPlaying();
    }
    await forEachCoilAsync(async (coil) => {
        const commands = getCoilCommands(coil);
        await commands.setKill();
        await commands.setTransientEnabled(false);
        await commands.busOff();
    });
}

export function registerCommonCommandsIPC(processIPC: MainIPC) {
    processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.commands.emergencyStop, emergencyStop);
    processIPC.distributeTo(IPC_CONSTANTS_TO_MAIN.commands.setAllKillState, (c) => c.commands.setKillState);
    processIPC.distributeTo(IPC_CONSTANTS_TO_MAIN.commands.setBusState, (c) => c.commands.setBusState);
    processIPC.distributeTo(IPC_CONSTANTS_TO_MAIN.commands.setTRState, (c) => c.commands.setTRState);
}
