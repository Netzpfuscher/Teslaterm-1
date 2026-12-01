import {AsyncLocalStorage} from "async_hooks";
import {MidiData, MidiEvent} from "midi-file";
import {TempoMap} from "./TempoMap";

/** Exact length of a MIDI file in ms, following all tempo changes */
export function computeMidiDurationMs(data: MidiData): number {
    return new TempoMap(data).durationMs;
}

interface TimedEvent {
    ms: number;
    event: MidiEvent;
}

// Events within this time of each other are sent together
const SCHEDULE_SLACK_MS = 1;

// While a song event is being played (also across the awaits on its way to the coils): when it should have happened
// (Date.now() time). The timer that plays it fires a bit late and unevenly; the PC preview uses this time instead, so
// its notes keep the song's exact timing.
const eventTime = new AsyncLocalStorage<number>();

export function playingEventTime(): number | undefined {
    return eventTime.getStore();
}

/**
 * Plays a MIDI file in real time: every event is due at its absolute time from the tempo map, so timing doesn't drift.
 * Supports pause, resume and seek; after a seek the state of every channel (programs, controllers, pitch bend) is
 * sent again ("chased") so the song continues with the right sounds.
 */
export class MidiPlayer {
    public readonly tempo: TempoMap;
    private readonly events: TimedEvent[];
    private readonly playCallback: (ev: MidiEvent) => any;
    private readonly endCallback: () => any;
    private readonly startMs: number;
    private nextIndex = 0;
    // Date.now() at song position 0 (while playing)
    private wallAtZero = 0;
    private timer: NodeJS.Timeout | undefined;
    private pausedAt: number | undefined;
    // Playing (not stopped or paused); checked after every event, which may stop or pause the player
    private active = false;

    /**
     * @param skipStartSilence start at the first note instead of at 0
     * @param endCallback called when the song reached its end (not when it is stopped)
     */
    public constructor(
        data: MidiData, tempo: TempoMap, skipStartSilence: boolean, playCallback: (ev: MidiEvent) => any,
        endCallback: () => any,
    ) {
        this.tempo = tempo;
        this.playCallback = playCallback;
        this.endCallback = endCallback;
        const events: Array<TimedEvent & {tick: number, order: number}> = [];
        let order = 0;
        for (const track of data.tracks) {
            let tick = 0;
            for (const event of track) {
                tick += event.deltaTime;
                // Tempo is handled by the tempo map
                if (event.type !== 'setTempo') {
                    events.push({event, ms: 0, order: order++, tick});
                }
            }
        }
        // Stable: events at the same tick keep the order of the tracks
        events.sort((a, b) => a.tick - b.tick || a.order - b.order);
        events.forEach((e) => e.ms = tempo.tickToMs(e.tick));
        this.events = events;
        this.startMs = skipStartSilence ? tempo.tickToMs(tempo.firstNoteTick) : 0;
    }

    public get durationMs() {
        return this.tempo.durationMs;
    }

    public start() {
        this.seekInternal(this.startMs);
        this.wallAtZero = Date.now() - this.startMs;
        this.pausedAt = undefined;
        this.active = true;
        this.schedule();
    }

    public stop() {
        this.active = false;
        this.clearTimer();
        this.pausedAt = undefined;
    }

    public pause() {
        if (this.active) {
            this.pausedAt = this.positionMs();
            this.active = false;
            this.clearTimer();
        }
    }

    public resume() {
        if (this.pausedAt !== undefined) {
            this.wallAtZero = Date.now() - this.pausedAt;
            this.pausedAt = undefined;
            this.active = true;
            this.schedule();
        }
    }

    /** Jumps to a position; keeps playing if it was playing, stays paused if it was paused */
    public seek(ms: number) {
        const target = Math.max(0, Math.min(this.durationMs, ms));
        const playing = this.active;
        this.clearTimer();
        this.seekInternal(target);
        if (playing) {
            this.wallAtZero = Date.now() - target;
            this.schedule();
        } else {
            this.pausedAt = target;
        }
    }

    public isPlaying() {
        return this.active;
    }

    public isPaused() {
        return this.pausedAt !== undefined;
    }

    /** Current song position in ms */
    public positionMs() {
        if (this.pausedAt !== undefined) {
            return this.pausedAt;
        }
        return Math.min(this.durationMs, Math.max(0, Date.now() - this.wallAtZero));
    }

    public estimatePlayedFraction() {
        return this.durationMs > 0 ? this.positionMs() / this.durationMs : 0;
    }

    /** Moves to the first event at or after the target and sends the channel state of everything before it */
    private seekInternal(target: number) {
        const programs = new Map<number, MidiEvent>();
        const controllers = new Map<string, MidiEvent>();
        const bends = new Map<number, MidiEvent>();
        let index = 0;
        for (; index < this.events.length && this.events[index].ms < target; index++) {
            const event = this.events[index].event;
            if (event.type === 'programChange') {
                programs.set(event.channel, event);
            } else if (event.type === 'controller') {
                controllers.set(`${event.channel}:${event.controllerType}`, event);
            } else if (event.type === 'pitchBend') {
                bends.set(event.channel, event);
            }
        }
        this.nextIndex = index;
        for (const event of [...programs.values(), ...controllers.values(), ...bends.values()]) {
            this.playCallback(event);
        }
    }

    private schedule() {
        this.clearTimer();
        if (this.nextIndex >= this.events.length) {
            this.timer = setTimeout(() => this.finish(), Math.max(0, this.durationMs - this.positionMs()));
            return;
        }
        const due = this.wallAtZero + this.events[this.nextIndex].ms;
        this.timer = setTimeout(() => this.runDue(), Math.max(0, due - Date.now()));
    }

    private runDue() {
        this.timer = undefined;
        const now = Date.now() - this.wallAtZero + SCHEDULE_SLACK_MS;
        while (this.active && this.nextIndex < this.events.length && this.events[this.nextIndex].ms <= now) {
            const next = this.events[this.nextIndex++];
            eventTime.run(this.wallAtZero + next.ms, () => this.playCallback(next.event));
        }
        if (this.active) {
            this.schedule();
        }
    }

    private finish() {
        this.timer = undefined;
        this.active = false;
        this.endCallback();
    }

    private clearTimer() {
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }
}
