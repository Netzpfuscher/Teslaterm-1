import {
    MIN_DEBUG,
    TRANSPORT_FRAME_RETRANSMIT_TIMEOUT_MS,
    TRANSPORT_MAX_RESENDS_PER_FRAME,
    TRANSPORT_MAX_UNACKED_MS,
    TRANSPORT_MAX_WINDOW_SIZE,
} from "./MINConstants";
import {MINFrameBuilder} from "./MINFrameBuilder";

export class SendingMinFrame {
    public payload: number[];
    public resolve: () => any;
    public reject: (error) => any;
    public min_id: number;
    public last_send: number;
    public seq?: number;
    // Times this frame was sent again, and when it was sent first (see pollResend)
    public resends: number = 0;
    public first_send?: number;

    constructor(payload: number[], resolve: () => any, reject: (error) => any, min_id: number, last_send: number) {
        this.payload = payload;
        this.resolve = resolve;
        this.reject = reject;
        this.min_id = min_id;
        this.last_send = last_send;
    }

    public canSend(remoteRXSpace: number) {
        return MINFrameBuilder.getPacketSize(this.payload.length) <= remoteRXSpace;
    }
}

export class TransportFifo {
    public sn_min: number = 0;
    public sn_max: number = 0;
    public last_sent_ack_time_ms: number = 0;
    public last_received_anything_ms: number = Date.now();
    public last_received_frame_ms: number = 0;
    public frames: SendingMinFrame[] = [];

    // Debug counter
    private dropped_frames: number = 0;

    public enqueueFrame(min_id: number, payload: number[] | Buffer) {
        return new Promise<void>((res, rej) => {
            if (payload.length > 255) {
                rej("MIN payload exceeds 255 bytes");
                return;
            }
            // We are just queueing here: the poll() function puts the frame into the window and on to the wire
            if (this.frames.length < TRANSPORT_MAX_WINDOW_SIZE) {
                // Copy frame details into frame slot, copy payload into ring buffer
                this.frames.push(new SendingMinFrame(Array.from(payload), res, rej, min_id & 0x3f, Date.now()));
                if (MIN_DEBUG) { console.log("Queued ID=" + min_id + " len=" + payload.length); }
            } else {
                this.dropped_frames++;
                rej("Max fifo size exceeded");
            }
        });
    }

    public reset() {
        // Clear down the transmission FIFO queue
        this.sn_max = 0;
        this.sn_min = 0;

        // Reset the ACK/frame timers, but do NOT fake a fresh "anything received"
        // timestamp: that would make the idle-reset logic fire repeatedly.
        this.last_sent_ack_time_ms = Date.now();
        this.last_received_frame_ms = 0;

        console.log("Resetting min FIFO");
        for (const frame of this.frames) {
            frame.reject("Resetting min FIFO");
        }
        this.frames = [];
    }

    public nextSequentialFrame(remoteRXSpace: number) {
        const bufferIndex = this.sn_max - this.sn_min;
        if (this.frames.length <= bufferIndex) {
            return undefined;
        }
        const nextFrame = this.frames[bufferIndex];
        if (!nextFrame.canSend(remoteRXSpace)) {
            return undefined;
        }
        nextFrame.seq = this.sn_max;
        nextFrame.last_send = Date.now();
        nextFrame.first_send = nextFrame.last_send;
        this.sn_max++;
        return nextFrame;
    }

    /**
     * The oldest unacknowledged frame, if it has been sent: the frame the other side waits for. MIN receivers take
     * frames only in sequence order, so every frame sent after a lost one is thrown away until this one gets through.
     */
    public getSentHead(): SendingMinFrame | undefined {
        if (this.sn_max > this.sn_min && this.frames.length > 0) {
            return this.frames[0];
        }
        return undefined;
    }

    /**
     * The head frame (see getSentHead) if it is due to be sent again. Frames behind it are not resent: the other side
     * would throw them away anyway as long as the head is missing. When the head is acknowledged, the next frame
     * becomes the head (MINTransceiver also resends it right away if it was dropped for being out of order).
     */
    public getHeadFrameToResend(remoteRXSpace: number): SendingMinFrame | undefined {
        const head = this.getSentHead();
        if (!head) {
            return undefined;
        }
        const sinceLast = Date.now() - head.last_send;
        if (sinceLast >= TRANSPORT_FRAME_RETRANSMIT_TIMEOUT_MS && head.canSend(remoteRXSpace)) {
            return head;
        }
        return undefined;
    }

    /** Whether a frame behind the head was (last) sent at or before the given time */
    public hasLaterFrameSentBefore(time: number): boolean {
        for (let i = 1; i < this.frames.length && i < this.sn_max - this.sn_min; ++i) {
            if (this.frames[i].last_send <= time) {
                return true;
            }
        }
        return false;
    }

    /**
     * Call before sending a frame again. False if it has been sent again too often and for too long (the link is broken;
     * the caller resets the transport).
     */
    public pollResend(frame: SendingMinFrame) {
        ++frame.resends;
        const now = Date.now();
        const unacked = now - (frame.first_send ?? now);
        if (frame.resends > TRANSPORT_MAX_RESENDS_PER_FRAME && unacked > TRANSPORT_MAX_UNACKED_MS) {
            return false;
        }
        frame.last_send = now;
        return true;
    }

    /** @return the last frame this acknowledged (undefined if none) */
    public markAckedUpTo(minNonAcked: number): SendingMinFrame | undefined {
        this.sn_min = minNonAcked;
        let lastAcked: SendingMinFrame | undefined;
        while (this.frames.length > 0 && this.frames[0].seq < minNonAcked) {
            const last_pop = this.frames.shift();
            lastAcked = last_pop;
            last_pop.resolve();
            if (MIN_DEBUG) {
                console.log(`Popping frame id=${last_pop.min_id} seq=${last_pop.seq}`);
            }
        }
        return lastAcked;
    }
}
