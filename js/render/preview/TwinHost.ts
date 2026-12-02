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
    closed: boolean;
}

const PC_VOLUME_KEY = 'tt-preview-pc-volume';
// SID frames for a twin play this much later than on a coil, so jitter on the way to the audio thread doesn't reorder them
const SID_EXTRA_DELAY_MS = 60;
// MIDI for the twins plays this much after its time stamp: enough for the way from the main process (timer, IPC) to
// the audio thread, so the notes come out evenly spaced
const TWIN_LATENCY_MS = 60;
// The twins' emulated coil levels go to the main process (level meters) at most this often
const LEVEL_SEND_MS = 50;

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
    // Emulated coil level per twin (highest since the last send) and what was sent last
    private readonly levels = new Map<CoilID, number>();
    private sentLevels = '';
    private levelTimer?: ReturnType<typeof setTimeout>;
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
        }
        return this.output;
    }

    private handle(message: TwinMessage) {
        const coil = message.coil;
        if (message.type === 'create') {
            this.close(coil);
            if (!this.state.available) {
                this.update({error: 'The preview engine is not built yet (assets/ud3synth/ud3synth.wasm is missing)'});
                return;
            }
            const entry: TwinEntry = {closed: false, queue: []};
            this.twins.set(coil, entry);
            const output = this.getOutput();
            PreviewEngine.create(output, true)
                .then((engine) => {
                    if (entry.closed) {
                        engine.close().catch(() => undefined);
                        return;
                    }
                    entry.engine = engine;
                    engine.subscribe((s) => {
                        this.setSounding(coil, s.voiceOn);
                        this.addLevel(coil, s.pulseLevel ?? 0);
                    });
                    entry.queue.forEach((m) => this.apply(engine, m));
                    entry.queue = [];
                    output.context.resume().catch(() => undefined);
                })
                .catch((e) => {
                    console.error('Starting the preview of coil', coil, e);
                    this.update({error: String(e?.message || e)});
                });
        } else if (message.type === 'destroy') {
            this.close(coil);
        } else {
            const entry = this.twins.get(coil);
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
        // Silent twins: sent once
        if (asString !== this.sentLevels) {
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
