import {CoilID} from "../../common/constants";
import {belowMinimum, raisedToMinimum} from "../../common/UD3Minimums";
import {UD3_MAX_VOLUME} from "../media/mixer/MixerState";
import {routeCommandForPreview} from "../preview/PreviewState";
import {getOptionalUD3Connection} from "./connection";
import {TerminalHandle} from "./types/UD3Connection";

// After "set ud_name": the UD3's terminal handles the command, then the info event reports the new name
const NAME_READBACK_MS = 400;

export class CommandInterface {
    private readonly coil: CoilID;

    public constructor(coil: CoilID) {
        this.coil = coil;
    }

    public async stopTelemetry() {
        await this.sendCommand('tterm stop\rcls\r');
    }

    public async startTelemetry() {
        await this.sendCommand('tterm start alarm\r');
    }

    public async busOff() {
        await this.sendCommand('bus off\r');
    }

    public async busOn() {
        await this.sendCommand('bus on\r');
    }

    public async eepromSave() {
        await this.sendCommand('eeprom save\r');
    }

    public async setKill() {
        await this.sendCommand('kill set\r');
    }

    public async resetKill() {
        await this.sendCommand('kill reset\r');
    }

    public async setOntime(ontime: number) {
        await this.setParam('pw', ontime.toFixed(0));
    }

    public async setBurstOntime(ontime: number) {
        await this.setParam('bon', ontime.toFixed(0));
    }

    public async setBurstOfftime(offtime: number) {
        await this.setParam('boff', offtime.toFixed(0));
    }

    public async setBPS(bps: number) {
        const pwd = Math.floor(1000000 / bps);
        await this.setParam('pwd', pwd.toFixed(0));
    }

    public async setVolumeFraction(volumeFraction: number) {
        const coilVolume = volumeFraction * UD3_MAX_VOLUME;
        await this.setParam('vol', coilVolume.toFixed(0));
    }

    public async setParam(param: string, value: string) {
        // Options Teslaterm never sets below a minimum (common/UD3Minimums.ts)
        const allowed = raisedToMinimum(param, value);
        if (allowed !== value) {
            console.warn(`set ${param} ${value}: raised to ${allowed} (${belowMinimum(param, value)})`);
        }
        await this.sendCommand('set ' + param + ' ' + allowed + '\r');
        if (param === 'ud_name') {
            // The UI shows the name the UD3 reports: ask for it once the command was processed
            setTimeout(() => {
                getOptionalUD3Connection(this.coil)?.requestInfo()
                    .catch((e) => console.error('Reading the coil name', e));
            }, NAME_READBACK_MS);
        }
    }

    public async setTransientEnabled(enable: boolean) {
        getOptionalUD3Connection(this.coil)?.clearLastSynth();
        await this.sendCommand('tr ' + (enable ? 'start' : 'stop') + '\r');
    }

    public async singlePulse(ontime: number, volumePercent: number) {
        const volumeUD3 = Math.floor(UD3_MAX_VOLUME * (volumePercent / 100));
        await this.sendCommand(`oneshot ${ontime} ${volumeUD3}\r`);
    }

    public async startQCW() {
        await this.sendCommand('qcw start\r');
    }

    public async stopQCW() {
        await this.sendCommand('qcw stop\r');
    }

    public async setQCWRepeat(repeatMS: number) {
        await this.setParam('qcw_repeat', repeatMS.toFixed(0));
    }

    public async sendCommand(c: string) {
        // The simulated twin of the coil gets a copy; a coil in preview doesn't get "tr start" and oneshots
        const toCoil = routeCommandForPreview(this.coil, c);
        if (toCoil === '') {
            return;
        }
        try {
            await getOptionalUD3Connection(this.coil)?.sendTelnet(Buffer.from(toCoil), TerminalHandle.automatic);
        } catch (x) {
            console.log("Error while sending: ", x);
        }
    }
}
