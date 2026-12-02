import {useSyncExternalStore} from "react";
import {CoilID} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {PreviewSyncState, TwinMessage} from "../../common/PreviewTypes";
import {processIPC} from "../ipc/IPCProvider";
import {isPreviewAvailable, PreviewEngine, SharedOutput} from "../vms/preview/PreviewEngine";

/*
 * Runs the simulated twins of the coils (one UD3 firmware synth per coil, see PreviewEngine) for the PC preview. The
 * main process decides what each twin gets (main/preview/PreviewRouter.ts); this only plays it.
 */

export interface PreviewUIState {
    sync: PreviewSyncState;
    // Twins with a note playing right now
    sounding: CoilID[];
    // False if ud3synth.wasm isn't built
    available: boolean;
    // Last problem starting a twin
    error?: string;
    // Output volume on the PC, 0..1
    pcVolume: number;
}

interface TwinEntry {
    engine?: PreviewEngine;
    // Messages that arrived while the engine was starting
    queue: TwinMessage[];
    // The settings sent so far (latest per kind), to set up a new engine the same way if one has to be rebuilt
    setup: Map<string, TwinMessage>;
    // When it was rebuilt, to give up on an engine that keeps failing
    rebuilds: number[];
    closed: boolean;
}

const PC_VOLUME_KEY = 'tt-preview-pc-volume';
// SID frames for a twin play this much later than on a coil, so jitter on the way to the audio thread doesn't reorder them
const SID_EXTRA_DELAY_MS = 60;
// MIDI for the twins plays this much after its time stamp: enough for the way from the main process (timer, IPC) to
// the audio thread, so the notes come out evenly spaced
const TWIN_LATENCY_MS = 60;
// The twins' audio levels go to the main process (level meters) at most this often
const LEVEL_SEND_MS = 50;
// A twin's duty cycle is the average over this many engine states (about 21 ms each: about a third of a second, like
// the averaging of the coils' meters)
const DUTY_STATES = 16;
// Watchdog of the audio output: a suspended context is resumed, one whose clock stands still is built anew
const WATCHDOG_MS = 2000;
// A twin that failed this often within a minute is not rebuilt again
const MAX_REBUILDS_PER_MINUTE = 3;

/** Which setting a message sets (the latest per key is kept), or undefined for streamed data (notes, SID frames) */
function setupKey(message: TwinMessage): string | undefined {
    switch (message.type) {
        case 'command': {
            const words = message.line.trim().split(/\s+/);
            return 'command:' + (words[0] === 'set' ? words.slice(0, 2).join(' ') : words[0]);
        }
        case 'sidPayload':
            return 'sidPayload:' + message.bytes[0];
        case 'synth':
        case 'vms':
        case 'stereo':
            return message.type;
        default:
            return undefined;
    }
}

function loadPcVolume() {
    try {
        const stored = Number.parseFloat(localStorage.getItem(PC_VOLUME_KEY));
        return Number.isFinite(stored) ? Math.max(0, Math.min(1, stored)) : 0.8;
    } catch (e) {
        return 0.8;
    }
}

class TwinHost {
    private output?: SharedOutput & {gain: GainNode};
    private readonly twins = new Map<CoilID, TwinEntry>();
    private readonly listeners = new Set<() => any>();
    // Audio output level per twin (highest since the last send) and what was sent last
    private readonly levels = new Map<CoilID, number>();
    private sentLevels = '';
    private levelTimer?: ReturnType<typeof setTimeout>;
    // Per twin: the duty cycles of the last engine states, and the average shown (0.1 % steps)
    private readonly dutyHistory = new Map<CoilID, number[]>();
    private readonly duties = new Map<CoilID, number>();
    private readonly dutyListeners = new Set<() => any>();
    private watchdog?: ReturnType<typeof setInterval>;
    private lastAudioTime = -1;
    private state: PreviewUIState = {
        available: isPreviewAvailable(),
        pcVolume: loadPcVolume(),
        sounding: [],
        sync: {cached: {}, coils: [], listen: [], simulated: [], trCoils: []},
    };

    public start() {
        processIPC.on(IPC_CONSTANTS_TO_RENDERER.preview.twin, (message) => this.handle(message));
        processIPC.on(IPC_CONSTANTS_TO_RENDERER.preview.state, (sync) => this.update({sync}));
    }

    public getState = () => this.state;

    public subscribe = (listener: () => any) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    public setPcVolume(volume: number) {
        const pcVolume = Math.max(0, Math.min(1, volume));
        if (this.output) {
            this.output.gain.gain.value = pcVolume;
        }
        try {
            localStorage.setItem(PC_VOLUME_KEY, String(pcVolume));
        } catch (e) {
            // Only a convenience
        }
        this.update({pcVolume});
    }

    private update(patch: Partial<PreviewUIState>) {
        this.state = {...this.state, ...patch};
        this.listeners.forEach((l) => l());
    }

    private getOutput() {
        if (!this.output) {
            const context = new AudioContext({latencyHint: 'interactive'});
            const gain = context.createGain();
            gain.gain.value = this.state.pcVolume;
            gain.connect(context.destination);
            this.output = {context, destination: gain, gain};
            this.lastAudioTime = -1;
        }
        if (!this.watchdog) {
            this.watchdog = setInterval(() => this.checkOutput(), WATCHDOG_MS);
        }
        return this.output;
    }

    /** Keeps the audio output going: resumes it, or builds it anew if its clock stopped (audio device trouble) */
    private checkOutput() {
        const output = this.output;
        if (!output || this.twins.size === 0) {
            return;
        }
        const context = output.context;
        if (context.state === 'closed') {
            this.rebuildAll('the audio output was closed');
        } else if (context.state !== 'running') {
            context.resume().catch(() => undefined);
            this.lastAudioTime = -1;
        } else if (context.currentTime === this.lastAudioTime) {
            this.rebuildAll('the audio clock stopped');
        } else {
            this.lastAudioTime = context.currentTime;
        }
    }

    /** A new audio output with new engines for every twin, set up like the old ones */
    private rebuildAll(reason: string) {
        console.warn('Preview: rebuilding the audio output,', reason);
        const old = this.output;
        this.output = undefined;
        for (const entry of this.twins.values()) {
            entry.engine = undefined;
        }
        old?.context.close().catch(() => undefined);
        for (const [coil, entry] of this.twins) {
            this.startEngine(coil, entry, true);
        }
    }

    /** One twin's engine failed: a new one, set up like the old one */
    private rebuildTwin(coil: CoilID, entry: TwinEntry, reason: string) {
        if (entry.closed || this.twins.get(coil) !== entry) {
            return;
        }
        const now = Date.now();
        entry.rebuilds = entry.rebuilds.filter((t) => now - t < 60_000);
        if (entry.rebuilds.length >= MAX_REBUILDS_PER_MINUTE) {
            console.error('Preview of coil', coil, 'keeps failing, not rebuilt again:', reason);
            this.update({error: `The preview of a coil stopped: ${reason}`});
            return;
        }
        entry.rebuilds.push(now);
        console.warn('Preview of coil', coil, 'failed (' + reason + '), rebuilding it');
        entry.engine?.close().catch(() => undefined);
        entry.engine = undefined;
        this.startEngine(coil, entry, true);
    }

    /** Starts a twin's engine; then the waiting messages (or, for a rebuild, its settings) are applied */
    private startEngine(coil: CoilID, entry: TwinEntry, rebuild: boolean) {
        const output = this.getOutput();
        PreviewEngine.create(output, true)
            .then((engine) => {
                if (entry.closed || this.twins.get(coil) !== entry) {
                    engine.close().catch(() => undefined);
                    return;
                }
                entry.engine = engine;
                engine.onFailure = (reason) => this.rebuildTwin(coil, entry, reason);
                engine.subscribe((s) => {
                    this.setSounding(coil, s.voiceOn);
                    this.addLevel(coil, s.audioLevel ?? 0);
                    if (s.dutyPercent !== undefined) {
                        this.addDuty(coil, s.dutyPercent);
                    }
                });
                if (rebuild) {
                    entry.setup.forEach((m) => this.apply(engine, m));
                }
                entry.queue.forEach((m) => this.apply(engine, m));
                entry.queue = [];
                output.context.resume().catch(() => undefined);
            })
            .catch((e) => {
                console.error('Starting the preview of coil', coil, e);
                this.update({error: String(e?.message || e)});
            });
    }

    private handle(message: TwinMessage) {
        const coil = message.coil;
        if (message.type === 'create') {
            this.close(coil);
            if (!this.state.available) {
                this.update({error: 'The preview engine is not built yet (assets/ud3synth/ud3synth.wasm is missing)'});
                return;
            }
            const entry: TwinEntry = {closed: false, queue: [], rebuilds: [], setup: new Map()};
            this.twins.set(coil, entry);
            this.startEngine(coil, entry, false);
        } else if (message.type === 'destroy') {
            this.close(coil);
        } else {
            const entry = this.twins.get(coil);
            const key = setupKey(message);
            if (entry && key !== undefined) {
                // Latest per kind, at the end (the order of the settings stays)
                entry.setup.delete(key);
                entry.setup.set(key, message);
            }
            if (entry?.engine) {
                this.apply(entry.engine, message);
            } else if (entry) {
                entry.queue.push(message);
            }
        }
    }

    private apply(engine: PreviewEngine, message: TwinMessage) {
        switch (message.type) {
            case 'midi':
                if (message.at !== undefined) {
                    engine.midiAt(message.bytes, message.at + TWIN_LATENCY_MS);
                } else {
                    engine.midi(...message.bytes);
                }
                break;
            case 'command':
                engine.command(message.line);
                break;
            case 'synth':
                engine.synth(message.command);
                break;
            case 'vms':
                engine.loadFrames(message.frames);
                break;
            case 'sid':
                // PC time in µs; the frames come a little ahead of time, the extra delay absorbs the jitter of the way
                // from the main process to the audio thread
                engine.sidFrameAt(message.registers, message.time / 1000 + SID_EXTRA_DELAY_MS);
                break;
            case 'sidPayload':
                engine.sidPayload(message.bytes);
                break;
            case 'stereo':
                engine.setStereoPosition(message.position);
                break;
        }
    }

    private addLevel(coil: CoilID, level: number) {
        this.levels.set(coil, Math.max(level, this.levels.get(coil) ?? 0));
        if (!this.levelTimer) {
            this.levelTimer = setTimeout(() => this.sendLevels(), LEVEL_SEND_MS);
        }
    }

    private sendLevels() {
        this.levelTimer = undefined;
        const levels = [...this.levels.entries()].map(([c, l]): [CoilID, number] => [c, Math.round(l * 100) / 100]);
        this.levels.clear();
        const asString = JSON.stringify(levels);
        // Silent twins: sent once. A sounding twin is sent every time, also with the same level (a held note): the
        // main process takes a level it hasn't heard of for a while as silence
        if (asString !== this.sentLevels || levels.some(([, level]) => level > 0)) {
            this.sentLevels = asString;
            processIPC.send(IPC_CONSTANTS_TO_MAIN.preview.twinLevels, levels);
        }
    }

    private close(coil: CoilID) {
        const entry = this.twins.get(coil);
        if (entry) {
            entry.closed = true;
            entry.engine?.close().catch(() => undefined);
            this.twins.delete(coil);
        }
        this.setSounding(coil, false);
        this.dutyHistory.delete(coil);
        if (this.duties.delete(coil)) {
            this.dutyListeners.forEach((l) => l());
        }
    }

    /** A twin's duty cycle in %, averaged over about a third of a second; undefined without a twin */
    public getDuty = (coil: CoilID) => this.duties.get(coil);

    public subscribeDuty = (listener: () => any) => {
        this.dutyListeners.add(listener);
        return () => {
            this.dutyListeners.delete(listener);
        };
    };

    private addDuty(coil: CoilID, percent: number) {
        const history = this.dutyHistory.get(coil) ?? [];
        history.push(percent);
        if (history.length > DUTY_STATES) {
            history.shift();
        }
        this.dutyHistory.set(coil, history);
        const average = Math.round(history.reduce((sum, d) => sum + d, 0) / history.length * 10) / 10;
        if (this.duties.get(coil) !== average) {
            this.duties.set(coil, average);
            this.dutyListeners.forEach((l) => l());
        }
    }

    private setSounding(coil: CoilID, on: boolean) {
        const has = this.state.sounding.includes(coil);
        if (on && !has) {
            this.update({sounding: [...this.state.sounding, coil]});
        } else if (!on && has) {
            this.update({sounding: this.state.sounding.filter((c) => c !== coil)});
        }
    }
}

export const twinHost = new TwinHost();

/** Preview state for React components */
export function usePreview(): PreviewUIState {
    return useSyncExternalStore(twinHost.subscribe, twinHost.getState);
}

/** The duty cycle (%) a coil's twin fires at, from the pulses of its preview; undefined without a twin */
export function useTwinDuty(coil: CoilID): number | undefined {
    return useSyncExternalStore(twinHost.subscribeDuty, () => twinHost.getDuty(coil));
}
