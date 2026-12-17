/*
 * AudioWorklet running the UD3 synth preview (ud3synth.wasm, built from the UD3 firmware sources by
 * ud3synth/build.js). Runs on the audio thread: every block of samples is rendered by the firmware code.
 *
 * Messages from the page:
 *   {type: 'init', wasm: ArrayBuffer}        load the module
 *   {type: 'vms', frames: Uint8Array[]}      clear the VMS memory and upload a map (MIN_ID_VMS frame payloads)
 *   {type: 'midi', bytes: number[]}          raw MIDI bytes (as in MIN_ID_MIDI frames)
 *   {type: 'ontime', value: µs}  {type: 'volume', value: 0..1}  {type: 'gain', value}
 *   {type: 'command', line: string}          terminal command ("set pw 120", "tr start", "kill set", "oneshot ...")
 *   {type: 'sidPayload', bytes}              MIN_ID_SID payload (SID commands: channel volumes, noise, hypervoice)
 *   {type: 'sidFrame', registers, delayMs}   one SID frame (25 register bytes) that plays delayMs from now
 *   {type: 'synth', command: number}         MIN_ID_SYNTH payload (SYNTH_CMD_MIDI 3, _SID 2, _OFF 4, _FLUSH 1)
 * Messages to the page:
 *   {type: 'ready'}  {type: 'error', message}
 *   {type: 'state', blocks: number[], voiceOn: boolean, timeMs, values?: number[], audioLevel: number,
 *    dutyPercent?: number}
 *     (values: see ud3synth_voice_values; audioLevel: mean magnitude of the output since the last state, 0..1;
 *     dutyPercent: ontime of the pulses since the last state per elapsed time, i.e. the duty cycle the coil would
 *     fire at; undefined with an engine build that doesn't count it)
 *   {type: 'alarm', message, value}  {type: 'log', text}
 */

const SCRATCH_INPUT = 0;      // input bytes for MIDI and VMS frames
const SCRATCH_BLOCKS = 3072;  // running block IDs (uint16)
const MAX_BLOCKS = 256;
const SCRATCH_VALUES = 3584;  // voice values (int32 x VOICE_VALUES)
const VOICE_VALUES = 11;
const MAX_VOL = 32767;
const STATE_INTERVAL_FRAMES = 1024;
// Level meter: the mean of the output's magnitude (its integral over time), linear. A coil's loudness comes from how much
// it fires (pulse length x rate), not from its peaks, so a low duty note shows low. Full scale at this mean (pulses
// of full height at 6.25 % duty).
const LEVEL_FULL_MEAN = 0.0625;
// No message is meant to play further ahead than this (normally about 60 ms): one that is (a clock mapping that went
// wrong, e.g. after the audio clock stood still) plays right away instead of seconds late
const MAX_AHEAD_S = 1;
// Timed messages less than this apart keep the order they arrived in. Each message's time is mapped from the page clock
// on its own (PreviewEngine.audioTimeOf), and that mapping moves by nanoseconds between two messages: "note off, note on"
// of a repeated note at the same song time came out the other way round about 9 times in 10, and the note-off then
// ended the new note at once. The engine runs in 1 ms steps, so this doesn't change any timing. (Messages for the same
// moment now get the same time anyway, see audioTimeOf; right after a jump of the audio clock the mapping moved by up to
// 10 ms between two messages, more than this tolerance.)
const ORDER_TOLERANCE_S = 0.001;

function makeWasi(state) {
    let lineBuffer = '';
    const view = () => new DataView(state.memory.buffer);
    const impl = {
        fd_write(fd, iovs, iovsLength, writtenPtr) {
            const dv = view();
            let written = 0;
            for (let i = 0; i < iovsLength; ++i) {
                const ptr = dv.getUint32(iovs + i * 8, true);
                const length = dv.getUint32(iovs + i * 8 + 4, true);
                const bytes = new Uint8Array(state.memory.buffer, ptr, length);
                for (const b of bytes) {
                    if (b === 10) {
                        state.port.postMessage({type: 'log', text: lineBuffer});
                        lineBuffer = '';
                    } else {
                        lineBuffer += String.fromCharCode(b);
                    }
                }
                written += length;
            }
            dv.setUint32(writtenPtr, written, true);
            return 0;
        },
        proc_exit(code) {
            throw new Error('ud3synth exited with code ' + code);
        },
        clock_time_get(id, precision, outPtr) {
            view().setBigUint64(outPtr, BigInt(Math.round(currentTime * 1e9)), true);
            return 0;
        },
        random_get(ptr, length) {
            const bytes = new Uint8Array(state.memory.buffer, ptr, length);
            for (let i = 0; i < length; ++i) {
                bytes[i] = Math.floor(Math.random() * 256);
            }
            return 0;
        },
        environ_sizes_get(countPtr, sizePtr) {
            view().setUint32(countPtr, 0, true);
            view().setUint32(sizePtr, 0, true);
            return 0;
        },
        environ_get() {
            return 0;
        },
        args_sizes_get(countPtr, sizePtr) {
            view().setUint32(countPtr, 0, true);
            view().setUint32(sizePtr, 0, true);
            return 0;
        },
        args_get() {
            return 0;
        },
    };
    // Everything else (files: the simulator's flash.data/eeprom.txt) fails with EBADF, like a missing file
    return new Proxy(impl, {get: (target, name) => target[name] || (() => 8)});
}

class UD3SynthProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.exports = undefined;
        this.pending = [];
        // Messages with a `time` (audio clock, seconds), sorted: applied at that sample instead of at arrival, so the
        // jitter of the way from the main process doesn't reach the timing of the notes
        this.timed = [];
        this.framesSinceState = 0;
        this.levelSum = 0;
        this.levelFrames = 0;
        this.alarmsSeen = 0;
        this.port.onmessage = (event) => this.onMessage(event.data);
    }

    async load(wasm) {
        try {
            const state = {memory: undefined, port: this.port};
            const {instance} = await WebAssembly.instantiate(wasm, {wasi_snapshot_preview1: makeWasi(state)});
            state.memory = instance.exports.memory;
            if (instance.exports._initialize) {
                instance.exports._initialize();
            }
            this.memory = instance.exports.memory;
            this.exports = instance.exports;
            this.exports.ud3synth_init(sampleRate);
            this.scratch = this.exports.ud3synth_scratch();
            this.output = this.exports.ud3synth_output();
            this.reportAlarms();
            for (const message of this.pending) {
                this.apply(message);
            }
            this.pending = [];
            this.port.postMessage({type: 'ready'});
        } catch (e) {
            this.port.postMessage({type: 'error', message: String(e && e.message || e)});
        }
    }

    onMessage(message) {
        if (message.type === 'init') {
            this.load(message.wasm);
        } else if (message.type === 'clearTimed') {
            this.timed = [];
        } else if (message.type === 'debugTiming') {
            // Diagnostics: report the audio time at which each note-on is applied
            this.debugTiming = !!message.on;
        } else if (!this.exports) {
            this.pending.push(message);
        } else if (typeof message.time === 'number' && message.time > currentTime + MAX_AHEAD_S) {
            // Far too far ahead: everything waiting goes first (keeps the order), then this one
            this.flushTimed();
            this.apply(message);
        } else if (typeof message.time === 'number' && (message.time > currentTime || this.timed.length > 0)) {
            // Insert after every message with the same or an earlier time (within ORDER_TOLERANCE_S), so the order is
            // kept. Also a message that is already due goes behind ones still waiting that arrived before it
            let i = this.timed.length;
            while (i > 0 && this.timed[i - 1].time > message.time + ORDER_TOLERANCE_S) {
                --i;
            }
            this.timed.splice(i, 0, message);
        } else {
            this.apply(message);
        }
    }

    /** Applies every waiting timed message now */
    flushTimed() {
        const waiting = this.timed;
        this.timed = [];
        waiting.forEach((m) => this.apply(m));
    }

    writeScratch(bytes) {
        new Uint8Array(this.memory.buffer, this.scratch + SCRATCH_INPUT, bytes.length).set(bytes);
    }

    apply(message) {
        const ex = this.exports;
        switch (message.type) {
            case 'vms':
                ex.ud3synth_vms_clear();
                for (const frame of message.frames) {
                    this.writeScratch(frame);
                    ex.ud3synth_vms(this.scratch + SCRATCH_INPUT, frame.length);
                }
                this.reportAlarms();
                break;
            case 'midi':
                this.writeScratch(message.bytes);
                ex.ud3synth_midi_bytes(this.scratch + SCRATCH_INPUT, message.bytes.length);
                break;
            case 'ontime':
                ex.ud3synth_set_ontime(Math.round(message.value));
                break;
            case 'volume':
                ex.ud3synth_set_volume(Math.round(Math.max(0, Math.min(1, message.value)) * MAX_VOL));
                break;
            case 'gain':
                ex.ud3synth_set_gain(message.value);
                break;
            case 'command': {
                const bytes = Array.from(String(message.line).slice(0, 120), (c) => c.charCodeAt(0) & 0x7f);
                bytes.push(0);
                this.writeScratch(bytes);
                ex.ud3synth_command(this.scratch + SCRATCH_INPUT);
                this.reportAlarms();
                break;
            }
            case 'synth':
                ex.ud3synth_synth(message.command & 0xff);
                break;
            case 'sidPayload': {
                const bytes = Uint8Array.from(message.bytes);
                new Uint8Array(this.memory.buffer, this.scratch + SCRATCH_INPUT, bytes.length).set(bytes);
                ex.ud3synth_sid_payload(this.scratch + SCRATCH_INPUT, bytes.length);
                break;
            }
            case 'sidFrame': {
                const bytes = Uint8Array.from(message.registers);
                new Uint8Array(this.memory.buffer, this.scratch + SCRATCH_INPUT, bytes.length).set(bytes);
                ex.ud3synth_sid_frame(this.scratch + SCRATCH_INPUT, Math.max(0, Math.round(message.delayMs)));
                break;
            }
        }
    }

    /** The level since the last call: mean magnitude of the output relative to LEVEL_FULL_MEAN, as 0..1 */
    takeAudioLevel() {
        const mean = this.levelFrames > 0 ? this.levelSum / this.levelFrames : 0;
        this.levelSum = 0;
        this.levelFrames = 0;
        return Math.max(0, Math.min(1, mean / LEVEL_FULL_MEAN));
    }

    reportAlarms() {
        const ex = this.exports;
        const count = ex.ud3synth_alarm_count();
        for (; this.alarmsSeen < count; ++this.alarmsSeen) {
            const ptr = this.scratch + SCRATCH_INPUT;
            const value = ex.ud3synth_alarm(this.alarmsSeen, ptr, 256);
            const bytes = new Uint8Array(this.memory.buffer, ptr, 256);
            let text = '';
            for (let i = 0; i < bytes.length && bytes[i] !== 0; ++i) {
                text += String.fromCharCode(bytes[i]);
            }
            this.port.postMessage({type: 'alarm', message: text, value});
        }
    }

    process(inputs, outputs) {
        const channels = outputs[0];
        if (!this.exports || channels.length === 0) {
            return true;
        }
        const frames = channels[0].length;
        // Messages that wait far too long (queued before the clock mapping was corrected) play now
        if (this.timed.length > 0 && this.timed[0].time > currentTime + MAX_AHEAD_S) {
            this.flushTimed();
        }
        // Render up to each timed message, apply it, go on (the engine runs in 1 ms steps, so that is ms-accurate)
        let done = 0;
        while (done < frames) {
            const now = currentTime + done / sampleRate;
            while (this.timed.length > 0 && this.timed[0].time <= now) {
                const message = this.timed.shift();
                if (this.debugTiming && message.type === 'sidFrame') {
                    this.port.postMessage({type: 'log', text: 'sid-frame at ' + (now * 1000).toFixed(1)});
                }
                if (this.debugTiming && message.type === 'midi' && (message.bytes[0] & 0xf0) === 0x90 && message.bytes[2] > 0) {
                    this.port.postMessage({type: 'log', text: 'note-on at ' + (now * 1000).toFixed(1)});
                }
                this.apply(message);
            }
            let end = frames;
            if (this.timed.length > 0) {
                const at = Math.ceil((this.timed[0].time - currentTime) * sampleRate);
                if (at > done && at < frames) {
                    end = at;
                }
            }
            this.exports.ud3synth_render(this.output + done * 4, end - done);
            done = end;
        }
        const rendered = new Float32Array(this.memory.buffer, this.output, frames);
        for (const channel of channels) {
            channel.set(rendered);
        }
        for (let i = 0; i < frames; ++i) {
            this.levelSum += Math.abs(rendered[i]);
        }
        this.levelFrames += frames;
        this.framesSinceState += frames;
        if (this.framesSinceState >= STATE_INTERVAL_FRAMES) {
            // Duty cycle of the pulses the audio was made from, over the frames since the last state
            const ontimeUs = this.exports.ud3synth_take_ontime_us ? this.exports.ud3synth_take_ontime_us() : undefined;
            const elapsedUs = this.framesSinceState / sampleRate * 1e6;
            const dutyPercent = ontimeUs !== undefined && elapsedUs > 0 ? ontimeUs / elapsedUs * 100 : undefined;
            this.framesSinceState = 0;
            const count = this.exports.ud3synth_active_blocks(this.scratch + SCRATCH_BLOCKS, MAX_BLOCKS);
            const ids = Array.from(new Uint16Array(this.memory.buffer, this.scratch + SCRATCH_BLOCKS, count));
            // Older engine builds don't have the voice values
            const values = this.exports.ud3synth_voice_values &&
                this.exports.ud3synth_voice_values(this.scratch + SCRATCH_VALUES) ?
                Array.from({length: VOICE_VALUES}, (_, i) =>
                    new DataView(this.memory.buffer).getInt32(this.scratch + SCRATCH_VALUES + 4 * i, true)) : undefined;
            this.port.postMessage({
                blocks: ids,
                audioLevel: this.takeAudioLevel(),
                dutyPercent,
                values,
                timeMs: Number(this.exports.ud3synth_time_ms()),
                type: 'state',
                voiceOn: this.exports.ud3synth_any_voice_on() !== 0,
            });
            this.reportAlarms();
        }
        return true;
    }
}

registerProcessor('ud3synth', UD3SynthProcessor);
