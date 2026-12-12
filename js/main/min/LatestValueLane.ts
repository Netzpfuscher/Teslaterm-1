/**
 * Settings that a control sends again and again (a fader's volume): only the newest value per key waits to be sent,
 * and each key has at most one frame on the link at a time. While a frame is not yet acknowledged, the values that
 * come in meanwhile replace each other and only the last one follows. A slow link (Fibernet resends) then skips values
 * in between instead of filling the MIN window, and a full window never drops the last value: it just waits.
 */
interface Waiter {
    resolve: () => void;
    reject: (error: any) => void;
}

interface Entry {
    payload: Buffer;
    waiters: Waiter[];
    attempts: number;
}

// A frame that got neither an acknowledgement nor an error in this time (the MIN connection was dropped) no longer
// blocks its key
const IN_FLIGHT_TIMEOUT_MS = 2000;
// Sending a value is tried this often (the MIN FIFO rejects its frames when the session is reset)
const MAX_ATTEMPTS = 3;

export class LatestValueLane<K> {
    private readonly waiting = new Map<K, Entry>();
    // Keys with a frame on the link: when it was handed over
    private readonly inFlight = new Map<K, number>();
    private readonly maxInFlight: number;

    /** @param maxInFlight frames of this lane on the link at most, all keys together */
    constructor(maxInFlight: number) {
        this.maxInFlight = maxInFlight;
    }

    /** Resolves once this value or a newer one for the same key was acknowledged */
    public put(key: K, payload: Buffer): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const entry = this.waiting.get(key);
            if (entry) {
                entry.payload = payload;
                entry.attempts = 0;
                entry.waiters.push({resolve, reject});
            } else {
                this.waiting.set(key, {attempts: 0, payload, waiters: [{resolve, reject}]});
            }
        });
    }

    public hasWaiting() {
        return this.waiting.size > 0;
    }

    /**
     * Hands waiting values to `send` (oldest key first) while `hasRoom` allows, one frame per key on the link.
     * `send` resolves when the frame is acknowledged.
     */
    public drain(hasRoom: () => boolean, send: (payload: Buffer) => Promise<void>) {
        const now = Date.now();
        for (const [key, since] of this.inFlight) {
            if (now - since > IN_FLIGHT_TIMEOUT_MS) {
                this.inFlight.delete(key);
            }
        }
        for (const [key, entry] of this.waiting) {
            if (this.inFlight.size >= this.maxInFlight || !hasRoom()) {
                return;
            }
            if (this.inFlight.has(key)) {
                continue;
            }
            this.waiting.delete(key);
            this.inFlight.set(key, now);
            ++entry.attempts;
            send(entry.payload).then(
                () => {
                    this.inFlight.delete(key);
                    entry.waiters.forEach((w) => w.resolve());
                },
                (error) => {
                    this.inFlight.delete(key);
                    const newer = this.waiting.get(key);
                    if (newer) {
                        // A newer value goes out anyway: whoever waited for this one waits for that one
                        newer.waiters.push(...entry.waiters);
                    } else if (entry.attempts < MAX_ATTEMPTS) {
                        this.waiting.set(key, entry);
                    } else {
                        entry.waiters.forEach((w) => w.reject(error));
                    }
                },
            );
        }
    }

    /** The connection ends: nothing is sent any more */
    public clear(reason: string) {
        for (const entry of this.waiting.values()) {
            entry.waiters.forEach((w) => w.reject(reason));
        }
        this.waiting.clear();
        this.inFlight.clear();
    }
}
