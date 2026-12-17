import * as fs from "fs";
import * as path from "path";
import {pathToFileURL} from "url";
import {FullVMSData, KnownValue} from "../../../common/vms/VMS";
import {buildVMSMessages} from "../../../common/vms/VMSWireFormat";

/*
 * Plays VMS presets on the PC with the UD3 firmware's own MIDI -> VMS -> signal generator code, compiled to
 * WebAssembly (ud3synth/, assets/ud3synth/). The coils are not involved.
 */

const ASSET_DIR = path.join(__dirname, '..', '..', '..', '..', 'assets', 'ud3synth');
export const WASM_PATH = path.join(ASSET_DIR, 'ud3synth.wasm');
const WORKLET_PATH = path.join(ASSET_DIR, 'ud3synth-worklet.js');
// Output level of the rendered pulse train
const OUTPUT_GAIN = 1 / 400;

export interface PreviewState {
    // VMS blocks running right now (IDs as in the map; 0xffff = built-in default block)
    blocks: number[];
    voiceOn: boolean;
    // Output level since the last state, 0..1 on a dB scale (for the level meters of coils in preview)
    audioLevel?: number;
    // Duty cycle of the pulses since the last state, in % (what the coil would fire); undefined with older engines
    dutyPercent?: number;
    // Values of the sounding voice in VOICE_VALUE_ORDER (firmware factors, 1e6 = 1.0); undefined if none sounds
    values?: number[];
}

/** Order of PreviewState.values (ud3synth_voice_values) */
export const VOICE_VALUE_ORDER = [
    KnownValue.onTime, KnownValue.volume, KnownValue.frequency, KnownValue.noise, KnownValue.circ1, KnownValue.circ2,
    KnownValue.circ3, KnownValue.circ4, KnownValue.HyperVoice_Count, KnownValue.HyperVoice_Volume,
    KnownValue.HyperVoice_Phase,
];

export type PreviewListener = (state: PreviewState) => any;

export function isPreviewAvailable() {
    return fs.existsSync(WASM_PATH);
}

// Contexts that already loaded the worklet module
const contextsWithWorklet = new WeakMap<AudioContext, Promise<void>>();

/** Several engines (e.g. one twin per coil) can share one AudioContext and one output node */
export interface SharedOutput {
    context: AudioContext;
    destination: AudioNode;
}

/*
 * Mapping from the page clock (performance.now()) to the audio clock. AudioContext.currentTime only advances in steps
 * of the audio callback (about 10 ms on Windows), so "currentTime + delta" would wobble by a step. Right after a step,
 * currentTime - performance.now() is largest and closest to the truth: the offset follows that maximum, and falls back
 * slowly so drift between the clocks is followed too.
 */
const clockOffsets = new WeakMap<BaseAudioContext, {offset: number, at: number, resetAt?: number}>();
const OFFSET_DECAY_PER_S = 0.002;
// A sample this far below the tracked offset isn't the step of the audio callback (about 10 ms): the audio clock stood
// still while the page clock went on (output suspended after a long pause, audio device trouble). Then the mapping
// jumps to the sample and follows falling samples quickly for a while (the clock may still be standing), then it
// tracks the maximum again. Following such a jump with the slow decay took over an hour for 10 s, and everything
// played that much late
const OFFSET_JUMP_S = 0.03;
const OFFSET_SETTLE_S = 0.5;
const OFFSET_FAST_DECAY_PER_S = 1;
// Audio times an engine remembers per Date.now() time (see audioTimeOf); the messages of one moment come right after
// each other, so a few are enough
const REMEMBERED_TIMES = 64;

function audioClockOffset(context: BaseAudioContext) {
    const now = performance.now() / 1000;
    const sample = context.currentTime - now;
    const known = clockOffsets.get(context);
    if (!known) {
        // Sample often, so the maximum is found quickly
        const timer = window.setInterval(() => context.state === 'closed' ? window.clearInterval(timer) :
            audioClockOffset(context), 3);
    }
    let offset = sample;
    let resetAt = known?.resetAt;
    if (known) {
        const settling = resetAt !== undefined && now - resetAt < OFFSET_SETTLE_S;
        const decay = settling ? OFFSET_FAST_DECAY_PER_S : OFFSET_DECAY_PER_S;
        const decayed = known.offset - (now - known.at) * decay;
        if (sample < decayed - OFFSET_JUMP_S) {
            resetAt = now;
        } else {
            offset = Math.max(sample, decayed);
        }
    }
    clockOffsets.set(context, {at: now, offset, resetAt});
    return offset;
}

export class PreviewEngine {
    /**
     * A new simulated UD3. With a shared output it plays into that output and close() leaves the context open;
     * otherwise it gets its own AudioContext.
     */
    /**
     * @param stereo place the coil left/right with setStereoPosition (constant-power panning). Without it the mono
     * output plays on both speakers at full level.
     */
    public static async create(shared?: SharedOutput, stereo = false): Promise<PreviewEngine> {
        if (!isPreviewAvailable()) {
            throw new Error('The preview engine is not built yet (assets/ud3synth/ud3synth.wasm is missing). ' +
                'Build it with "npm run build-preview".');
        }
        const context = shared?.context || new AudioContext({latencyHint: 'interactive'});
        if (!contextsWithWorklet.has(context)) {
            contextsWithWorklet.set(context, context.audioWorklet.addModule(pathToFileURL(WORKLET_PATH).href));
        }
        await contextsWithWorklet.get(context);
        // Mono: one coil is one sound source. A StereoPannerNode pans a mono input with constant power (a stereo input
        // with two equal channels would get twice as loud at the edges)
        const node = new AudioWorkletNode(context, 'ud3synth', {numberOfInputs: 0, outputChannelCount: [1]});
        const volume = context.createGain();
        const panner = stereo ? context.createStereoPanner() : undefined;
        node.connect(volume);
        (panner ? volume.connect(panner) : volume).connect(shared?.destination || context.destination);
        const engine = new PreviewEngine(context, node, volume, !shared, panner);
        const wasm = fs.readFileSync(WASM_PATH);
        await new Promise<void>((resolve, reject) => {
            engine.onReady = resolve;
            engine.onError = reject;
            node.port.postMessage({type: 'init', wasm: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.length)});
        });
        // Errors from here on: the engine stopped working (onFailure)
        engine.onError = undefined;
        node.port.postMessage({type: 'gain', value: OUTPUT_GAIN});
        return engine;
    }

    private readonly context: AudioContext;
    private readonly node: AudioWorkletNode;
    private readonly volume: GainNode;
    private readonly ownsContext: boolean;
    private readonly panner?: StereoPannerNode;
    private readonly listeners = new Set<PreviewListener>();
    // Audio time given to recent Date.now() times, oldest first (audioTimeOf)
    private readonly rememberedTimes = new Map<number, number>();
    private onReady: () => any;
    private onError: (e: Error) => any;
    public alarms: string[] = [];
    // The audio thread stopped (an exception in the worklet, e.g. a trap in the firmware code): it stays silent
    public onFailure?: (reason: string) => any;

    private constructor(context: AudioContext, node: AudioWorkletNode, volume: GainNode, ownsContext: boolean,
                        panner?: StereoPannerNode) {
        this.context = context;
        this.node = node;
        this.volume = volume;
        this.ownsContext = ownsContext;
        this.panner = panner;
        node.onprocessorerror = () => this.onFailure?.('the audio thread stopped with an error');
        node.port.onmessage = (event) => {
            const message = event.data;
            switch (message.type) {
                case 'ready':
                    this.onReady?.();
                    break;
                case 'error':
                    if (this.onError) {
                        this.onError(new Error(message.message));
                    } else {
                        this.onFailure?.(message.message);
                    }
                    break;
                case 'state':
                    this.listeners.forEach((l) => l({audioLevel: message.audioLevel, blocks: message.blocks,
                        dutyPercent: message.dutyPercent, values: message.values, voiceOn: message.voiceOn}));
                    break;
                case 'alarm':
                    this.alarms.push(message.message);
                    console.warn('UD3 preview alarm:', message.message, message.value);
                    break;
                case 'log':
                    console.log('UD3 preview:', message.text);
                    break;
            }
        };
    }

    /** Uploads the presets exactly like Teslaterm uploads them to a coil */
    public loadPrograms(programs: FullVMSData) {
        const frames = buildVMSMessages(programs).map((b) => new Uint8Array(b));
        this.node.port.postMessage({frames, type: 'vms'});
    }

    /** Uploads a map given as MIN_ID_VMS frame payloads */
    public loadFrames(frames: number[][]) {
        this.node.port.postMessage({frames: frames.map((f) => new Uint8Array(f)), type: 'vms'});
    }

    public midi(...bytes: number[]) {
        this.node.port.postMessage({bytes, type: 'midi'});
    }

    /**
     * MIDI bytes that play at `atMs` (Date.now() time) on the audio clock. Messages sent with times keep their exact
     * spacing even if they arrive unevenly; a time in the past plays at once.
     */
    public midiAt(bytes: number[], atMs: number) {
        this.node.port.postMessage({bytes, time: this.audioTimeOf(atMs), type: 'midi'});
    }

    /**
     * Audio clock time (seconds) of a Date.now() time. Messages for the same moment get the same audio time, so they
     * play in the order they were sent: the mapping can move between two messages (each arrives on its own, and right
     * after the audio clock jumped it follows the clock's 10 ms steps for a while). "Note off, note on" of a repeated
     * note then came out as "on, off" and the note stayed silent.
     */
    public audioTimeOf(atMs: number) {
        const known = this.rememberedTimes.get(atMs);
        if (known !== undefined) {
            return known;
        }
        const time = audioClockOffset(this.context) + (atMs - performance.timeOrigin) / 1000;
        this.rememberedTimes.set(atMs, time);
        if (this.rememberedTimes.size > REMEMBERED_TIMES) {
            this.rememberedTimes.delete(this.rememberedTimes.keys().next().value);
        }
        return time;
    }

    /** A terminal command as Teslaterm sends it to a coil ("set pw 120", "tr start", "kill set", ...) */
    public command(line: string) {
        this.node.port.postMessage({line, type: 'command'});
    }

    /** A MIN_ID_SID payload (SID commands) */
    public sidPayload(bytes: number[]) {
        this.node.port.postMessage({bytes, type: 'sidPayload'});
    }

    /** One SID frame (25 register bytes) that plays `delayMs` from now */
    public sidFrame(registers: number[], delayMs: number) {
        this.node.port.postMessage({delayMs, registers, type: 'sidFrame'});
    }

    /** MIN_ID_SYNTH: switches the synth like on a coil (Teslaterm's SynthType values) */
    public synth(command: number) {
        this.node.port.postMessage({command, type: 'synth'});
    }

    public programChange(program: number, channel = 0) {
        this.midi(0xC0 | channel, program & 0x7f);
    }

    public noteOn(note: number, velocity = 100, channel = 0) {
        void this.context.resume();
        this.midi(0x90 | channel, note, velocity);
    }

    public noteOff(note: number, channel = 0) {
        this.midi(0x80 | channel, note, 0);
    }

    /** One SID frame (25 register bytes) that plays at a Date.now() time */
    public sidFrameAt(registers: number[], atMs: number) {
        this.node.port.postMessage({delayMs: 0, registers, time: this.audioTimeOf(atMs), type: 'sidFrame'});
    }

    /**
     * MIDI panic: the UD3 treats CC 120/121/123 the same (MidiProcessor.c) and stops every note at once, without its
     * release blocks
     */
    public panic(channel = 0) {
        // Also drops notes that are scheduled for later
        this.node.port.postMessage({type: 'clearTimed'});
        this.midi(0xB0 | channel, 123, 0);
    }

    /** Note on (velocity > 0) or off at a Date.now() time */
    public noteAt(note: number, on: boolean, atMs: number, channel = 0) {
        void this.context.resume();
        this.midiAt(on ? [0x90 | channel, note, 100] : [0x80 | channel, note, 0], atMs);
    }

    /** Ontime of the simulated coil in µs (param "pw") */
    public setOntime(microseconds: number) {
        this.node.port.postMessage({type: 'ontime', value: microseconds});
    }

    /** Output volume on the PC, 0..1 */
    public setOutputVolume(volume: number) {
        this.volume.gain.value = volume;
    }

    /** Where the coil stands, 0 (left) .. 127 (right), like its stereo position setting */
    public setStereoPosition(position: number) {
        if (this.panner) {
            this.panner.pan.value = Math.max(-1, Math.min(1, (position - 64) / 63.5));
        }
    }

    public subscribe(listener: PreviewListener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    public async close() {
        this.node.disconnect();
        this.volume.disconnect();
        this.panner?.disconnect();
        if (this.ownsContext) {
            await this.context.close();
        }
    }
}
