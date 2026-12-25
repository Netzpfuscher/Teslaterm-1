import {CoilID} from "../../../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER, ToastSeverity} from "../../../../common/IPCConstantsToRenderer";
import {MediaFileType, PlayerActivity} from "../../../../common/MediaTypes";
import {FaderData, MixerLayer, VolumeKey} from "../../../../common/MixerTypes";
import {PhysicalMixerConfig} from "../../../../common/Options";
import {SurfaceAction, SurfaceColor, SurfaceStatus, SurfaceToggle} from "../../../../common/SurfaceTypes";
import {getCoils} from "../../../connection/connection";
import {IPCListenerRegistration, ipcs, processIPC} from "../../../ipc/IPCProvider";
import {
    getMasterDuty, getMasterOntime, getMasterOntimePercent, getPlayMode, setMasterDuty, setMasterOntimePercent,
} from "../../../ipc/sliders";
import {PAN_CENTRE} from "../../../midi/MidiMessages";
import {changeTrackGlide, changeTrackProgram} from "../../../midi/MidiEdits";
import {formatGlide, GLIDE_CC_MAX} from "../../../../common/Glide";
import {glideMaxForTrack} from "../../../connection/GlideMax";
import {getUIConfig} from "../../../UIConfigHandler";
import {media_state} from "../../media_player";
import {coilLevel, trackLevel} from "../LevelMeters";
import type {MixerState} from "../MixerState";
import {AppleMidiSession, MidiMessage} from "./AppleMidiSession";
import {
    asciiText, assignmentDigitMessage, buttonMessage, CC_JOG, CC_VPOT, colorMessage, FADER_MAX, faderMessage, lcdMessage, LCD_WIDTH, LED,
    MASTER_FADER, METER_MAX, meterMessage, Note, relativeTicks, RingMode, ringMessage, STRIPS, timecodeDigitMessage,
} from "./MackieControl";

/*
 * Behringer X-Touch in Mackie Control mode over the network (docs/teslaterm-ui-docs/05-xtouch-mapping.md).
 *
 * Fader banks (Fader Bank < >): coil masters, channel (track) masters, then the tracks of each coil. Channel < > pages
 * through a bank with more than eight strips. In TR mode the TR bank is the only one (faders = ontime of each coil,
 * knobs = their volume, master = master ontime limit); the bank chosen before comes back when TR mode ends.
 * The surface's state is worked out every 50 ms and only what changed is sent, so the device never gets floods of
 * messages.
 */

type Bank = {kind: 'coils'} | {kind: 'channels'} | {kind: 'coilChannels', coil: CoilID} | {kind: 'tr'};
// What the knobs of track strips do; none: nothing (default colours)
type EncoderMode = 'none' | 'pan' | 'program' | 'glide';

const RENDER_INTERVAL_MS = 50;
// A value shown on the lower LCD line after moving a fader or knob
const FLASH_MS = 1500;
const SEEK_STEP_MS = 5000;
// Jog wheel with Scrub on: song time per tick at the song view's default zoom (the screen sends the step for its zoom)
const SCRUB_MS_PER_TICK = 250;
// Scrub held this long (or the jog wheel turned meanwhile, which zooms): letting it go doesn't toggle scrub
const SCRUB_HOLD_MS = 1000;
const FLIP_MS = 1600;
// Flip tapped this often in a row (each tap short, all within the window): the window turns
const FLIP_TAPS = 5;
const FLIP_TAP_MAX_MS = 350;
const FLIP_TAPS_WINDOW_MS = 2500;
// Text longer than the LCD scrolls: it waits at the start, moves one character per step until its end (plus a little
// space) is visible, waits there and jumps back
const SCROLL_HOLD_START_MS = 1500;
const SCROLL_STEP_MS = 350;
const SCROLL_HOLD_END_MS = 1200;
const SCROLL_TRAILING_SPACES = 2;
// Level meters (LevelMeters.ts): they fall by one segment per render at most (full scale in 0.6 s), and a lit meter is
// sent again this often (the device lets it fall otherwise)
const METER_RESEND_MS = 200;

// A fader moved without a touch is pushed back this long after it was last moved, then again after these pauses (the
// last one repeats until the fader is touched): each push is short when the fader is still blocked
const FADER_RETURN_SETTLE_MS = 300;
const FADER_RETURN_RETRY_MS = [1000, 2000, 5000, 10_000];
// After a touch ends, the fader still counts as held this long, and every move during that time extends it: the
// coils' interference makes the touch sensing drop out briefly while a hand is on the fader, and the hand has to keep
// control through that (the value follows, the motor doesn't pull). Only a fader left alone this long is "let go"
const FADER_RELEASE_GRACE_MS = 1000;

/** Playback options: fader moves count without a touch (the touch sensing fails near running coils) */
function ignoreFaderTouch() {
    return getUIConfig().syncedConfig.showmodeOptions.ignoreFaderTouch === true;
}

// Not connected this long after starting (or losing the device): a warning in the alarm list says what to check
const NOT_CONNECTED_WARN_MS = 8000;

// Mute / solo / preview from the screen. Kept across surfaces (the screen only sends it when it changes).
let status: SurfaceStatus = {coils: {}, tracks: {}};
let statusListener: IPCListenerRegistration | undefined;
// Song time per jog tick with Scrub on, for the zoom of the song view on the screen
let scrubMsPerTick = SCRUB_MS_PER_TICK;
let scrubStepListener: IPCListenerRegistration | undefined;

// TR bank: one click of a knob changes the coil's volume by this many percent
const TR_VOLUME_STEP = 1;

/** The app is in TR (transient) mode: the X-Touch shows the TR bank */
function trMode() {
    return getPlayMode() === 'tr';
}

// The selected knob function is shown by the LCD colours; without one, tracks are white and coils show their state
const ENCODER_COLORS: {[mode in EncoderMode]: SurfaceColor} = {
    glide: 'yellow', none: 'white', pan: 'cyan', program: 'magenta',
};
// Glide on the knobs: the value turned to counts for the next clicks this long (the file edit is sent with a delay)
const GLIDE_TURN_MS = 500;
const COIL_DUTY_COLOR: SurfaceColor = 'blue';

interface StripContent {
    fader?: FaderData;
    // Where the motor fader goes, in percent (default: the fader's volume)
    faderPercent?: number;
    top: string;
    bottom: string;
    color: SurfaceColor;
    rec: boolean;
    solo: boolean;
    mute: boolean;
    ring?: [RingMode, number, boolean];
}

function percentToFader(percent: number) {
    return Math.round(Math.max(0, Math.min(100, percent)) / 100 * FADER_MAX);
}

function faderToPercent(value: number) {
    return value / FADER_MAX * 100;
}

function panText(pan: number) {
    const offset = pan - PAN_CENTRE;
    return offset === 0 ? '  C' : offset < 0 ? `L ${-offset}` : `R ${offset}`;
}

function bankID(bank: Bank) {
    switch (bank.kind) {
        case 'coils':
            return 'CL';
        case 'channels':
            return 'CH';
        case 'tr':
            return 'TR';
        default:
            return 'C' + ((bank.coil + 1) % 10);
    }
}

// The ten-digit display: its text and the digits with a dot after them
interface TimecodeText {
    text: string;
    dots: number[];
}

function twoDigits(n: number) {
    return String(Math.floor(n)).padStart(2, '0');
}

export class XTouchSurface {
    private readonly mixer: MixerState;
    private readonly session: AppleMidiSession;
    private readonly renderTimer: NodeJS.Timeout;
    private connected = false;
    // For the alarm list: since when it waits for the device, and whether that was reported
    private readonly address: string;
    private waitingSince = Date.now();
    private warnedWaiting = false;
    private everConnected = false;

    private bankIndex = 0;
    private page = 0;
    private encoderMode: EncoderMode = 'none';
    // Glide on the knobs: the value each channel was turned to last, and when
    private readonly glideTurns = new Map<number, {value: number, at: number}>();
    // Coil strips: the knobs set the duty cycle only after EQ was pressed (EQ again: knobs off)
    private coilDutyKnobs = false;
    private scrub = false;
    // Scrub held: the jog wheel zooms the song view
    private scrubHeld = false;
    private scrubPressedAt = 0;
    private scrubZoomed = false;
    private zoomTicks = 0;
    // Marker held: Play sets / removes the cue point, Stop the stop point
    private markerHeld = false;
    private readonly touched: boolean[] = [];
    // Per fader: until when it still counts as held after its touch ended (0: not in the grace time)
    private readonly releaseGraceUntil: number[] = [];
    // Per fader: when its current hold started (a touch that comes back within the grace time continues the hold).
    // The ten-digit display shows the held fader whose touch started last
    private readonly touchStartedAt: number[] = [];
    private readonly flashes: Array<{text: string, until: number} | undefined> = [];
    private scrollTicks = 0;
    private scrubTicks = 0;
    private flipUntil = 0;
    // While Flip is held, the master fader is the master duty (Music mode) instead of the master volume
    private flipHeld = false;
    private flipPressedAt = 0;
    private flipChangedDuty = false;
    private readonly flipTaps: number[] = [];
    // Per fader: its function changed while it was held (Flip, TR mode on / off, TR started): its values are ignored
    // until it is let go (they belong to the other function and would make it jump)
    private readonly ignoredUntilRelease: boolean[] = [];
    // TR bank shown at the last check (a change resets the page and lets go of held faders)
    private shownTR = false;
    // TR bank: the master ontime limit this hold of the master fader set last (undefined: not held / nothing set). If
    // the limit is lower now, something else lowered it (Start TR on the screen, a reset): the fader is ignored until
    // let go instead of bringing it straight back up
    private masterOntimeWritten: number | undefined;

    // What the device shows now (undefined: unknown, sent with the next render)
    private readonly sentFaders: number[] = [];
    // Faders moved without a touch: pushed back to their value at increasing intervals until touched again
    private readonly faderReturns = new Map<number, {attempt: number, nextAt: number}>();
    private readonly sentLEDs = new Map<number, LED>();
    private readonly sentRings: number[] = [];
    private readonly sentLCD: string[] = [];
    // Scrolling LCD lines: the text and when it appeared (index: line * STRIPS + strip)
    private readonly scrolling: Array<{text: string, since: number} | undefined> = [];
    private sentColors: string = '';
    private sentTimecode: string = '';
    // Digits with a dot in what was sent (the play time: after minutes and seconds)
    private sentTimecodeDots = '4,6';
    // Background refresh: one LCD line (or the colours) is sent again at every render, whether it changed or not, so a
    // write the device dropped doesn't stay wrong until the text changes
    private refreshIndex = 0;
    private sentAssignment: string = '';
    // Level meters: shown level (0..METER_MAX, falls smoothly) per coil / track, so a strip that shows another one
    // after a bank change starts at that one's level; what was sent per strip and when
    private readonly meterLevels = new Map<string, {level: number, at: number}>();
    private readonly sentMeters: Array<{level: number, at: number} | undefined> = [];

    constructor(config: PhysicalMixerConfig, mixer: MixerState) {
        this.mixer = mixer;
        this.address = `${config.ip}:${config.port}`;
        this.session = new AppleMidiSession({
            address: config.ip,
            log: (text) => {
                console.log('X-Touch: ' + text);
                if (/rejected|ended|No answer/.test(text)) {
                    ipcs.misc.openGenericToast('X-Touch', text, ToastSeverity.info);
                }
            },
            name: 'Teslaterm',
            onConnected: () => {
                this.connected = true;
                this.everConnected = true;
                this.warnedWaiting = false;
                ipcs.misc.openGenericToast('X-Touch', `Connected (${this.address})`, ToastSeverity.info);
                this.forgetSentState();
                this.render();
            },
            onDisconnected: () => {
                if (this.connected) {
                    ipcs.misc.openGenericToast('X-Touch', 'Connection lost, reconnecting', ToastSeverity.warning);
                }
                this.connected = false;
                this.waitingSince = Date.now();
            },
            onMessage: (message) => this.onMessage(message),
            port: config.port,
        });
        this.session.start().catch((e) => console.error('X-Touch: starting the network session', e));
        this.renderTimer = setInterval(() => this.render(), RENDER_INTERVAL_MS);
        if (!statusListener) {
            statusListener = processIPC.on(IPC_CONSTANTS_TO_MAIN.surfaceStatus, (newStatus) => status = newStatus);
        }
        if (!scrubStepListener) {
            scrubStepListener = processIPC.on(IPC_CONSTANTS_TO_MAIN.surfaceScrubStep, (ms) => {
                scrubMsPerTick = ms > 0 ? ms : SCRUB_MS_PER_TICK;
            });
        }
    }

    public close() {
        clearInterval(this.renderTimer);
        if (this.connected) {
            // Leave the device dark
            const messages: MidiMessage[] = [colorMessage([])];
            for (let i = 0; i < STRIPS; ++i) {
                messages.push(lcdMessage(i, 0, ''), lcdMessage(i, 1, ''));
            }
            this.session.send(...messages);
        }
        setTimeout(() => this.session.close(), 100);
    }

    /** Volumes or the song changed: shown with the next render */
    public refresh() {
        // Rendering polls everything anyway
    }

    // ---- State of the surface ----

    private banks(): Bank[] {
        return [{kind: 'coils'}, {kind: 'channels'}, ...[...getCoils()].map((coil): Bank => ({coil, kind: 'coilChannels'}))];
    }

    private currentBank(): Bank {
        if (trMode()) {
            // The only bank in TR mode; bankIndex stays, so the bank chosen before comes back afterwards
            return {kind: 'tr'};
        }
        const banks = this.banks();
        this.bankIndex = Math.max(0, Math.min(banks.length - 1, this.bankIndex));
        return banks[this.bankIndex];
    }

    private bankFaders(bank: Bank): FaderData[] {
        if (bank.kind === 'tr') {
            // The same coils as the coil bank
            return this.bankFaders({kind: 'coils'});
        }
        if (bank.kind !== 'coils' && media_state.type === MediaFileType.none && !media_state.live) {
            // No song (and not Live mode): no tracks (the mixer keeps placeholder channels then)
            return [];
        }
        const layer: MixerLayer = bank.kind === 'coils' ? 'coilMaster' : bank.kind === 'channels' ? 'voiceMaster' :
            bank.coil;
        return this.mixer.getFaderStatesFor(layer).specificFaders.filter((f) => f !== undefined);
    }

    private pageCount(bank: Bank) {
        return Math.max(1, Math.ceil(this.bankFaders(bank).length / STRIPS));
    }

    private stripFader(strip: number): FaderData | undefined {
        const bank = this.currentBank();
        this.page = Math.max(0, Math.min(this.pageCount(bank) - 1, this.page));
        return this.bankFaders(bank)[this.page * STRIPS + strip];
    }

    private stripContent(strip: number): StripContent {
        const bank = this.currentBank();
        const fader = this.stripFader(strip);
        let flash = this.flashes[strip] && this.flashes[strip].until > Date.now() ? this.flashes[strip].text : undefined;
        if (!fader) {
            return {bottom: '', color: 'off', mute: false, rec: false, solo: false, top: ''};
        }
        const key = fader.key;
        if (bank.kind === 'tr') {
            return this.trStripContent(fader, flash);
        }
        if (bank.kind === 'coils') {
            const coil = key.coil;
            const coilStatus = status.coils[coil];
            const sliders = ipcs.sliders(coil);
            const duty = sliders?.dutyFraction ?? 0;
            return {
                bottom: flash ?? coilStatus?.state ?? '',
                color: this.coilDutyKnobs ? COIL_DUTY_COLOR :
                    coilStatus?.blink && Date.now() % 1000 >= 500 ? 'off' : coilStatus?.color ?? 'white',
                fader,
                mute: coilStatus?.muted ?? false,
                rec: coilStatus?.preview ?? false,
                ring: this.coilDutyKnobs ? [RingMode.fill, Math.round(duty * 11), false] : undefined,
                solo: coilStatus?.solo ?? false,
                top: coilStatus?.name ?? fader.title,
            };
        }
        const channel = key.channel;
        const track = status.tracks[String(channel)];
        const content: StripContent = {
            bottom: flash ?? '',
            color: ENCODER_COLORS[this.mode()],
            fader,
            // Tracks of one coil: Mute = the track does not play on that coil (routing)
            mute: bank.kind === 'coilChannels' ? fader.volume.muted : track?.muted ?? false,
            rec: track?.preview ?? false,
            solo: track?.solo ?? false,
            top: fader.title,
        };
        if (typeof channel !== 'number') {
            // SID noise and Hypervoice: the fader is the noise volume, Mute switches Hypervoice off
            content.color = 'white';
            content.mute = fader.volume.muted;
            content.bottom = flash ?? (fader.volume.muted ? 'HV off' : 'HV on');
            return content;
        }
        if (this.mode() === 'pan') {
            const pan = this.mixer.getPan(channel);
            content.bottom = flash ?? panText(pan);
            content.ring = [RingMode.boostCut, 1 + Math.round((pan / 127) * 10), pan === PAN_CENTRE];
        } else if (this.mode() === 'program') {
            // The program in effect at the play position (follows the file's program changes, like the dropdown)
            const program = this.mixer.getProgramInEffect(channel);
            const names = getUIConfig().syncedConfig.midiPrograms;
            // Live mode without a program: the input chooses ("externally selected")
            content.bottom = flash ?? (program !== undefined ? names[program] ?? `#${program}` :
                media_state.live ? 'Extern' : '');
            content.ring = program !== undefined ? [RingMode.dot, 1 + (program % 11), false] : [RingMode.dot, 0, false];
        } else if (this.mode() === 'glide') {
            const glide = this.glideOf(channel);
            content.bottom = flash ?? formatGlide(glide, this.glideMaxFor(channel));
            content.ring = [RingMode.fill, Math.round(glide / GLIDE_CC_MAX * 11), false];
        }
        return content;
    }

    /**
     * TR bank strip: fader = the coil's ontime (like its Ontime fader on the screen in TR mode), knob = its volume,
     * LCD = name and ontime, backlight = the coil's state colour
     */
    private trStripContent(fader: FaderData, flash: string | undefined): StripContent {
        const coil = fader.key.coil;
        const coilStatus = status.coils[coil];
        const sliders = ipcs.sliders(coil);
        const volume = fader.volume.volumePercent;
        const max = sliders?.maxOntime ?? 0;
        const ontime = sliders?.ontimeAbs ?? 0;
        return {
            bottom: flash ?? (this.trFaderLocked(coil) ? coilStatus?.state ?? '' : `${Math.round(ontime)} µs`),
            color: coilStatus?.blink && Date.now() % 1000 >= 500 ? 'off' : coilStatus?.color ?? 'white',
            fader,
            faderPercent: max > 0 ? ontime / max * 100 : 0,
            mute: coilStatus?.muted ?? false,
            rec: coilStatus?.preview ?? false,
            ring: [RingMode.fill, Math.round(volume / 100 * 11), false],
            solo: coilStatus?.solo ?? false,
            top: coilStatus?.name ?? fader.title,
        };
    }

    /**
     * TR bank: the coil's ontime can't be set, like the disabled fader on the screen (offline and not simulated, no
     * maximum known yet, or no state from the screen yet)
     */
    private trFaderLocked(coil: CoilID) {
        const coilStatus = status.coils[coil];
        const sliders = ipcs.sliders(coil);
        return !coilStatus || coilStatus.faderDisabled === true || !sliders || !(sliders.maxOntime > 0);
    }

    /** A strip whose fader has no function now: touches are ignored, moves are pushed back */
    private stripLocked(strip: number) {
        const fader = this.stripFader(strip);
        return !fader || (this.currentBank().kind === 'tr' && this.trFaderLocked(fader.key.coil));
    }

    /**
     * TR mode switched on or off: other page, no value flashes, and every held fader is ignored until it is let go
     * (its position belongs to the other function: a volume fader held at 90 % must not become 90 % ontime)
     */
    private checkModeChange(now: number) {
        const tr = trMode();
        if (tr === this.shownTR) {
            return;
        }
        this.shownTR = tr;
        this.page = 0;
        this.flashes.length = 0;
        this.ignoreHeldFaders(now, MASTER_FADER, ...Array.from({length: STRIPS}, (_, i) => i));
    }

    /** These faders are ignored until let go if a hand is on them now */
    private ignoreHeldFaders(now: number, ...indices: number[]) {
        for (const index of indices) {
            if (this.isHeld(index, now)) {
                this.ignoredUntilRelease[index] = true;
            }
        }
    }

    /** Tells the user (once) when the device doesn't answer, and what to check */
    private warnIfStillWaiting() {
        if (this.warnedWaiting || Date.now() - this.waitingSince < NOT_CONNECTED_WARN_MS) {
            return;
        }
        this.warnedWaiting = true;
        ipcs.misc.openGenericToast('X-Touch', (this.everConnected ? 'Still reconnecting' : 'Still waiting') +
            ` for the X-Touch at ${this.address} to answer. Check that it is switched on in MC mode with the network ` +
            'interface, that its IP address and port match the advanced options, and that it is on the same network.',
            ToastSeverity.warning);
    }

    // ---- Rendering: send what changed ----

    private forgetSentState() {
        this.sentFaders.length = 0;
        this.sentLEDs.clear();
        this.sentRings.length = 0;
        this.sentLCD.length = 0;
        this.sentColors = '';
        this.sentTimecode = '';
        this.sentAssignment = '';
        this.sentMeters.length = 0;
    }

    /** What a strip's meter shows, 0..1: coils their primary current (emulated in preview), tracks their note level */
    private meterSource(content: StripContent): {id: string, target: number} | undefined {
        const key = content.fader?.key;
        if (!key) {
            return undefined;
        }
        // Track banks of single coils show the same as the track bank; the TR bank the same as the coil bank
        const bank = this.currentBank().kind;
        return bank === 'coils' || bank === 'tr' ? {id: 'coil ' + key.coil, target: coilLevel(key.coil)} :
            {id: 'track ' + key.channel, target: trackLevel(key.channel)};
    }

    private renderMeter(strip: number, content: StripContent, now: number, out: MidiMessage[]) {
        const source = this.meterSource(content);
        const target = source?.target ?? 0;
        // Anything above zero lights at least one segment
        const wanted = target > 0.002 ? Math.max(1, Math.round(Math.min(1, target) * METER_MAX)) : 0;
        let level = wanted;
        if (source) {
            // Falls by one segment per render interval since it was last shown
            const last = this.meterLevels.get(source.id);
            const fallen = last ? last.level - Math.max(1, Math.round((now - last.at) / RENDER_INTERVAL_MS)) : 0;
            level = Math.max(wanted, fallen);
            this.meterLevels.set(source.id, {at: now, level});
        }
        const sent = this.sentMeters[strip];
        if (!sent || sent.level !== level || (level > 0 && now - sent.at >= METER_RESEND_MS)) {
            this.sentMeters[strip] = {at: now, level};
            out.push(meterMessage(strip, level));
        }
    }

    private render() {
        if (!this.connected || !this.session.isConnected()) {
            this.warnIfStillWaiting();
            return;
        }
        this.checkModeChange(Date.now());
        const out: MidiMessage[] = [];
        const led = (note: number, value: LED | boolean) => {
            const v = value === true ? LED.on : value === false ? LED.off : value;
            if (this.sentLEDs.get(note) !== v) {
                this.sentLEDs.set(note, v);
                out.push(buttonMessage(note, v));
            }
        };
        const fader = (index: number, percent: number) => {
            const value = percentToFader(percent);
            if (this.isHeld(index, now)) {
                // A hand on it: the motor leaves it alone
                return;
            }
            if (this.releaseGraceUntil[index]) {
                // Let go for good now: back to the value Teslaterm has (it may have changed meanwhile)
                this.releaseGraceUntil[index] = 0;
                this.sentFaders[index] = undefined;
                this.ignoredUntilRelease[index] = false;
                if (index === MASTER_FADER) {
                    this.masterOntimeWritten = undefined;
                }
            }
            const bumped = this.faderReturns.get(index);
            if (bumped && now >= bumped.nextAt) {
                // A bumped fader: pushed back again (the motor gives up by itself while it is still blocked)
                this.sentFaders[index] = value;
                out.push(faderMessage(index, value));
                bumped.nextAt = now + FADER_RETURN_RETRY_MS[Math.min(bumped.attempt, FADER_RETURN_RETRY_MS.length - 1)];
                ++bumped.attempt;
            } else if (this.sentFaders[index] !== value) {
                this.sentFaders[index] = value;
                out.push(faderMessage(index, value));
            }
        };
        const bank = this.currentBank();
        // 16 LCD lines, then the colours (index 16)
        const refresh = this.refreshIndex;
        this.refreshIndex = (this.refreshIndex + 1) % (2 * STRIPS + 1);
        const colors: SurfaceColor[] = [];
        const now = Date.now();
        for (let strip = 0; strip < STRIPS; ++strip) {
            const content = this.stripContent(strip);
            fader(strip, content.faderPercent ?? content.fader?.volume.volumePercent ?? 0);
            this.renderMeter(strip, content, now, out);
            led(Note.REC + strip, content.rec);
            led(Note.SOLO + strip, content.solo);
            led(Note.MUTE + strip, content.mute);
            led(Note.SELECT + strip, false);
            const ring = content.ring ? ringMessage(strip, ...content.ring) : ringMessage(strip, RingMode.dot, 0);
            if (this.sentRings[strip] !== ring[2]) {
                this.sentRings[strip] = ring[2];
                out.push(ring);
            }
            for (const [line, text] of [[0, content.top], [1, content.bottom]] as const) {
                const index = line * STRIPS + strip;
                const shown = lcdMessage(strip, line, this.scrolled(index, text));
                const asString = shown.join(',');
                if (this.sentLCD[index] !== asString || index === refresh) {
                    this.sentLCD[index] = asString;
                    out.push(shown);
                }
            }
            colors.push(content.color);
        }
        // TR bank: the master ontime limit
        fader(MASTER_FADER, this.flipHeld ? this.flipMasterPercent() : bank.kind === 'tr' ? getMasterOntimePercent() :
            this.mixer.getFaderStatesFor('coilMaster').masterVolumePercent);
        if (colors.join() !== this.sentColors || refresh === 2 * STRIPS) {
            this.sentColors = colors.join();
            out.push(colorMessage(colors));
        }

        // Keys
        const channelBank = bank.kind === 'channels' || bank.kind === 'coilChannels';
        const tr = bank.kind === 'tr';
        // Assign keys: lit = has a function here (the selected one shows as the LCD colours). Send = Pan, Inst =
        // Plug-in, EQ = glide time on track banks (duty on the coil bank), Track = knobs off. TR bank: the knobs are
        // always the volume, no assign key does anything
        led(Note.ASSIGN_TRACK, !tr);
        led(Note.ASSIGN_PAN, channelBank);
        led(Note.ASSIGN_SEND, channelBank);
        led(Note.ASSIGN_PLUGIN, channelBank && media_state.midiLike);
        led(Note.ASSIGN_INST, channelBank && media_state.midiLike);
        led(Note.ASSIGN_EQ, bank.kind === 'coils' || (channelBank && media_state.midiLike));
        // TR bank: the only bank (Fader Bank < > do nothing)
        led(Note.BANK_LEFT, !tr && this.bankIndex > 0);
        led(Note.BANK_RIGHT, !tr && this.bankIndex < this.banks().length - 1);
        led(Note.CHANNEL_LEFT, this.page > 0);
        led(Note.CHANNEL_RIGHT, this.page < this.pageCount(bank) - 1);
        led(Note.FLIP, this.flipHeld || Date.now() < this.flipUntil);
        led(Note.SCRUB, this.scrub);
        const state = media_state.state;
        led(Note.MARKER, this.markerHeld);
        // TR mode: Cycle = burst mode on / off (lit while on)
        led(Note.CYCLE, tr && this.burstOn());
        if (tr && !this.markerHeld) {
            // Play = TR runs, Stop = TR stopped
            led(Note.PLAY, status.trRunning === true);
            led(Note.STOP, status.trRunning !== true);
        } else if (this.markerHeld) {
            // Marker held: Play and Stop show whether there is a cue point / stop point
            led(Note.PLAY, media_state.cueMs !== undefined);
            led(Note.STOP, media_state.stopMs !== undefined);
        } else {
            led(Note.PLAY, state === PlayerActivity.playing ? LED.on : state === PlayerActivity.paused ? LED.flash :
                LED.off);
            led(Note.STOP, state === PlayerActivity.idle && media_state.type !== MediaFileType.none);
        }
        led(Note.RECORD, false);
        led(Note.DROP, false);
        // Arrow keys: lit when they would do something
        led(Note.UP, this.mixer.canStepNextSong(-1));
        led(Note.DOWN, this.mixer.canStepNextSong(1));
        led(Note.LEFT, this.mixer.canSkipSong(false));
        led(Note.RIGHT, this.mixer.canSkipSong(true));
        led(Note.ZOOM, state === PlayerActivity.idle && this.mixer.canLoadNextSong());

        // Displays. Flip held: DU (master duty) or, in TR mode, VO (master volume)
        const assignment = this.flipHeld ? tr ? 'VO' : 'DU' : bankID(bank) + (this.page > 0 ? '.' : '');
        if (assignment !== this.sentAssignment) {
            this.sentAssignment = assignment;
            out.push(assignmentDigitMessage(0, assignment[0]), assignmentDigitMessage(1, assignment[1], this.page > 0));
        }
        // While Flip is held: the master duty (TR: master volume) instead of the play time; while a fader is touched:
        // its value
        const shown = this.flipHeld ? this.flipText(tr) :
            this.touchedFaderText() ?? {dots: [4, 6], text: this.timecodeText()};
        const dots = shown.dots.join();
        if (dots !== this.sentTimecodeDots) {
            // Other dots: everything is sent again
            this.sentTimecodeDots = dots;
            this.sentTimecode = '';
        }
        const timecode = shown.text;
        for (let digit = 0; digit < 10; ++digit) {
            if (timecode[digit] !== this.sentTimecode[digit]) {
                out.push(timecodeDigitMessage(digit, timecode[digit], shown.dots.includes(digit)));
            }
        }
        this.sentTimecode = timecode;

        if (out.length > 0) {
            this.session.send(...out);
        }
        this.applyAccumulatedTicks();
    }

    /** Play time for the ten-digit display: (hours) minutes seconds milliseconds */
    private timecodeText() {
        if (media_state.type === MediaFileType.none) {
            return ' '.repeat(10);
        }
        const ms = Math.max(0, media_state.positionMs ?? 0);
        const hours = Math.floor(ms / 3_600_000);
        const minutes = Math.floor(ms / 60_000) % 60;
        const seconds = Math.floor(ms / 1000) % 60;
        const millis = Math.floor(ms % 1000);
        // Track banks with more than eight strips: the channel of the first strip in the hours digits ("C 9")
        const channel = this.firstStripChannel();
        const left = channel !== undefined ? 'C' + String(channel).padStart(2) :
            hours > 0 ? String(hours).padStart(3) : '   ';
        return left + twoDigits(minutes) + twoDigits(seconds) + String(millis).padStart(3, '0');
    }

    /** Flip held: the master duty in % (TR mode: the master volume, which the master fader then sets) */
    private flipText(tr: boolean): TimecodeText {
        const percent = tr ? this.mixer.getFaderStatesFor('coilMaster').masterVolumePercent : getMasterDuty() * 100;
        return {dots: [8], text: (tr ? 'MVOL' : 'DUTY') + `${percent.toFixed(1).replace('.', '')}`.padStart(6)};
    }

    /**
     * A touched fader's value for the ten-digit display (like the master duty while Flip is held): "MAST" or "VOL" and
     * the strip number, then the percent with one decimal; TR bank: "MAST" or "ON" and the strip number, then µs.
     * undefined if no fader is touched.
     */
    private touchedFaderText(): TimecodeText | undefined {
        if (ignoreFaderTouch()) {
            // Moves without a touch: no value display, the play time stays
            return undefined;
        }
        const format = (percent: number) => `${percent.toFixed(1).replace('.', '')}`.padStart(4);
        const now = Date.now();
        // Several held: the one whose touch started last
        let latest: number | undefined;
        const consider = (index: number) => {
            if (latest === undefined || (this.touchStartedAt[index] ?? 0) > (this.touchStartedAt[latest] ?? 0)) {
                latest = index;
            }
        };
        if (this.isHeld(MASTER_FADER, now) && !this.flipHeld) {
            consider(MASTER_FADER);
        }
        for (let strip = 0; strip < STRIPS; ++strip) {
            if (this.isHeld(strip, now) && this.stripFader(strip)) {
                consider(strip);
            }
        }
        if (this.currentBank().kind === 'tr') {
            // Ontime in whole µs, no dot
            const us = (value: number) => String(Math.min(9999, Math.round(value))).padStart(4);
            if (latest === MASTER_FADER) {
                return {dots: [], text: 'MAST  ' + us(getMasterOntime())};
            } else if (latest !== undefined) {
                const coil = this.stripFader(latest).key.coil;
                return {dots: [], text: ('ON ' + (latest + 1)).padEnd(6) + us(ipcs.sliders(coil)?.ontimeAbs ?? 0)};
            }
            return undefined;
        }
        if (latest === MASTER_FADER) {
            return {dots: [8], text: 'MAST  ' + format(this.mixer.getFaderStatesFor('coilMaster').masterVolumePercent)};
        } else if (latest !== undefined) {
            const text = ('VOL ' + (latest + 1)).padEnd(6) + format(this.stripFader(latest).volume.volumePercent);
            return {dots: [8], text};
        }
        return undefined;
    }

    /** Channel number (1-based) of the first strip, for track banks that need paging */
    private firstStripChannel() {
        const bank = this.currentBank();
        if (bank.kind === 'coils' || bank.kind === 'tr' || this.bankFaders(bank).length <= STRIPS) {
            return undefined;
        }
        const channel = this.stripFader(0)?.key.channel;
        return typeof channel === 'number' ? Math.min(99, channel + 1) : undefined;
    }

    // ---- Input ----

    private onMessage(message: MidiMessage) {
        // A message may come before the next render noticed TR mode going on or off
        this.checkModeChange(Date.now());
        const [status, data1, data2] = message;
        switch (status & 0xf0) {
            case 0xe0:
                this.onFader(status & 0x0f, data1 | (data2 << 7));
                break;
            case 0x90:
                this.onButton(data1, data2 > 0);
                break;
            case 0xb0:
                if (data1 >= CC_VPOT && data1 < CC_VPOT + STRIPS) {
                    this.onEncoder(data1 - CC_VPOT, relativeTicks(data2));
                } else if (data1 === CC_JOG) {
                    this.onJog(relativeTicks(data2));
                }
                break;
        }
    }

    /**
     * A hand is on the fader: touched, or its touch ended less than FADER_RELEASE_GRACE_MS ago (or it moved since).
     * With "ignore fader touch": moved less than FADER_RELEASE_GRACE_MS ago
     */
    private isHeld(index: number, now: number) {
        return (this.touched[index] && !ignoreFaderTouch()) || now < (this.releaseGraceUntil[index] ?? 0);
    }

    private onFader(index: number, value: number) {
        const now = Date.now();
        if (ignoreFaderTouch()) {
            // Every move counts (touch sensing that fails near running coils): the fader counts as held while it
            // moves, so the motor doesn't pull against the hand
            this.faderReturns.delete(index);
            this.releaseGraceUntil[index] = now + FADER_RELEASE_GRACE_MS;
        } else if (!this.touched[index]) {
            if (now < (this.releaseGraceUntil[index] ?? 0)) {
                // The touch dropped out (interference) while the hand still moves it: still held, the value follows
                this.releaseGraceUntil[index] = now + FADER_RELEASE_GRACE_MS;
            } else {
                this.pushBack(index, now);
                return;
            }
        }
        if (index < STRIPS && this.stripLocked(index)) {
            // No function now (TR: the coil's ontime can't be set, like on the screen): changes nothing, goes back
            this.pushBack(index, now);
            return;
        }
        // The device moved the fader itself: it is where it reports
        this.sentFaders[index] = value;
        if (this.ignoredUntilRelease[index]) {
            return;
        }
        const volumePercent = faderToPercent(value);
        const tr = this.currentBank().kind === 'tr';
        if (index === MASTER_FADER) {
            if (this.flipHeld) {
                this.flipChangedDuty = true;
                if (tr) {
                    // TR bank: Flip makes the master fader the master volume (it is the ontime limit already)
                    this.mixer.updateVolume({}, {volumePercent}, false);
                } else {
                    setMasterDuty(volumePercent / 100).catch((e) => console.error('X-Touch: master duty', e));
                }
            } else if (tr) {
                if (this.masterOntimeWritten !== undefined && getMasterOntime() < this.masterOntimeWritten) {
                    // Lowered elsewhere while the hand is on the fader: not back up until it is let go
                    this.ignoredUntilRelease[MASTER_FADER] = true;
                    return;
                }
                setMasterOntimePercent(volumePercent).catch((e) => console.error('X-Touch: master ontime', e));
                // Set right away (before the first await)
                this.masterOntimeWritten = getMasterOntime();
            } else {
                this.mixer.updateVolume({}, {volumePercent}, false);
            }
            return;
        }
        const fader = this.stripFader(index);
        if (!fader) {
            return;
        }
        if (tr) {
            // The coil's ontime, 0..its max ontime (clamped like the screen's fader)
            const sliders = ipcs.sliders(fader.key.coil);
            sliders.queueOntimeAbs(volumePercent / 100 * sliders.maxOntime);
        } else {
            // The value shows on the timecode display while the fader is touched
            this.mixer.updateVolume(fader.key, {volumePercent}, true);
        }
    }

    /**
     * A fader moved without a touch (bumped, or something lying on it), or one without a function: changes nothing.
     * Once it is left alone the motor pushes it back, briefly and again later (render, faderReturns): the motor stops
     * itself when it is blocked (current limit), and the X-Touch doesn't report where the motor got to
     */
    private pushBack(index: number, now: number) {
        this.faderReturns.set(index, {attempt: 0, nextAt: now + FADER_RETURN_SETTLE_MS});
    }

    private onButton(note: number, pressed: boolean) {
        if (note >= Note.FADER_TOUCH && note <= Note.FADER_TOUCH + MASTER_FADER) {
            if (ignoreFaderTouch()) {
                // Touch is ignored altogether (playback options)
                return;
            }
            const index = note - Note.FADER_TOUCH;
            if (pressed && index < STRIPS && this.stripLocked(index)) {
                // A strip without a value (or a TR coil whose ontime can't be set): the touch is ignored
                return;
            }
            // A touch ends pushing a bumped fader back: the hand decides now
            this.faderReturns.delete(index);
            // Touch ended: still held for a moment (the touch sensing drops out near running coils); render lets it
            // go once it was left alone for that long. A new touch ends the grace time
            const now = Date.now();
            if (pressed && !this.touched[index] && now >= (this.releaseGraceUntil[index] ?? 0)) {
                // A new hold (not the touch coming back after dropping out)
                this.touchStartedAt[index] = now;
            }
            this.touched[index] = pressed;
            this.releaseGraceUntil[index] = pressed ? 0 : now + FADER_RELEASE_GRACE_MS;
            return;
        }
        if (note === Note.FLIP) {
            this.onFlip(pressed);
            return;
        }
        if (note === Note.MARKER) {
            this.markerHeld = pressed;
            return;
        }
        if (note === Note.SCRUB) {
            this.onScrubKey(pressed);
            return;
        }
        if (!pressed) {
            return;
        }
        const strip = note % STRIPS;
        if (note < Note.SOLO) {
            this.toggleStrip(strip, 'preview');
        } else if (note < Note.MUTE) {
            this.toggleStrip(strip, 'solo');
        } else if (note < Note.SELECT) {
            this.toggleStrip(strip, 'mute');
        } else if (note < Note.VPOT_PUSH) {
            this.selectStrip(strip);
        } else if (note < Note.ASSIGN_TRACK) {
            this.resetEncoder(strip);
        } else {
            this.onKey(note).catch((e) => console.error('X-Touch key ' + note, e));
        }
    }

    private async onKey(note: number) {
        const banks = this.banks();
        const bankKind = this.currentBank().kind;
        const channelBank = bankKind === 'channels' || bankKind === 'coilChannels';
        switch (note) {
            // Pressing the selected one again: no function, default colours. The TR bank has no knob functions to
            // choose (its knobs are always the coils' volume)
            case Note.ASSIGN_TRACK:
                // Knobs off: track banks no function, the coil bank no duty
                if (channelBank) {
                    this.encoderMode = 'none';
                } else if (bankKind === 'coils') {
                    this.coilDutyKnobs = false;
                }
                break;
            case Note.ASSIGN_PAN:
            case Note.ASSIGN_SEND:
                if (channelBank) {
                    this.encoderMode = this.mode() === 'pan' ? 'none' : 'pan';
                }
                break;
            case Note.ASSIGN_PLUGIN:
            case Note.ASSIGN_INST:
                // The VMS program of the tracks, only for MIDI files
                if (channelBank && media_state.midiLike) {
                    this.encoderMode = this.mode() === 'program' ? 'none' : 'program';
                }
                break;
            case Note.ASSIGN_EQ:
                // Coil strips: duty cycle on the knobs, on / off. Track strips: the glide time (MIDI only)
                if (bankKind === 'coils') {
                    this.coilDutyKnobs = !this.coilDutyKnobs;
                } else if (channelBank && media_state.midiLike) {
                    this.encoderMode = this.mode() === 'glide' ? 'none' : 'glide';
                }
                break;
            case Note.CYCLE:
                // TR mode: burst mode on / off (the screen switches it, with its remembered burst length)
                if (bankKind === 'tr') {
                    this.sendAction({kind: 'burst'});
                }
                break;
            case Note.BANK_LEFT:
            case Note.BANK_RIGHT: {
                if (bankKind === 'tr') {
                    // TR mode has only the TR bank
                    break;
                }
                const next = this.bankIndex + (note === Note.BANK_RIGHT ? 1 : -1);
                if (next >= 0 && next < banks.length) {
                    this.bankIndex = next;
                    this.page = 0;
                }
                break;
            }
            case Note.CHANNEL_LEFT:
                this.page = Math.max(0, this.page - 1);
                break;
            case Note.CHANNEL_RIGHT:
                this.page = Math.min(this.pageCount(this.currentBank()) - 1, this.page + 1);
                break;
            case Note.PLAY:
                if (getPlayMode() === 'tr' && !this.markerHeld) {
                    // Start TR sets the master ontime limit to 0 first: a hand on the master fader must not bring
                    // it straight back up, so the fader is ignored until it is let go (then the motor goes to 0)
                    if (status.trRunning !== true) {
                        this.ignoreHeldFaders(Date.now(), MASTER_FADER);
                    }
                    this.sendAction({kind: 'tr', run: 'toggle'});
                } else if (this.markerHeld) {
                    this.toggleCue();
                } else if (media_state.state === PlayerActivity.playing) {
                    media_state.pausePlaying();
                } else if (media_state.type !== MediaFileType.none) {
                    await media_state.startPlaying();
                }
                break;
            case Note.STOP:
                if (getPlayMode() === 'tr' && !this.markerHeld) {
                    this.sendAction({kind: 'tr', run: 'stop'});
                } else if (this.markerHeld) {
                    this.toggleStopPoint();
                } else {
                    media_state.stopButton();
                }
                break;
            case Note.REWIND:
            case Note.FAST_FORWARD: {
                const position = media_state.positionMs;
                if (media_state.canSeek && position !== undefined) {
                    media_state.seek(position + (note === Note.REWIND ? -SEEK_STEP_MS : SEEK_STEP_MS));
                }
                break;
            }
            // Up / down choose the next song, Zoom (the middle key) loads it while stopped, left / right skip
            case Note.UP:
                this.mixer.stepNextSong(-1);
                break;
            case Note.DOWN:
                this.mixer.stepNextSong(1);
                break;
            case Note.ZOOM:
                await this.mixer.loadNextSong();
                break;
            case Note.LEFT:
                await this.mixer.skipSong(false);
                break;
            case Note.RIGHT:
                await this.mixer.skipSong(true);
                break;
        }
    }

    /** Cue point at the current position; at the cue point: remove it */
    private toggleCue() {
        const position = media_state.positionMs;
        const cue = media_state.cueMs;
        if (position !== undefined && media_state.canSeek) {
            const atCue = cue !== undefined && Math.abs(position - cue) < 1;
            media_state.setCue(atCue ? undefined : position);
        }
    }

    /** Stop point at the current position; at the stop point: remove it */
    private toggleStopPoint() {
        const position = media_state.positionMs;
        const stop = media_state.stopMs;
        if (stop !== undefined && position !== undefined && Math.abs(position - stop) < 1) {
            media_state.setStopPoint(undefined);
        } else if (position !== undefined && position > 0) {
            media_state.setStopPoint(position);
        }
    }

    /**
     * Flip held: the master fader is the master duty (Music) or, in the TR bank where it is the ontime limit, the
     * master volume, in percent
     */
    private flipMasterPercent() {
        return this.currentBank().kind === 'tr' ? this.mixer.getFaderStatesFor('coilMaster').masterVolumePercent :
            getMasterDuty() * 100;
    }

    /**
     * Held: the master fader sets the master duty (it moves there, and back when Flip is let go); TR mode: the master
     * volume. Tapped five times quickly: the window turns.
     */
    private onFlip(pressed: boolean) {
        const now = Date.now();
        if (this.flipHeld === pressed) {
            return;
        }
        this.flipHeld = pressed;
        // The motor goes to the other value
        this.sentFaders[MASTER_FADER] = undefined;
        // Held while Flip changes: its values belong to the other function until it is let go. Not with "move
        // without a touch": letting go there means a second without moving, so the fader seemed dead meanwhile
        if (this.isHeld(MASTER_FADER, now) && !ignoreFaderTouch()) {
            this.ignoredUntilRelease[MASTER_FADER] = true;
        }
        if (pressed) {
            this.flipPressedAt = now;
            this.flipChangedDuty = false;
            return;
        }
        if (now - this.flipPressedAt > FLIP_TAP_MAX_MS || this.flipChangedDuty) {
            this.flipTaps.length = 0;
            return;
        }
        this.flipTaps.push(now);
        while (this.flipTaps.length > 0 && now - this.flipTaps[0] > FLIP_TAPS_WINDOW_MS) {
            this.flipTaps.shift();
        }
        if (this.flipTaps.length >= FLIP_TAPS && now >= this.flipUntil) {
            this.flipTaps.length = 0;
            this.flipUntil = now + FLIP_MS;
            this.sendAction({kind: 'flip'});
        }
    }

    private toggleStrip(strip: number, what: SurfaceToggle) {
        const fader = this.stripFader(strip);
        if (!fader) {
            return;
        }
        const bank = this.currentBank();
        const key = fader.key;
        if (bank.kind === 'coils' || bank.kind === 'tr') {
            this.sendAction({coil: key.coil, kind: 'toggle', what});
        } else if ((bank.kind === 'coilChannels' || key.channel === 'sidSpecial') && what === 'mute') {
            this.mixer.updateVolume(key, {muted: !fader.volume.muted}, true);
        } else if (typeof key.channel === 'number') {
            this.sendAction({kind: 'toggle', track: String(key.channel), what});
        }
    }

    /** Select on a coil strip opens the tracks of that coil */
    private selectStrip(strip: number) {
        const fader = this.stripFader(strip);
        if (fader && this.currentBank().kind === 'coils') {
            const index = this.banks().findIndex((b) => b.kind === 'coilChannels' && b.coil === fader.key.coil);
            if (index >= 0) {
                this.bankIndex = index;
                this.page = 0;
            }
        }
    }

    private resetEncoder(strip: number) {
        if (this.currentBank().kind === 'tr') {
            // TR bank: no reset (back to 100 % volume could raise the output while armed)
            return;
        }
        const fader = this.stripFader(strip);
        // Live mode, programs on the knobs: pushing the knob goes back to "externally selected"
        if (fader && this.currentBank().kind !== 'coils' && this.mode() === 'program' && media_state.live &&
            typeof fader.key.channel === 'number') {
            this.mixer.setProgramForChannel(fader.key.channel, -1);
            this.flash(strip, 'Extern');
            return;
        }
        if (fader && this.currentBank().kind !== 'coils' && this.mode() === 'pan' &&
            typeof fader.key.channel === 'number') {
            this.mixer.setPanForChannel(fader.key.channel, PAN_CENTRE);
            this.flash(strip, panText(PAN_CENTRE));
        }
        // Glide on the knobs: pushing sets it to Off
        if (fader && this.currentBank().kind !== 'coils' && this.mode() === 'glide' &&
            typeof fader.key.channel === 'number') {
            this.turnGlide(strip, fader.key.channel, 0);
        }
    }

    private onEncoder(strip: number, ticks: number) {
        const fader = this.stripFader(strip);
        if (!fader) {
            return;
        }
        const key: VolumeKey = fader.key;
        if (this.currentBank().kind === 'tr') {
            // The coil's volume, like its Volume fader on the screen
            const volumePercent = Math.max(0, Math.min(100, fader.volume.volumePercent + ticks * TR_VOLUME_STEP));
            this.mixer.updateVolume(key, {volumePercent}, true);
            this.flash(strip, `V ${Math.round(volumePercent)}%`);
            return;
        }
        if (this.currentBank().kind === 'coils') {
            const sliders = ipcs.sliders(key.coil);
            if (sliders && this.coilDutyKnobs) {
                const duty = Math.max(0, Math.min(1, sliders.dutyFraction + ticks / 100));
                sliders.queueDutyFraction(duty);
                const max = sliders.maxDutyPercent;
                this.flash(strip, max ? `D${(duty * max).toFixed(1)}%` : `D ${Math.round(duty * 100)}%`);
            }
            return;
        }
        if (typeof key.channel !== 'number') {
            return;
        }
        if (this.mode() === 'pan') {
            const pan = Math.max(0, Math.min(127, this.mixer.getPan(key.channel) + ticks));
            this.mixer.setPanForChannel(key.channel, pan);
            this.flash(strip, panText(pan));
        } else if (this.mode() === 'program') {
            // One click of the knob = one program further
            // Live mode: left of the first program is "externally selected" (-1, the input's program changes apply)
            const count = getUIConfig().syncedConfig.midiPrograms.length;
            const lowest = media_state.live ? -1 : 0;
            const current = this.mixer.getProgramInEffect(key.channel) ?? lowest;
            const next = Math.max(lowest, Math.min(count - 1, current + ticks));
            if (next !== current) {
                if (media_state.live) {
                    this.mixer.setProgramForChannel(key.channel, next);
                } else {
                    // Like the preset dropdown: the file's program change at the play position, else the start
                    changeTrackProgram(key.channel, next);
                }
            }
        } else if (this.mode() === 'glide') {
            // One click = one CC 5 step (1/127 of a second)
            const current = this.glideOf(key.channel);
            const next = Math.max(0, Math.min(GLIDE_CC_MAX, current + ticks));
            if (next !== current) {
                this.turnGlide(strip, key.channel, next);
            }
        }
    }

    /**
     * Glide time of a track as the knob shows it (CC 5 value): the one in effect at the play position (follows the
     * song), or the value it was just turned to
     */
    private glideOf(channel: number) {
        const turned = this.glideTurns.get(channel);
        if (turned && Date.now() - turned.at < GLIDE_TURN_MS) {
            return turned.value;
        }
        return this.mixer.getGlideInEffect(channel) ?? 0;
    }

    /** The coil whose max glide time the strip shows: the bank's coil (tracks of one coil), else the track's first */
    private glideMaxFor(channel: number) {
        const bank = this.currentBank();
        return glideMaxForTrack(channel, bank.kind === 'coilChannels' ? bank.coil : undefined);
    }

    /** Like the glide fader in the track menu: the file's glide change at the play position, else the start value */
    private turnGlide(strip: number, channel: number, value: number) {
        const refused = changeTrackGlide(channel, value);
        if (refused) {
            // The file's glide change at the play position can only be edited while the song is stopped
            this.flash(strip, 'Stop!');
            return;
        }
        this.glideTurns.set(channel, {at: Date.now(), value});
        this.flash(strip, formatGlide(value, this.glideMaxFor(channel)));
    }

    /** Scrub toggles scrub mode when let go; held, the jog wheel zooms instead (then letting go changes nothing) */
    private onScrubKey(pressed: boolean) {
        if (pressed) {
            this.scrubHeld = true;
            this.scrubPressedAt = Date.now();
            this.scrubZoomed = false;
            return;
        }
        if (this.scrubHeld && !this.scrubZoomed && Date.now() - this.scrubPressedAt < SCRUB_HOLD_MS) {
            this.scrub = !this.scrub;
        }
        this.scrubHeld = false;
    }

    private onJog(ticks: number) {
        if (this.scrubHeld) {
            this.zoomTicks += ticks;
            this.scrubZoomed = true;
        } else if (this.scrub) {
            this.scrubTicks += ticks;
        } else {
            this.scrollTicks += ticks;
        }
    }

    /** Jog wheel movements are collected and applied once per render (seeking and scrolling for every tick is a lot) */
    private applyAccumulatedTicks() {
        if (this.scrollTicks !== 0) {
            this.sendAction({kind: 'scroll', ticks: this.scrollTicks});
            this.scrollTicks = 0;
        }
        if (this.zoomTicks !== 0) {
            this.sendAction({kind: 'zoom', ticks: this.zoomTicks});
            this.zoomTicks = 0;
        }
        if (this.scrubTicks !== 0) {
            const position = media_state.positionMs;
            if (media_state.canSeek && position !== undefined) {
                media_state.scrub(position + this.scrubTicks * scrubMsPerTick);
            }
            this.scrubTicks = 0;
        }
    }

    /** TR mode: burst mode is on (the burst length is the same on all coils; 0 = off) */
    private burstOn() {
        return [...getCoils()].some((coil) => (ipcs.sliders(coil)?.burstOntime ?? 0) > 0);
    }

    /** What the knobs of track strips do; programs and glide only while a MIDI file is loaded (otherwise none) */
    private mode(): EncoderMode {
        return (this.encoderMode === 'program' || this.encoderMode === 'glide') && !media_state.midiLike ? 'none' :
            this.encoderMode;
    }

    /** The part of a text that fits the LCD now; longer texts scroll through slowly */
    private scrolled(index: number, text: string) {
        const ascii = asciiText(text);
        if (ascii.length <= LCD_WIDTH) {
            this.scrolling[index] = undefined;
            return ascii;
        }
        let entry = this.scrolling[index];
        if (!entry || entry.text !== ascii) {
            entry = this.scrolling[index] = {since: Date.now(), text: ascii};
        }
        const padded = ascii + ' '.repeat(SCROLL_TRAILING_SPACES);
        const steps = padded.length - LCD_WIDTH;
        const cycle = SCROLL_HOLD_START_MS + steps * SCROLL_STEP_MS + SCROLL_HOLD_END_MS;
        const t = (Date.now() - entry.since) % cycle;
        const offset = t < SCROLL_HOLD_START_MS ? 0 :
            Math.min(steps, Math.floor((t - SCROLL_HOLD_START_MS) / SCROLL_STEP_MS) + 1);
        return padded.slice(offset, offset + LCD_WIDTH);
    }

    private flash(strip: number, text: string) {
        this.flashes[strip] = {text, until: Date.now() + FLASH_MS};
    }

    private sendAction(action: SurfaceAction) {
        processIPC.send(IPC_CONSTANTS_TO_RENDERER.surfaceAction, action);
    }
}
