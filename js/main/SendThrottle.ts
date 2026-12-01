/**
 * Limits how often a value is sent while it is being dragged (a knob, a slider): at most once per `intervalMs` per key,
 * and the last value always goes out. Sending every pointer movement overflowed the UD3's input queues
 * ("COM: MIDI buffer overrun": its MIDI queue holds 64 messages).
 */
export class SendThrottle<K> {
    private readonly intervalMs: number;
    private readonly lastSent = new Map<K, number>();
    private readonly pending = new Map<K, () => void>();
    private readonly timers = new Map<K, NodeJS.Timeout>();

    constructor(intervalMs = 20) {
        this.intervalMs = intervalMs;
    }

    /** `send` runs now, or replaces the waiting one for this key and runs when the interval is over */
    public run(key: K, send: () => void) {
        if (this.timers.has(key)) {
            this.pending.set(key, send);
            return;
        }
        const wait = (this.lastSent.get(key) ?? -Infinity) + this.intervalMs - Date.now();
        if (wait <= 0) {
            this.lastSent.set(key, Date.now());
            send();
            return;
        }
        this.pending.set(key, send);
        this.timers.set(key, setTimeout(() => {
            this.timers.delete(key);
            const next = this.pending.get(key);
            this.pending.delete(key);
            if (next) {
                this.run(key, next);
            }
        }, wait));
    }
}
