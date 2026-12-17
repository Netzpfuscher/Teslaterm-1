import {CoilID} from "../../common/constants";
import {getToMainIPCPerCoil, IPC_CONSTANTS_TO_MAIN, IPCToMainKey} from "../../common/IPCConstantsToMain";
import {getToRenderIPCPerCoil} from "../../common/IPCConstantsToRenderer";
import {CommandInterface} from "../connection/commands";
import {
    forEachCoil,
    forEachCoilAsync,
    getCoilCommands, getMixer,
} from "../connection/connection";
import {ipcs, MainIPC} from "./IPCProvider";
import {TemporaryIPC} from "./TemporaryIPC";

// Master ontime limit in µs, shared by all coils. Starts at 0 so nothing fires until it is brought up.
let masterOntime: number = 0;

export async function setMasterOntime(newMaster: number) {
    masterOntime = Math.max(0, newMaster);
    await forEachCoilAsync(async (coil) => {
        const coilIPC = ipcs.sliders(coil);
        coilIPC.sendSliderSync();
        coilIPC.scheduleOntimeUpdate();
    });
}

/** Sets the master limit to a percentage of the highest ontime any coil allows */
export async function setMasterOntimePercent(percent: number) {
    let highest = 0;
    forEachCoil((coil) => highest = Math.max(highest, ipcs.sliders(coil)?.maxOntime || 0));
    await setMasterOntime(Math.round(highest * Math.max(0, Math.min(100, percent)) / 100));
}

/** The master ontime limit in µs */
export function getMasterOntime() {
    return masterOntime;
}

/** The master ontime limit as a percentage of the highest ontime any coil allows */
export function getMasterOntimePercent() {
    let highest = 0;
    forEachCoil((coil) => highest = Math.max(highest, ipcs.sliders(coil)?.maxOntime || 0));
    return highest > 0 ? Math.min(100, 100 * masterOntime / highest) : 0;
}

// A new connection always starts with the master limit at 0
export function resetMasterOntime() {
    masterOntime = 0;
    masterDuty = 0;
}

/*
 * Music mode uses duty faders instead of ontime: the UD3's MIDI/SID synth turns its "pw" parameter into a duty cycle,
 * duty = max_tr_duty × pw / max_tr_pw (SignalGenerator.c, getFixedDutyOntime). So a duty fader at fraction f of the
 * coil's max duty, scaled by the master duty, is sent as pw = max_tr_pw × f × master.
 */
export type SliderPlayMode = 'music' | 'tr';

let playMode: SliderPlayMode = 'music';
// Master duty (Music mode) as a fraction of each coil's own max duty. Starts at 0 like the master ontime.
let masterDuty: number = 0;

async function resendAllOntimes() {
    await forEachCoilAsync(async (coil) => {
        const coilIPC = ipcs.sliders(coil);
        coilIPC.sendSliderSync();
        coilIPC.scheduleOntimeUpdate();
    });
}

export async function setPlayMode(mode: SliderPlayMode) {
    if (mode !== playMode) {
        playMode = mode;
        await resendAllOntimes();
    }
}

export function getPlayMode() {
    return playMode;
}

export function getMasterDuty() {
    return masterDuty;
}

export async function setMasterDuty(fraction: number) {
    masterDuty = Math.max(0, Math.min(1, fraction));
    await resendAllOntimes();
}

export class SliderState {
    public ontimeAbs: number;
    // Music mode: duty fader as a fraction of the coil's max duty (max_tr_duty); starts at the maximum like ontimeAbs
    public dutyFraction: number = 1;
    // The coil's max_tr_duty in %, once read from its configuration
    public maxDutyPercent?: number;
    public volumeFraction: number = 1;
    public bps: number = 20;
    // Burst mode starts off (bon 0 = off on the UD3); switching it on in the UI uses 500 ms on / 500 ms off
    public burstOntime: number = 0;
    public burstOfftime: number = 500;
    public onlyMaxOntimeSettable: boolean = false;
    public maxOntime: number = 400;
    public maxBPS: number = 1000;

    constructor() {
        // The coil fader starts at the coil's maximum; the master limit (initially 0) keeps the real ontime at 0
        this.ontimeAbs = this.maxOntime;
    }

    // The "pw" sent to the UD3. TR: the coil's ontime limited by the master. Music: the duty (see above).
    public get ontime() {
        if (playMode === 'music') {
            return Math.round(this.maxOntime * this.dutyFraction * masterDuty);
        }
        return Math.min(this.ontimeAbs, masterOntime);
    }

    public updateRanges(maxOntime: number, maxBPS: number): boolean {
        let changed = false;
        if (maxOntime !== this.maxOntime) {
            // First case: We had full range using the relative slider, we want to keep that
            // Second case: Current ontime becomes illegal, clamp to new max (i.e. closest to old value we can get)
            if (this.ontimeAbs === this.maxOntime || this.ontimeAbs > maxOntime) {
                this.ontimeAbs = maxOntime;
            }
            this.maxOntime = maxOntime;
            changed = true;
        }
        if (maxBPS !== this.maxBPS) {
            if (this.bps > maxBPS) {
                this.bps = maxBPS;
            }
            this.maxBPS = maxBPS;
            changed = true;
        }
        return changed;
    }
}

export class SlidersIPC {
    private state: SliderState;
    private readonly processIPC: TemporaryIPC;
    private readonly coil: CoilID;
    private readonly commands: CommandInterface;
    private multicoil: boolean;
    private readonly delayedCommands = new Map<string, () => any>();

    constructor(processIPC: TemporaryIPC, coil: CoilID) {
        this.reinitState(false);
        this.processIPC = processIPC;
        this.coil = coil;
        this.commands = getCoilCommands(coil);
        const channels = getToMainIPCPerCoil(coil);
        this.addDelayedListener(channels.sliders.setOntimeAbsolute, (ot) => this.setAbsoluteOntime(ot));
        this.addDelayedListener(channels.sliders.setDutyFraction, (fraction) => this.setDutyFraction(fraction));
        this.addDelayedListener(channels.sliders.setVolumeFraction, (vol) => this.setVolume(vol));
        this.addDelayedListener(channels.sliders.setBPS, (bps) => this.setBPS(bps));
        this.addDelayedListener(channels.sliders.setBurstOntime, (bon) => this.setBurstOntime(bon));
        this.addDelayedListener(channels.sliders.setBurstOfftime, (boff) => this.setBurstOfftime(boff));
    }

    /** Sends the latest value of each slider that changed since the last call */
    public sendWaiting() {
        for (const setter of this.delayedCommands.values()) {
            setter();
        }
        this.delayedCommands.clear();
    }

    /**
     * Sends the waiting slider changes and the ontime now. Before "tr start": the TR buttons set the master to 0 just
     * before starting, and with the 100 ms batching TR briefly ran with the old ontime.
     */
    public async flushNow() {
        const setters = [...this.delayedCommands.values()];
        this.delayedCommands.clear();
        for (const setter of setters) {
            await setter();
        }
        await this.commands.setOntime(this.state.ontime);
    }

    public get bps() {
        return this.state.bps;
    }

    public get ontime() {
        return this.state.ontime;
    }

    public get maxOntime() {
        return this.state.maxOntime;
    }

    public get burstOntime() {
        return this.state.burstOntime;
    }

    public get burstOfftime() {
        return this.state.burstOfftime;
    }

    // TR mode: the coil's own ontime fader in µs (0..maxOntime)
    public get ontimeAbs() {
        return this.state.ontimeAbs;
    }

    public get dutyFraction() {
        return this.state.dutyFraction;
    }

    public get maxDutyPercent() {
        return this.state.maxDutyPercent;
    }

    /** Duty from the control surface: sent with the next slider batch, like the on-screen fader */
    public queueDutyFraction(fraction: number) {
        const value = Math.max(0, Math.min(1, fraction));
        // Right away, so that the next encoder step builds on it
        this.state.dutyFraction = value;
        const key = getToMainIPCPerCoil(this.coil).sliders.setDutyFraction.channel;
        this.delayedCommands.set(key, () => this.setDutyFraction(value));
    }

    /**
     * TR ontime of this coil from the control surface, in µs: clamped to 0..the coil's max ontime like the on-screen
     * fader, and sent with the next slider batch
     */
    public queueOntimeAbs(us: number) {
        const value = Math.round(Math.max(0, Math.min(this.state.maxOntime, us)));
        // Right away, so that the surface shows it and the next move builds on it
        this.state.ontimeAbs = value;
        const key = getToMainIPCPerCoil(this.coil).sliders.setOntimeAbsolute.channel;
        this.delayedCommands.set(key, () => this.setAbsoluteOntime(value));
    }

    public async setAbsoluteOntime(val: number) {
        this.state.ontimeAbs = val;
        await this.commands.setOntime(this.state.ontime);
        this.sendSliderSync();
    }

    public async setDutyFraction(fraction: number) {
        this.state.dutyFraction = Math.max(0, Math.min(1, fraction));
        await this.commands.setOntime(this.state.ontime);
        this.sendSliderSync();
    }

    /** max_tr_duty of the coil in %, from its configuration (only used to show the duty in %) */
    public setMaxDutyPercent(percent: number) {
        if (Number.isFinite(percent) && percent > 0 && percent !== this.state.maxDutyPercent) {
            this.state.maxDutyPercent = percent;
            this.sendSliderSync();
        }
    }

    public async setVolume(volumeFraction: number) {
        this.state.volumeFraction = volumeFraction;
        getMixer().updateVolume({}, {volumePercent: volumeFraction * 100}, false);
        this.sendSliderSync();
    }

    public async setBPS(val: number) {
        this.state.bps = val;
        await this.commands.setBPS(val);
        this.sendSliderSync();
    }

    public async setBurstOntime(val: number) {
        this.state.burstOntime = val;
        await this.commands.setBurstOntime(val);
        this.sendSliderSync();
    }

    public async setBurstOfftime(val: number) {
        this.state.burstOfftime = val;
        await this.commands.setBurstOfftime(val);
        this.sendSliderSync();
    }

    public setOnlyMaxOntimeSettable(allowed: boolean) {
        this.state.onlyMaxOntimeSettable = allowed;
        this.sendSliderSync();
    }

    public async resetOntimeOnConnect() {
        await this.setAbsoluteOntime(this.state.ontimeAbs);
    }

    /** Sends the current ontime again, e.g. after "kill set" set it to 0 on the UD3 */
    public async resendOntime() {
        await this.setAbsoluteOntime(this.state.ontimeAbs);
    }

    public async setSliderRanges(maxOntime: number, maxBPS: number) {
        const oldOntime = this.state.ontime;
        if (this.state.updateRanges(maxOntime, maxBPS)) {
            this.sendSliderSync();
        }
        // The UD3 also adjusts the ontime if it exceeds the new maximum, but with relative ontime we may want to
        // decrease to a lower level than the UD3 did
        if (oldOntime !== this.state.ontime) {
            await this.commands.setOntime(this.state.ontime);
        }
    }

    public sendSliderSync() {
        if (this.processIPC) {
            this.processIPC.send(
                getToRenderIPCPerCoil(this.coil).sliders.syncSettings,
                {...this.state, masterDuty, masterOntime, pw: this.state.ontime},
            );
        }
    }

    public reinitState(multicoil: boolean) {
        this.state = new SliderState();
        this.multicoil = multicoil;
        this.sendSliderSync();
    }

    public scheduleOntimeUpdate() {
        this.delayedCommands.set('ontimeUpdate', () => this.commands.setOntime(this.state.ontime));
    }

    private addDelayedListener(key: IPCToMainKey<number>, run: (value: number) => any) {
        this.processIPC.on(
            key, (value) => this.delayedCommands.set(key.channel, () => run(value)),
        );
    }
}

export function registerCommonSliderIPC(processIPC: MainIPC) {
    processIPC.distributeTo(IPC_CONSTANTS_TO_MAIN.sliders.setBPS, (c) => c.sliders.setBPS);
    processIPC.distributeTo(IPC_CONSTANTS_TO_MAIN.sliders.setBurstOfftime, (c) => c.sliders.setBurstOfftime);
    processIPC.distributeTo(IPC_CONSTANTS_TO_MAIN.sliders.setBurstOntime, (c) => c.sliders.setBurstOntime);
    processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.sliders.setMasterOntime, (val) => setMasterOntime(val));
    processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.sliders.setMasterDuty, (val) => setMasterDuty(val));
    processIPC.onAsync(IPC_CONSTANTS_TO_MAIN.sliders.setPlayMode, (mode) => setPlayMode(mode));
}
